import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface Person {
  name: string;
  email: string;
}

export type FileContent = string | Buffer;

interface StepOptions {
  /** Label under which the resulting HEAD sha is stored in `FixtureRepo.shas`. */
  id?: string;
  author?: Person;
  committer?: Person;
  /** ISO 8601 author date (with offset); defaults to a deterministic clock, one hour per step. */
  at?: string;
  /** ISO 8601 committer date; defaults to `at`. */
  committedAt?: string;
}

/** Declarative fixture steps (CONVENTIONS §11). Every step that creates a commit takes `StepOptions`. */
export type FixtureStep =
  | ({
      op: 'commit';
      message: string;
      /** Path to content; written (created or overwritten) before committing. */
      files?: Record<string, FileContent>;
      remove?: string[];
      /** Raw trailer lines, e.g. `Co-authored-by: Ada <ada@example.com>`. */
      trailers?: string[];
      /** Allow a commit with no changes. */
      allowEmpty?: boolean;
    } & StepOptions)
  | ({ op: 'rename'; from: string; to: string; message: string; edit?: FileContent } & StepOptions)
  | ({ op: 'delete'; paths: string[]; message: string } & StepOptions)
  /** Creates and checks out a branch, from a label, ref or the current HEAD. */
  | { op: 'branch'; name: string; from?: string }
  | { op: 'checkout'; name: string }
  /** `git merge --no-ff` of `branch` into the current branch. */
  | ({ op: 'merge'; branch: string; message: string } & StepOptions)
  /** `git merge --squash` of `branch`, committed as one commit. */
  | ({ op: 'squash'; branch: string; message: string; trailers?: string[] } & StepOptions)
  /** Rebases `branch` onto `onto` and fast-forwards `onto` (a rebase-merge). Ends on `onto`. */
  | ({ op: 'rebaseMerge'; branch: string; onto: string } & Pick<StepOptions, 'id' | 'committer'>)
  /** Moves the current branch back to a label or ref, as a force-push would; old commits stay. */
  | { op: 'forcePush'; to: string };

export interface RunOptions {
  input?: string | Buffer;
}

export interface FixtureRepo {
  /** Working directory of the repository. */
  dir: string;
  /** Labelled commit shas (`id` of each step). */
  shas: Record<string, string>;
  /** Sha for a label; throws when unknown. */
  sha(id: string): string;
  /** Runs git in the fixture with the isolated, deterministic environment. */
  git(args: string[], opts?: RunOptions): Promise<string>;
  apply(steps: readonly FixtureStep[]): Promise<void>;
  dispose(): Promise<void>;
}

export const DEFAULT_AUTHOR: Person = { name: 'Test Author', email: 'author@example.com' };
const CLOCK_START = Date.UTC(2024, 0, 1, 9, 0, 0);
const HOUR_MS = 3_600_000;

