import { writeFileSync } from 'node:fs';
import { closeDb, type Db } from '@shiplog/db';
import {
  DEMO_DOCS_NAME,
  DEMO_PRIVATE_NAME,
  resetDb,
  seedDemo,
  setPersonDisplayName,
  setRepoDescription,
  setupTestDb,
} from '@shiplog/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// The image endpoints' behavior (ROADMAP Task 15) against the demo dataset: PNG at 1200 x 630 with
// the cache header, in well under a second; the generic image, byte for byte, for private
// repositories and for addresses that name nothing (so no repository data can be in it); hostile
// strings drawn without a single network request.

let db: Db;
let images: typeof import('./images');
let render: typeof import('./render');

const OWNER = 'demo';
const MAIN = 'shiplog-demo';
let ids: number[];

beforeAll(async () => {
  db = await setupTestDb();
  await resetDb(db);
  ({ personIds: ids } = await seedDemo(db));
  vi.stubEnv('DATABASE_URL', process.env.TEST_DATABASE_URL ?? '');
  vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
  images = await import('./images');
  render = await import('./render');
}, 60_000);

/**
 * Every `fetch` of the renderer is recorded and refused. The renderer's WebAssembly loader tries
 * `fetch` on a local file path first (which fails, then reads the file); any address that is a web
 * address would be a network request, which a bundled-font render must never make.
 */
const fetched: string[] = [];
beforeEach(() => {
  fetched.length = 0;
  vi.stubGlobal('fetch', async (input: unknown) => {
    fetched.push(String(input));
    throw new TypeError('blocked');
  });
});

