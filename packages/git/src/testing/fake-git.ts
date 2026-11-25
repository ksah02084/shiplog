import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FakeGit {
  /** Directory to put first on `PATH`. */
  binDir: string;
  /** Environment for `createGitRunner({ env })` so that `git` resolves to the fake. */
  env: { PATH: string };
  dispose(): Promise<void>;
}

/**
 * Installs a shell script named `git` in a tmp dir. `script` is the body after the shebang; it can
 * use `$@` and the environment like git would. Used to test the runner without real git.
 */
export async function createFakeGit(script: string): Promise<FakeGit> {
  const binDir = await mkdtemp(join(tmpdir(), 'shiplog-fake-git-'));
  const file = join(binDir, 'git');
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
  return {
    binDir,
    env: { PATH: `${binDir}:/usr/bin:/bin` },
    dispose: () => rm(binDir, { recursive: true, force: true }),
  };
}