/** Creates a repository in a tmp dir (isolated from user git config) and applies `steps`. */
export async function createFixtureRepo(steps: readonly FixtureStep[] = []): Promise<FixtureRepo> {
  const root = await mkdtemp(join(tmpdir(), 'shiplog-git-'));
  const dir = join(root, 'repo');
  await mkdir(dir);
  const env = isolatedEnv(join(root, 'home'));
  const shas: Record<string, string> = {};
  let tick = 0;

  const git = async (
    args: string[],
    opts: RunOptions = {},
    extraEnv: Record<string, string> = {},
  ) => {
    const pending = execFileAsync('git', args, {
      cwd: dir,
      env: { ...env, ...extraEnv },
      maxBuffer: 256 * 1024 * 1024,
    });
    if (opts.input !== undefined && pending.child.stdin) {
      // If git exits before reading its input, the failure is reported by execFile's promise instead.
      pending.child.stdin.on('error', ignoreStdinError);
      pending.child.stdin.end(opts.input);
    }
    return (await pending).stdout;
  };

  const resolve = async (ref: string): Promise<string> => shas[ref] ?? ref;

  const commitEnv = (o: StepOptions): Record<string, string> => {
    const author = o.author ?? DEFAULT_AUTHOR;
    const committer = o.committer ?? author;
    const at = o.at ?? new Date(CLOCK_START + tick++ * HOUR_MS).toISOString();
    return {
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_AUTHOR_DATE: at,
      GIT_COMMITTER_NAME: committer.name,
      GIT_COMMITTER_EMAIL: committer.email,
      GIT_COMMITTER_DATE: o.committedAt ?? at,
    };
  };

  // `{{label}}` becomes the sha of that labelled commit, e.g. for "This reverts commit {{bad}}".
  const interpolate = (message: string): string =>
    message.replace(/\{\{(\w+)\}\}/g, (_, id: string) => shas[id] ?? `{{${id}}}`);

  const commit = async (message: string, o: StepOptions, flags: string[] = []): Promise<void> => {
    await git(
      ['commit', '--cleanup=verbatim', '--allow-empty-message', ...flags, '-F', '-'],
      { input: interpolate(message) },
      commitEnv(o),
    );
  };

  const withTrailers = (message: string, trailers: string[] = []): string =>
    trailers.length === 0 ? message : `${message}\n\n${trailers.join('\n')}`;

  const label = async (o: { id?: string }): Promise<void> => {
    if (o.id) shas[o.id] = (await git(['rev-parse', 'HEAD'])).trim();
  };

  async function applyStep(step: FixtureStep): Promise<void> {
    switch (step.op) {
      case 'commit': {
        for (const [path, content] of Object.entries(step.files ?? {})) {
          await mkdir(dirname(join(dir, path)), { recursive: true });
          await writeFile(join(dir, path), content);
        }
        for (const path of step.remove ?? []) await rm(join(dir, path), { force: true });
        await git(['add', '-A']);
        const flags = step.allowEmpty ? ['--allow-empty'] : [];
        await commit(withTrailers(step.message, step.trailers), step, flags);
        break;
      }
      case 'rename': {
        await mkdir(dirname(join(dir, step.to)), { recursive: true });
        await git(['mv', '--', step.from, step.to]);
        if (step.edit !== undefined) await writeFile(join(dir, step.to), step.edit);
        await git(['add', '-A']);
        await commit(step.message, step);
        break;
      }
      case 'delete': {
        for (const path of step.paths) await rm(join(dir, path), { force: true });
        await git(['add', '-A']);
        await commit(step.message, step);
        break;
      }
      case 'branch':
        await git(['checkout', '-b', step.name, ...(step.from ? [await resolve(step.from)] : [])]);
        return;
      case 'checkout':
        await git(['checkout', step.name]);
        return;
      case 'merge':
        await git(['merge', '--no-ff', '-m', step.message, step.branch], {}, commitEnv(step));
        break;
      case 'squash':
        await git(['merge', '--squash', step.branch], {}, commitEnv(step));
        await commit(withTrailers(step.message, step.trailers), step);
        break;
      case 'rebaseMerge': {
        const env = commitEnv({ committer: step.committer });
        await git(['checkout', step.branch]);
        await git(['rebase', step.onto], {}, env);
        await git(['checkout', step.onto]);
        await git(['merge', '--ff-only', step.branch], {}, env);
        break;
      }
      case 'forcePush':
        await git(['reset', '--hard', await resolve(step.to)]);
        return;
    }
    await label(step as { id?: string });
  }

  const apply = async (more: readonly FixtureStep[]): Promise<void> => {
    for (const step of more) await applyStep(step);
  };

  await git(['init', '--quiet', '--initial-branch=main', '--template=']);
  await apply(steps);

  return {
    dir,
    shas,
    sha(id) {
      const sha = shas[id];
      if (!sha) throw new Error(`unknown fixture label: ${id}`);
      return sha;
    },
    git: (args, opts) => git(args, opts),
    apply,
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

/** Environment for git in tests: no user or system config, no prompts, fixed identity source. */
/**
 * Error listener for a child's stdin. A write failure (typically EPIPE, when the child exits before
 * reading) is not handled here; the child's exit status is what reports the failure.
 */
export function ignoreStdinError(_err: Error): void {}

export function isolatedEnv(home: string): Record<string, string> {
  return {
    // biome-ignore lint/style/noProcessEnv: test-only helper; PATH is needed to find git
    PATH: process.env.PATH ?? '',
    HOME: home,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: DEFAULT_AUTHOR.name,
    GIT_AUTHOR_EMAIL: DEFAULT_AUTHOR.email,
    GIT_COMMITTER_NAME: DEFAULT_AUTHOR.name,
    GIT_COMMITTER_EMAIL: DEFAULT_AUTHOR.email,
  };
}
