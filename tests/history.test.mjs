import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scratch, extendHistory } from './fixture.mjs';
import { history } from '../lib/git.mjs';
import { probeCode } from '../lib/connections.mjs';
import { createApp, listen } from '../lib/server.mjs';
import { Store } from '../lib/store.mjs';
import layout from '../web/history.js';

test('分支树沿真实父关系绘制，跨行等待、八爪合并和多条线汇入同一节点', () => {
  const commits = [
    ['m','a','b','c'], ['b','d'], ['x','b2'], ['c','d'], ['a','d'], ['d','r'], ['b2','r'], ['r'], ['other']
  ].map(([hash,...parents]) => ({ hash, parents }));
  const { rows, width } = layout(commits);
  assert.equal(width, 4);
  assert.equal(new Set(rows[0].edges.map(e => e.color)).size, 3);
  assert.equal(rows[0].color, rows[4].color);
  assert.equal(rows[4].edges.filter(e => e.to === rows[5].lane).length, 3);
  for (const [i, row] of rows.entries()) {
    const starts = row.edges.filter(e => e.from === row.lane);
    assert.deepEqual(starts.map(e => e.hash), commits[i].parents);
    for (const edge of row.edges) {
      const next = rows[i + 1];
      if (edge.to === next.lane) assert.equal(edge.hash, commits[i + 1].hash);
      else assert.ok(next.edges.some(e => e.from === edge.to && e.hash === edge.hash && e.color === edge.color));
    }
  }
  assert.deepEqual(layout(commits.slice(0, 4)).rows.slice(0, 3), rows.slice(0, 3));
  assert.deepEqual(layout([]).rows, []);
});

test('提交历史限定开发分支，保留合并父序、标签、远端和正文，按第一父提交读取变更', async t => {
  const { project, git, path, parent } = await scratch(t);
  assert.deepEqual((await history(project)).commits, []);
  await assert.rejects(() => history({ path: parent }), /Git/);
  await writeFile(join(path, '初始.txt'), 'a\n');
  git('add', '.'); git('commit', '-qm', '初始');
  const root = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'feature/图');
  await writeFile(join(path, '分支 文件.txt'), 'a\nb\n');
  git('add', '.'); git('commit', '-qm', '新增图表');
  const feature = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  git('commit', '-q', '--allow-empty', '-m', '独立提交');
  const first = git('rev-parse', 'HEAD');
  git('merge', '--no-ff', 'feature/图', '-qm', '整合图表', '-m', '一行正文\n还有 <内容>');
  const head = git('rev-parse', 'HEAD');
  git('tag', '轻量版', feature);
  git('tag', '-a', 'v1', '-m', '发布版');
  git('update-ref', 'refs/remotes/origin/main', head);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const hidden = git('commit-tree', tree, '-m', '内部记录');
  for (const ref of ['refs/heads/board/tasks', 'refs/remotes/origin/board/tasks', 'refs/board/guide', 'refs/tags/独立标签']) {
    git('update-ref', ref, hidden);
  }
  const remote = git('commit-tree', tree, '-m', '远端进展', '-p', head);
  git('update-ref', 'refs/remotes/origin/a', remote);
  await writeFile(join(path, '初始.txt'), '未提交');
  git('add', '.');
  const status = git('status', '--porcelain=v2', '--branch');
  const all = await history(project);
  assert.equal(all.commits.length, 5);
  assert.equal(all.commits[0].hash, remote);
  assert.ok(!JSON.stringify(all).includes(hidden));
  assert.equal(all.branches.length, 4);
  const local = await history(project, { local: true });
  assert.equal(local.commits.length, 4);
  const merge = local.commits[0];
  assert.deepEqual(merge.parents, [first, feature]);
  assert.equal(merge.body, '一行正文\n还有 <内容>');
  assert.deepEqual(merge.refs, [{kind:'head',name:'main'},{kind:'remote',name:'origin/main'},{kind:'tag',name:'v1'}]);
  const branch = await history(project, { branch: 'feature/图' });
  assert.deepEqual(branch.commits.map(c => c.hash), [feature, root]);
  assert.deepEqual(branch.commits[0].refs.at(-1), {kind:'tag', name:'轻量版'});
  const changes = await history(project, { snapshot: all.snapshot, offset: 1, commit: head });
  assert.deepEqual(changes.files, [{ path: '分支 文件.txt', plus: '2', minus: '0' }]);
  assert.equal((await history(project, { snapshot: all.snapshot, offset: 4, commit: root })).added, 1);
  await assert.rejects(() => history(project, { snapshot: all.snapshot, offset: 1, commit: hidden }), /已变化/);
  for (const name of ['--all','board/tasks','origin/board/tasks','origin/HEAD','main~1',hidden]) {
    await assert.rejects(() => history(project, { branch: name }), /不存在/);
  }
  assert.equal(git('status', '--porcelain=v2', '--branch'), status);
  const script = probeCode({ method: 'history', project, options: { branch: 'origin/a' } });
  const reply = execFileSync(process.execPath, ['--input-type=module'], { input: script, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(reply.slice(12)).result.commits, all.commits);
});

test('关联工作树准确标注当前分支和分离 HEAD，不跟随看板的任务分支', async t => {
  const { git, parent, project } = await scratch(t);
  git('commit', '-qm', '首次', '--allow-empty');
  const path = join(parent, '关联目录');
  git('worktree', 'add', '-q', '-b', 'other', path);
  const linked = { ...project, path };
  assert.equal((await history(linked)).commits[0].refs[0].name, 'other');
  git('-C', path, 'switch', '-q', '--detach');
  git('-C', path, 'commit', '-qm', '游离提交', '--allow-empty');
  assert.deepEqual((await history(linked)).commits[0].refs, [{ kind: 'head', name: 'HEAD' }]);
  assert.equal((await history(project)).commits.length, 1);
  git('-C', path, 'switch', '-qc', 'board/tasks');
  assert.equal((await history(linked)).commits.length, 1);
});

test('历史接口校验令牌、项目和分页，引用变化后拒绝拼接旧快照', async t => {
  const { project, git, path, parent } = await scratch(t);
  git('commit', '-qm', '首次', '--allow-empty');
  extendHistory(path, git, 82);
  const store = new Store(join(parent, 'data'));
  await store.update({ type:'project.add', data:project });
  const server = createApp(store);
  const url = await listen(server, 0);
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const { token } = await (await fetch(url + '/api/state')).json();
  const api = (suffix = '', key = token) => fetch(url + '/api/history?p=1' + suffix, { headers:{ 'x-board-token':key } });
  assert.equal((await api('', '')).status, 403);
  assert.equal((await api('&offset=-1')).status, 400);
  assert.equal((await api('&branch=--all')).status, 409);
  const first = await (await api()).json();
  assert.equal(first.commits.length, 80);
  assert.equal(first.more, true);
  const next = '&offset=80&snapshot=' + first.snapshot;
  const last = await (await api(next)).json();
  assert.equal(last.more, false);
  assert.equal(last.commits.length, 3);
  assert.equal(first.commits.at(-1).parents[0], last.commits[0].hash);
  assert.equal((await api(next + '&commit=' + last.commits[0].hash)).status, 200);
  git('commit', '-qm', '并发修改', '--allow-empty');
  assert.equal((await api(next)).status, 409);
  await store.update({ type:'project.archive', id:1, version:1 });
  assert.equal((await api()).status, 400);
});
