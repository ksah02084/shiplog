import { describe, expect, test } from 'vitest';
import {
  type BlamedCommit,
  createOwnershipAccumulator,
  type OwnershipArea,
  type OwnershipInput,
  type OwnershipPerson,
} from './accumulate';

const AS_OF = new Date('2024-02-01T00:00:00Z');
const at = (iso: string): number => Date.parse(iso);

// Area tree: 0 root (a module), 1 `a` (module), 2 `a/x` (inside module a), 3 `b` (module).
const area = (
  id: number,
  parentId: number | null,
  isModule: boolean,
  moduleId: number,
  lines: number,
): OwnershipArea => ({
  id,
  parentId,
  isModule,
  moduleId,
  ownershipLines: lines,
  blamedLines: lines,
});
const AREAS: OwnershipArea[] = [
  area(0, null, true, 0, 10),
  area(1, 0, true, 1, 100),
  area(2, 1, false, 1, 50),
  area(3, 0, true, 3, 300),
];

const person = (isBot: boolean, last: string): OwnershipPerson => ({
  isBot,
  lastContributionAt: at(last),
});
const PEOPLE = new Map<number, OwnershipPerson>([
  [1, person(false, '2024-01-20T00:00:00Z')],
  [2, person(false, '2024-01-25T00:00:00Z')],
  [9, person(true, '2024-01-26T00:00:00Z')],
]);

const COMMITS = new Map<string, BlamedCommit>([
  ['c1', { authoredAt: at('2024-01-03T10:00:00Z'), credits: [{ personId: 1, share: 1 }] }],
  [
    'c2',
    {
      authoredAt: at('2024-01-10T10:00:00Z'),
      credits: [
        { personId: 1, share: 0.5 },
        { personId: 2, share: 0.5 },
      ],
    },
  ],
  ['c3', { authoredAt: at('2024-01-17T10:00:00Z'), credits: [{ personId: 9, share: 1 }] }],
]);

function run(overrides: Partial<OwnershipInput> = {}, areas = AREAS) {
  const acc = createOwnershipAccumulator({
    areas,
    scaleOfModule: () => 1,
    extrapolated: false,
    commits: COMMITS,
    people: PEOPLE,
    asOf: AS_OF,
    ...overrides,
  });
  // (area, commit, lines): `sweep` and `gone` have no credited commit.
  for (const [areaId, sha, lines] of [
    [0, 'c1', 10],
    [1, 'c1', 60],
    [1, 'c2', 20],
    [1, 'sweep', 20],
    [2, 'c2', 40],
    [2, 'c3', 10],
    [3, 'c3', 50],
    [3, 'c1', 100],
    [3, 'c2', 100],
    [3, 'gone', 50],
  ] as const) {
    acc.add(areaId, sha, lines);
  }
  return acc.finish();
}

