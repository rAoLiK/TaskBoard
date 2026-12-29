import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Add a page of history in one subprocess, keeping the tree unchanged.
export function extendHistory(path, git, count) {
  const tree = git('rev-parse', 'main');
  const input = Array.from({ length: count }, (_, i) =>
    'commit refs/heads/main\ncommitter Board Test <test@localhost> ' + (1800000000 + i) +
    ' +0000\ndata <<END\nRevision ' + (i + 1) + '\nEND\n' + (i ? '' : 'from ' + tree + '\n') + '\n').join('');
  execFileSync('git', ['-C', path, 'fast-import', '--quiet'], { input, windowsHide: true });
}

export async function scratch(t) {
  const parent = await mkdtemp(join(tmpdir(), '看板 git '));
  t.after(() => rm(parent, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const path = join(parent, '工程 项目');
  await mkdir(path);
  const git = (...args) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Board Test');
  git('config', 'user.email', 'test@localhost');
  git('config', 'core.autocrlf', 'false');
  git('config', 'commit.gpgsign', 'false');
  return { git, parent, path, project: { id: 1, name: '试验', path, base: 'main' } };
}