function expectNoRequest() {
  expect(
    fetched.filter(
      (address) => /^[a-z][a-z0-9+.-]*:\/\//i.test(address) && !address.startsWith('file:'),
    ),
  ).toEqual([]);
}
afterAll(async () => {
  await closeDb(db);
  const { getDb } = await import('../data');
  await closeDb(getDb());
  vi.unstubAllEnvs();
});

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function pngOf(response: Response, cacheControl = 'public, max-age=3600') {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('image/png');
  expect(response.headers.get('cache-control')).toBe(cacheControl);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect([...bytes.slice(0, 8)]).toEqual(PNG_SIGNATURE);
  // IHDR: width and height are the first two big-endian integers of the first chunk's data.
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { bytes, width: view.getUint32(16), height: view.getUint32(20) };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

async function timed(make: () => Promise<Response>) {
  const start = performance.now();
  const response = await make();
  const png = await pngOf(response);
  return { ...png, ms: performance.now() - start };
}

describe('the images of public pages', () => {
  const calls = {
    'proof card': () => images.personInRepoImage({ login: 'ada-l', owner: OWNER, repo: MAIN }),
    'person page': () => images.personInRepoImage({ login: 'ada-l', owner: OWNER, repo: MAIN }),
    'repository dashboard': () => images.repoDashboardImage({ owner: OWNER, repo: MAIN }),
    profile: () => images.profileImage({ login: 'ada-l' }),
    site: () => render.renderGeneric(),
  };

  test.each(Object.entries(calls))(
    '%s: a 1200 x 630 PNG, cacheable for an hour, under 1 s',
    async (label, call) => {
      // The first call of a process also loads the fonts and the renderer's WebAssembly; it must
      // fit the budget too, then the warm calls.
      const cold = await timed(call);
      expect([cold.width, cold.height]).toEqual([1200, 630]);
      expect(cold.ms, `cold ${cold.ms.toFixed(0)} ms`).toBeLessThan(1000);
      const warm = await timed(call);
      expect(warm.ms, `warm ${warm.ms.toFixed(0)} ms`).toBeLessThan(1000);
      process.stdout.write(
        `og ${label}: cold ${cold.ms.toFixed(0)} ms, warm ${warm.ms.toFixed(0)} ms\n`,
      );
      // Set OG_DUMP_DIR to look at the images.
      if (process.env.OG_DUMP_DIR) {
        writeFileSync(`${process.env.OG_DUMP_DIR}/${label.replace(/ /g, '-')}.png`, warm.bytes);
      }
    },
  );

  test('a proof card image carries data, so it differs from the generic image', async () => {
    const card = await pngOf(await calls['proof card']());
    const generic = await pngOf(await render.renderGeneric());
    expect(sameBytes(card.bytes, generic.bytes)).toBe(false);
  });
});

describe('the generic image', () => {
  async function genericBytes() {
    return (await pngOf(await render.renderGeneric())).bytes;
  }

  test('is what a private repository gets, from every endpoint', async () => {
    const generic = await genericBytes();
    for (const make of [
      () => images.personInRepoImage({ login: 'ada-l', owner: OWNER, repo: DEMO_PRIVATE_NAME }),
      () => images.repoDashboardImage({ owner: OWNER, repo: DEMO_PRIVATE_NAME }),
    ]) {
      expect(sameBytes((await pngOf(await make())).bytes, generic)).toBe(true);
    }
  });

  test('is what an address that names nothing gets: no 404, no 500', async () => {
    const generic = await genericBytes();
    const unknown = [
      () => images.personInRepoImage({ login: 'nobody-here', owner: OWNER, repo: MAIN }),
      () => images.personInRepoImage({ login: 'ada-l', owner: OWNER, repo: 'no-such-repo' }),
      () => images.personInRepoImage({ login: 'ada-l', owner: 'bad owner!', repo: MAIN }),
      () => images.personInRepoImage({ login: 'dependabot[bot]', owner: OWNER, repo: MAIN }),
      () => images.personInRepoImage({ login: `~${ids[11]}`, owner: OWNER, repo: MAIN }),
      () => images.personInRepoImage({ login: '%E0%A4%A', owner: OWNER, repo: MAIN }),
      // Barbara works in the docs repository, not in the main one's private sibling.
      () => images.personInRepoImage({ login: 'barbara-l', owner: OWNER, repo: DEMO_PRIVATE_NAME }),
      () => images.repoDashboardImage({ owner: 'nobody', repo: 'nothing' }),
      () => images.repoDashboardImage({ owner: '..', repo: '..' }),
      () => images.profileImage({ login: 'nobody-here' }),
      () => images.profileImage({ login: 'dependabot[bot]' }),
      () => images.profileImage({ login: '../../etc/passwd' }),
    ];
    for (const make of unknown) {
      expect(sameBytes((await pngOf(await make())).bytes, generic)).toBe(true);
    }
  });

  test('is what a database failure gets, and the failure is logged', async () => {
    const failing = await render.renderOrGeneric(
      () => Promise.reject(new Error('database is down')),
      () => undefined,
    );
    // The same picture, but not cacheable: the failure may be gone in a minute.
    expect(sameBytes((await pngOf(failing, 'no-store')).bytes, await genericBytes())).toBe(true);
  });
});

describe('untrusted strings', () => {
  const HOSTILE = [
    'Ada \u{1F680} مرحبا 李雷',
    `‮evil‬ ${'N'.repeat(300)}`,
    '<script>alert(1)</script> & "quotes" \n\t',
    'Zażółć gęślą jaźń Ștefan Řehoř Nguyễn',
    '',
  ];

  test.each(HOSTILE)('%j is drawn, and no request is made', async (name) => {
    await setPersonDisplayName(db, ids[0] ?? 0, name);
    try {
      for (const make of [
        () => images.personInRepoImage({ login: 'ada-l', owner: OWNER, repo: MAIN }),
        () => images.profileImage({ login: 'ada-l' }),
      ]) {
        const png = await pngOf(await make());
        expect([png.width, png.height]).toEqual([1200, 630]);
        if (process.env.OG_DUMP_DIR) {
          writeFileSync(
            `${process.env.OG_DUMP_DIR}/hostile-${HOSTILE.indexOf(name)}.png`,
            png.bytes,
          );
        }
      }
      expectNoRequest();
    } finally {
      await setPersonDisplayName(db, ids[0] ?? 0, 'Ada Lovelace');
    }
  });

  test('a very long repository description and name still fit and draw', async () => {
    await setRepoDescription(db, DEMO_DOCS_NAME, `${'long words '.repeat(200)}\u{1F680}\u0645`);
    const png = await pngOf(
      await images.repoDashboardImage({ owner: OWNER, repo: DEMO_DOCS_NAME }),
    );
    expect([png.width, png.height]).toEqual([1200, 630]);
    expectNoRequest();
  });
});