describe('ownership accumulator (hand-computed)', () => {
  const result = run();

  test('co-authored lines split 1/n, sweeps and unknown commits stay unattributed', () => {
    // P1: 10 + 60 + 10 (half of c2 in a) + 20 (half of c2 in a/x) + 100 + 50 (half of c2 in b)
    // P2: 10 + 20 + 50; bot: 10 + 50; unattributed: 20 (sweep) + 50 (gone)
    const byPerson = Object.fromEntries(result.persons.map((p) => [p.personId, p.survivingLines]));
    expect(byPerson).toEqual({ 1: 250, 2: 80, 9: 60 });
    expect(result.survivingLinesAttributed).toBe(390);
  });

  test('surviving share is over all source and test lines, unattributed included', () => {
    const total = 460;
    const shares = result.persons.map((p) => p.survivingShare);
    expect(result.persons.map((p) => p.survivingShare)).toEqual([
      250 / total,
      80 / total,
      60 / total,
    ]);
    const unattributed = (total - result.survivingLinesAttributed) / total;
    expect(shares.reduce((a, b) => a + b, 0) + unattributed).toBeCloseTo(1, 12);
  });

  test('weekly rows bucket lines by the authoring week of the commit', () => {
    expect(result.weekly).toEqual([
      { personId: 1, week: '2024-01-01', survivingLines: 170 }, // c1: 10 + 60 + 100
      { personId: 1, week: '2024-01-08', survivingLines: 80 }, // half of c2: 10 + 20 + 50
      { personId: 2, week: '2024-01-08', survivingLines: 80 },
      { personId: 9, week: '2024-01-15', survivingLines: 60 },
    ]);
  });

  test('area rows are subtree totals; modules use their own files for owners', () => {
    const rows = new Map(result.areas.map((row) => [row.areaId, row]));
    expect(rows.get(1)).toMatchObject({ survivingAttributedLines: 130, ownershipCoverage: 1 });
    expect(rows.get(2)).toMatchObject({ survivingAttributedLines: 50 });
    expect(rows.get(0)?.survivingAttributedLines).toBe(390);
    const sub = result.areaPersons.filter((r) => r.areaId === 1);
    expect(sub).toEqual([
      {
        areaId: 1,
        personId: 1,
        survivingLines: 90,
        survivingShare: 90 / 150,
        firstAuthoredAt: at('2024-01-03T10:00:00Z'), // c1
        lastAuthoredAt: at('2024-01-10T10:00:00Z'), // c2
      },
      {
        areaId: 1,
        personId: 2,
        survivingLines: 30,
        survivingShare: 30 / 150,
        firstAuthoredAt: at('2024-01-10T10:00:00Z'),
        lastAuthoredAt: at('2024-01-10T10:00:00Z'),
      },
      {
        areaId: 1,
        personId: 9,
        survivingLines: 10,
        survivingShare: 10 / 150,
        firstAuthoredAt: at('2024-01-17T10:00:00Z'),
        lastAuthoredAt: at('2024-01-17T10:00:00Z'),
      },
    ]);
  });

  test('bus factor, top owner and risk of modules count humans only', () => {
    const rows = new Map(result.areas.map((row) => [row.areaId, row]));
    // module a: P1 90 + P2 30 (+ bot 10 ignored): 90 of 120 is half or more.
    expect(rows.get(1)).toMatchObject({
      busFactor: 1,
      topOwnerPersonId: 1,
      topOwnerShare: 0.75,
      risk: 'none', // only 150 lines
    });
    // module b: P1 150 of 200 humans, 300 lines in the module.
    expect(rows.get(3)).toMatchObject({
      busFactor: 1,
      topOwnerPersonId: 1,
      topOwnerShare: 0.75,
      risk: 'single_owner',
    });
    expect(rows.get(0)).toMatchObject({ busFactor: 1, topOwnerPersonId: 1, risk: 'none' });
    // the plain directory a/x has a top owner but no bus factor or risk
    expect(rows.get(2)).toMatchObject({
      busFactor: null,
      topOwnerPersonId: 1, // ties with P2 at 20 lines: lower id wins
      topOwnerShare: 0.5,
      risk: 'none',
    });
    expect(result.modulesAtRisk).toBe(1);
  });

  test('modules top owner and sole knowledge per person', () => {
    expect(
      result.persons.map((p) => [p.personId, p.modulesTopOwner, p.modulesSoleKnowledge]),
    ).toEqual([
      [1, 3, 1], // sole knowledge only counts in module b (300 lines)
      [2, 0, 0],
      [9, 0, 0],
    ]);
  });
});

