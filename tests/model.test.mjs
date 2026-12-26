import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import core from '../web/model.js';
import { Store, decode } from '../lib/store.mjs';

const { apply, blank, ref, validate } = core;
const starting = () => apply(blank(), { type: 'project.add', data: { name: '测试', base: 'main' } });
const add = title => ({ type: 'task.add', projectId: 1, data: { title } });
const task = () => apply(starting(), add('测试多分支'));
test('三方草稿合并保持责任方和负责人一致，禁止合入已归档任务',()=>{
  const s = task();
  const base = s.tasks[0];
  const local = { ...base, role:'ai', owner:'Codex', title:'甲版', branches:['main'] };
  const latest = { ...base, role:'human', owner:'人', title:'乙版', result:'新结果', version:2 };
  const merge = core.reconcile(base,local,latest);
  assert.deepEqual(merge.conflicts.map(c=>c.key),['title','role']);
  assert.deepEqual(merge.conflicts[1].local,{role:'ai',owner:'Codex'});
  assert.deepEqual(merge.merged.branches,['main']);
  assert.equal(merge.merged.result,'新结果');
  assert.throws(()=>core.reconcile(base,local,{...latest,archived:true}),/归档/);
});
async function storeFor(t) {
  const dir = await mkdtemp(join(tmpdir(), 'board-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return new Store(dir);
}
test('AI 领取、提交、退回、复审和人工验收，历史不可变', () => {
  const orig = task();
  let s = apply(orig, { type: 'task.claim', id: 1, version: 1, actor: 'AI', data: { owner: 'Codex' } });
  assert.equal(s.tasks[0].status, 'doing');
  assert.equal(orig.tasks[0].status, 'todo');
  assert.throws(() => apply(s, { type: 'task.claim', id: 1, version: 2 }), /领取/);
  assert.throws(() => apply(s, { type: 'task.submit', id: 1, version: 2 }), /结果/);
  s = apply(s, { type: 'task.submit', id: 1, version: 2, data: {
    result: '回归完成', commits: ['A8BDCFE'], branches: ['exp/路径', 'main', 'main']
  } });
  assert.deepEqual(s.tasks[0].branches, ['exp/路径', 'main']);
  assert.equal(s.tasks[0].commits[0], 'a8bdcfe');
  assert.equal(s.events.at(-1).note, '回归完成');
  assert.throws(() => apply(s, { type: 'task.return', id: 1, version: 3 }), /退回原因/);
  s = apply(s, { type: 'task.return', id: 1, version: 3, note: '补测' });
  s = apply(s, { type: 'task.submit', id: 1, version: 4, data: { result: '补测通过' } });
  s = apply(s, { type: 'task.approve', id: 1, version: 5 });
  assert.equal(s.tasks[0].status, 'done');
  assert.equal(s.revision, 7);
  assert.deepEqual(s, validate(s));
});
test('拒绝陈旧修改，留言可并发追加', () => {
  const s = task();
  const t = apply(s, { type: 'task.note', id: 1, note: '复查' });
  assert.throws(() => apply(t, { type: 'task.edit', id: 1, version: 1, data: { priority: 'P1' } }),
    e => e.status === 409);
  assert.equal(apply(t, { type: 'task.note', id: 1, note: '收到' }).events.length, 4);
  assert.throws(() => apply(t, { type: 'task.edit', id: 1, version: 2, data: { projectId: 2 } }), /未知/);
});
test('创建、归档及恢复项目和任务，限制重名和无效状态', () => {
  const s = task();
  assert.throws(() => apply(s, { type: 'project.add', data: { name: '测试' } }), /名称/);
  const a = apply(s, { type: 'project.archive', id: 1, version: 1 });
  assert.throws(() => apply(a, add('另一项')), /恢复项目/);
  const b = apply(a, { type: 'project.archive', id: 1, version: 2 });
  const c = apply(b, { type: 'task.archive', id: 1, version: 1 });
  assert.throws(() => apply(c, { type: 'task.note', id: 1, note: '已归档' }), /恢复任务/);
  const d = apply(c, { type: 'task.archive', id: 1, version: 2 });
  assert.equal(d.tasks[0].archived, false);
  assert.throws(() => apply(d, { type: 'task.edit', id: 1, version: 3, data: { blocked: '需确认', status: 'done' } }), /阻塞/);
});
test('备份检查、导入后修订号与旧窗口隔离', () => {
  const s = task();
  const copy = decode('\uFEFF' + JSON.stringify(s));
  assert.deepEqual(copy, s);
  const newer = apply(s, add('新任务'));
  const r = apply(newer, { type: 'restore', revision: 3, data: s });
  assert.equal(r.tasks.length, 1);
  assert.equal(r.revision, 4);
  assert.deepEqual(r, validate(r));
  assert.throws(() => apply(r, { type: 'task.archive', id: 1, version: 1 }), /更新/);
  assert.throws(() => apply(newer, { type: 'restore', revision: 2, data: copy }), /重新确认/);
  for (const bad of [{}, null, { ...s, schema: 3 }, { ...s, nextTask: 1 }, { ...s, projects: [] },
    { ...s, tasks: [...s.tasks, s.tasks[0]] }, { ...s, events: s.events.slice(0, 1) }]) {
    assert.throws(() => validate(bad));
  }
});
test('分支、标题和日期的边界', () => {
  assert.equal(ref('exp/网格-A_2'), 'exp/网格-A_2');
  for (const bad of ['--force', '../x', 'abc..c','a/.b','xx\\path','abc[]','@{1}','a.lock','HEAD','*','a:1','a b']) {
    assert.throws(() => ref(bad), bad);
  }
  assert.throws(() => apply(starting(), add('  ')), /标题/);
  assert.throws(() => apply(starting(), { ...add('x'), data: { title: 'x', due: '2026-02-29' } }), /日期/);
});
test('多实例并发写入不丢失，备份可读，损坏文件保持原样', async t => {
  const store = await storeFor(t);
  await store.update({ type: 'project.add', data: { name: '项目' } });
  await Promise.all(Array.from({ length: 14 }, (_, i) => new Store(store.dir).update(add('任务 ' + i))));
  const s = await store.read();
  assert.equal(s.tasks.length, 14);
  assert.equal(s.events.length, 15);
  await store.update({ type: 'restore', revision: 15, data: starting() });
  const files = await readdir(store.backups);
  const saved = files.find(f => f.startsWith('before-import-'));
  assert.deepEqual(decode(await readFile(join(store.backups, saved), 'utf8')), s);
  await writeFile(store.path, 'bad');
  await assert.rejects(() => store.update(add('拒绝覆盖')), /backups/);
  assert.equal(await readFile(store.path, 'utf8'), 'bad');
});
