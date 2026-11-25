import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ignoreStdinError, isolatedEnv } from './fixture-repo';

export interface LargeHistory {
  dir: string;
  dispose(): Promise<void>;
}

const BASE_TIME = 1_704_099_600; // 2024-01-01T09:00:00Z

/**
 * Builds a linear history of `commits` commits (two changed files each) with `git fast-import`,
 * which makes 20k commits a matter of seconds. Used to verify streaming memory behaviour.
 */
export async function createLargeHistory(commits: number): Promise<LargeHistory> {
  const root = await mkdtemp(join(tmpdir(), 'shiplog-git-large-'));
  const dir = join(root, 'repo');
  await mkdir(dir);
  const env = isolatedEnv(join(root, 'home'));
  const run = (args: string[]) =>
    spawn('git', args, { cwd: dir, env, stdio: ['pipe', 'ignore', 'inherit'] });

  const init = run(['init', '--quiet', '--initial-branch=main', '--template=']);
  await once(init, 'close');
  const importer = run(['fast-import', '--quiet']);
  // A failed import closes stdin with EPIPE; the exit code check below reports it.
  importer.stdin?.on('error', ignoreStdinError);
  for (let i = 0; i < commits; i++) {
    const message = `commit ${i}`;
    const body = `line ${i}\n`;
    const ok = importer.stdin?.write(
      `commit refs/heads/main\ncommitter Bulk <bulk@example.com> ${BASE_TIME + i * 60} +0000\n` +
        `data ${Buffer.byteLength(message)}\n${message}\n` +
        `M 100644 inline src/file-${i % 50}.ts\ndata ${Buffer.byteLength(body)}\n${body}\n` +
        `M 100644 inline docs/note-${i % 7}.md\ndata ${Buffer.byteLength(body)}\n${body}\n`,
    );
    if (ok === false) await once(importer.stdin as NodeJS.WritableStream, 'drain');
  }
  importer.stdin?.end();
  const [code] = (await once(importer, 'close')) as [number | null];
  if (code !== 0) throw new Error(`git fast-import failed with exit code ${code}`);
  return { dir, dispose: () => rm(root, { recursive: true, force: true }) };
}
