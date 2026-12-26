import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect, compare, createBranch, localPath, portablePath } from '../lib/git.mjs';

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

test('识别普通目录、空仓库与无效路径', async t => {
  const { project, parent } = await scratch(t);
  const empty = await inspect(project);
  assert.equal(empty.head, 'main');
  assert.equal(empty.branches[0].hash, '');
  assert.equal((await inspect({ path: parent })).kind, 'folder');
  assert.equal((await inspect({ path: join(parent, 'missing') })).kind, 'missing');
  assert.equal((await inspect({})).kind, 'unbound');
  assert.throws(() => localPath('//test/share'), /本机/);
  assert.equal(portablePath(localPath('../repo')), '../repo');
});
test('建立分支不切换、不触碰未提交文件，检查起点，识别工作树与上游', async t => {
  const { project, git, path, parent } = await scratch(t);
  await writeFile(join(path, '原始 记录.txt'), 'a\n');
  git('add', '.');
  git('commit', '-qm', '初始记录');
  const hash = git('rev-parse', 'HEAD');
  await writeFile(join(path, '原始 记录.txt'), '临时修改\n');
  await writeFile(join(path, '新文件.md'), '新文件\n');
  const spec = { source: 'main', name: 'exp/网格', hash };
  await assert.rejects(() => createBranch(project, { ...spec, hash: 'xxx' }), /起点/);
  await assert.rejects(() => createBranch(project, { ...spec, name: '-d' }), /分支名/);
  await createBranch(project, spec);
  await assert.rejects(() => createBranch(project, spec), /存在/);
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(git('rev-parse', spec.name), hash);
  assert.equal(await readFile(join(path, '原始 记录.txt'), 'utf8'), '临时修改\n');
  const tree = join(parent, '独立 工作树');
  git('worktree', 'add', '-q', tree, spec.name);
  git('update-ref', 'refs/remotes/origin/feature', hash);
  const snap = await inspect(project);
  assert.equal(snap.dirty, 2);
  assert.equal(snap.changes[0].path, '原始 记录.txt');
  assert.equal(snap.branches.filter(b => b.remote).length, 1);
  assert.equal(snap.worktrees.length, 2);
  assert.ok(snap.branches.find(b => b.name === spec.name).worktree.endsWith('独立 工作树'));
  assert.equal((await inspect({ path: tree })).head, 'exp/网格');

  await writeFile(join(tree, '原始 记录.txt'), 'b\nc\n');
  git('-C', tree, 'add', '.');
  git('-C', tree, 'commit', '-qm', '修改网格');
  git('add', '.');
  git('commit', '-qm', '独立演进');
  const diff = await compare(project, spec.name, 'main');
  assert.equal(diff.ahead, 1);
  assert.equal(diff.behind, 1);
  assert.deepEqual(diff.files, [{ path: '原始 记录.txt', plus: '2', minus: '1' }]);
  assert.equal(diff.commits[0].subject, '修改网格');
  assert.equal((await compare(project, 'main')).commits.length, 2);
  await assert.rejects(() => compare(project, '--help'), /不存在/);
  git('checkout', '--detach', '-q');
  const detached = await inspect(project);
  assert.equal(detached.head, '');
  assert.ok(detached.oid);
});
