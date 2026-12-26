import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import core from '../web/model.js';
import { profile, probeCode, snapshots } from '../lib/connections.mjs';
import { Store } from '../lib/store.mjs';
import { createBranch } from '../lib/git.mjs';

test('SSH 仅接受显式配置的主机，服务器仓库拒绝 Git 写操作', async () => {
  assert.equal(profile({ name: 'lab', target: 'user@gpu-1' }).name, 'lab');
  for (const host of ['-oX', 'a;b', 'user@-host', 'a b', 'host:123', 'host\ngit', 'localhost$(echo)']) {
    assert.throws(() => profile({ name: 'lab', target: host }));
  }
  const p = { name: 'x', host: 'server', path: '/work/repo' };
  const x = core.apply(core.blank(), { type: 'project.add', data: p });
  assert.throws(() => core.apply(x, { type: 'git.branch', projectId: 1, version: 1 }), /只读/);
  await assert.rejects(() => createBranch(p, { name: 'topic' }), /只读/);
  assert.throws(() => core.apply(core.blank(), { type: 'project.add', data: { ...p, path: '../relative' } }), /绝对路径/);
});
test('通过标准输入运行独立只读程序，数据中的字符不会成为脚本', () => {
  const payload = { method: 'inspect', projects: [{ id: 2, path: "untrusted';process.exit(41);//" }] };
  const script = probeCode(payload);
  assert.ok(!script.includes('process.exit(41)'));
  assert.ok(!script.includes('createBranch'));
  const out = execFileSync(process.execPath, ['--input-type=module'], { input: script, encoding: 'utf8' });
  assert.ok(out.startsWith('BOARD_REPLY='));
  const row = JSON.parse(out.slice(12)).result[2];
  assert.ok(['error','missing'].includes(row.kind));
});
test('未授权的连接不会执行 SSH，缓存需匹配服务器、路径和基线', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-ssh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const p = { id: 1, name: 'proj', path: '/work/p', host: 'unknown', base: 'main' };
  const no = await snapshots(store, [p]);
  assert.match(no[1].message, /尚未配置/);
  const old = { 1: { key: JSON.stringify([p.host,p.path,p.base]), info: { kind: 'repo', branches: [], synced: 'saved' } } };
  await writeFile(join(dir, 'git-cache.json'), JSON.stringify(old));
  const result = await snapshots(store, [p]);
  assert.equal(result[1].stale, true);
  assert.equal(result[1].synced, 'saved');
  assert.match(result[1].error, /尚未配置/);
  const other = await snapshots(store, [{ ...p, path: '/elsewhere' }]);
  assert.equal(other[1].kind, 'error');
});