describe('ownership accumulator options', () => {
  test('module rows carry their own line count and the top owner newest authored commit', () => {
    const rows = new Map(run().areas.map((row) => [row.areaId, row]));
    expect(rows.get(3)).toMatchObject({
      moduleOwnershipLines: 300,
      topOwnerLastAuthoredAt: at('2024-01-10T10:00:00Z'), // P1's newest commit in b is c2
    });
    expect(rows.get(1)?.moduleOwnershipLines).toBe(150);
    expect(rows.get(2)?.moduleOwnershipLines).toBeNull();
  });

  test('a top owner who left makes the module orphaned', () => {
    const gone = new Map(PEOPLE);
    gone.set(1, person(false, '2023-01-01T00:00:00Z'));
    const result = run({ people: gone });
    expect(result.areas.filter((a) => a.risk === 'orphaned').map((a) => a.areaId)).toEqual([
      0, 1, 3,
    ]);
    expect(result.modulesAtRisk).toBe(3);
  });

  test('sampled modules are scaled and unattributed lines stay out of the shares', () => {
    const areas = [area(0, null, true, 0, 100)];
    areas[0] = { ...(areas[0] as OwnershipArea), blamedLines: 50 };
    const acc = createOwnershipAccumulator({
      areas,
      scaleOfModule: () => 2,
      extrapolated: true,
      commits: COMMITS,
      people: PEOPLE,
      asOf: AS_OF,
    });
    acc.add(0, 'c1', 30);
    acc.add(0, 'gone', 20);
    const result = acc.finish();
    expect(result.persons).toMatchObject([
      { personId: 1, survivingLines: 60, survivingShare: 0.6 },
    ]);
    expect(result.areas[0]).toMatchObject({ ownershipCoverage: 0.5, survivingAttributedLines: 60 });
  });

  test('plain directories are scaled by their own factor, not that of their module', () => {
    // Module a (area 1) has 200 lines: area 1 itself 100 (10 blamed), area 2 inside it 100 (all
    // blamed). The module factor is 200 / 110, which would turn area 2's 100 blamed lines into 182.
    const areas: OwnershipArea[] = [
      area(0, null, true, 0, 0),
      { ...area(1, 0, true, 1, 100), blamedLines: 10 },
      area(2, 1, false, 1, 100),
    ];
    const acc = createOwnershipAccumulator({
      areas,
      scaleOfModule: (moduleId) => (moduleId === 1 ? 200 / 110 : 1),
      extrapolated: true,
      commits: COMMITS,
      people: PEOPLE,
      asOf: AS_OF,
    });
    acc.add(1, 'c1', 10);
    acc.add(2, 'c1', 100);
    const result = acc.finish();
    const rows = new Map(result.areas.map((row) => [row.areaId, row]));
    // The plain directory stays within its size; the module and the root keep module scaling.
    expect(rows.get(2)?.survivingAttributedLines).toBeCloseTo(100, 9);
    expect(rows.get(1)?.survivingAttributedLines).toBeCloseTo(110 * (200 / 110), 9);
    expect(rows.get(0)?.survivingAttributedLines).toBeCloseTo(200, 9);
    expect(result.persons[0]?.survivingLines).toBeCloseTo(200, 9);
    for (const row of result.areaPersons) {
      const lines = areas[row.areaId]?.ownershipLines ?? 0;
      expect(row.survivingShare).toBeLessThanOrEqual(1 + 1e-12);
      expect(row.survivingLines).toBeLessThanOrEqual(row.areaId === 2 ? lines : 200 + 1e-9);
    }
  });

  test('an area with nothing blamed has no owner and full coverage when empty', () => {
    const result = createOwnershipAccumulator({
      areas: [area(0, null, true, 0, 0)],
      scaleOfModule: () => 1,
      extrapolated: false,
      commits: COMMITS,
      people: PEOPLE,
      asOf: AS_OF,
    }).finish();
    expect(result.areas[0]).toEqual({
      areaId: 0,
      moduleOwnershipLines: 0,
      survivingAttributedLines: 0,
      ownershipCoverage: 1,
      busFactor: null,
      topOwnerPersonId: null,
      topOwnerShare: null,
      topOwnerLastAuthoredAt: null,
      risk: 'none',
    });
    expect(result.persons).toEqual([]);
  });

  test('a person without a stats row counts as a human with unknown activity', () => {
    const result = run({ people: new Map() });
    expect(result.persons.map((p) => p.personId)).toEqual([1, 2, 9]);
    expect(result.areas[3]).toMatchObject({ topOwnerPersonId: 1, risk: 'single_owner' });
  });

  test('segments for unknown areas are ignored', () => {
    const acc = createOwnershipAccumulator({
      areas: AREAS,
      scaleOfModule: () => 1,
      extrapolated: false,
      commits: COMMITS,
      people: PEOPLE,
      asOf: AS_OF,
    });
    acc.add(99, 'c1', 5);
    expect(acc.finish().persons).toEqual([]);
  });
});
