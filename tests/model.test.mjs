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
test('多选校验整批版本、归档状态与字段，修改保留各自的其他内容', () => {
  const s = apply(task(), add('第二项'));
  const items = s.tasks.map(({id,version}) => ({id,version}));
  const edit = { type:'task.batch', op:'edit', items, data:{status:'doing',priority:'P0',role:'ai',owner:'Codex',due:'2027-01-03'} };
  for (const bad of [[], [items[0],items[0]], [items[0],{id:2,version:0}], [{id:9,version:1}]]) {
    assert.throws(() => apply(s,{...edit,items:bad}));
  }
  assert.throws(() => apply(s,{...edit,data:{title:'错误'}}));
  const blocked = apply(s,{type:'task.edit',id:2,version:1,data:{blocked:'等待'}});
  assert.throws(() => apply(blocked,{...edit,items:blocked.tasks,data:{status:'done'}}), /阻塞/);
  assert.equal(blocked.tasks[0].status,'todo');
  const edited = validate(apply(s,edit));
  assert.equal(edited.events.length,5);
  assert.deepEqual(edited.tasks.map(t=>t.title),s.tasks.map(t=>t.title));
  assert.ok(edited.tasks.every(t=>t.owner==='Codex' && t.version===2 && t.due==='2027-01-03'));
  assert.throws(() => apply(edited,{...edit,op:'delete'}),e=>e.status===409);
  const archived = apply(edited,{...edit,items:edited.tasks,op:'archive'});
  assert.ok(archived.tasks.every(t=>t.archived));
  assert.throws(() => apply(archived,{...edit,items:archived.tasks}), /归档/);
  const active = apply(archived,{...edit,items:archived.tasks,op:'restore'});
  assert.ok(active.tasks.every(t=>!t.archived));
  const clear = apply(active,{...edit,items:active.tasks,data:{role:'none',due:''}});
  assert.ok(clear.tasks.every(t=>!t.owner && !t.due));
});
test('项目批量归档和恢复校验全部版本与目标状态，保留任务自身的归档状态', () => {
  const withTask = apply(task(),{type:'task.archive',id:1,version:1});
  const s = apply(withTask,{type:'project.add',data:{name:'另一个项目'}});
  const action = {type:'project.batch',op:'archive',items:s.projects};
  for (const items of [[],[s.projects[0],s.projects[0]],[s.projects[0],{id:2,version:9}],[{id:3,version:1}]]) {
    assert.throws(()=>apply(s,{...action,items}));
  }
  assert.throws(()=>apply(s,{...action,op:'restore'}),e=>e.status===409);
  assert.throws(()=>apply(s,{...action,op:'toggle'}));
  const archived = validate(apply(s,action));
  assert.ok(s.projects.every(p=>!p.archived && p.version===1));
  assert.ok(archived.projects.every(p=>p.archived && p.version===2));
  assert.deepEqual(archived.events.slice(-2).map(e=>[e.projectId,e.summary]),[[1,'归档项目'],[2,'归档项目']]);
  assert.throws(()=>apply(archived,{...action,items:archived.projects}),e=>e.status===409);
  const restored = validate(apply(archived,{...action,op:'restore',items:archived.projects}));
  assert.ok(restored.projects.every(p=>!p.archived && p.version===3));
  assert.deepEqual(restored.tasks,s.tasks);
  const changed = apply(restored,add('确认期间新增'));
  const remove = {...action,op:'delete',items:restored.projects,revision:restored.revision};
  assert.throws(()=>apply(changed,remove),e=>e.status===409);
  const gone = validate(apply(restored,remove));
  assert.deepEqual([gone.projects,gone.tasks,gone.events],[[],[],[]]);
  assert.equal(gone.revision,restored.revision+1);
});

test('批量删除含空项目及归档任务，同时清理对应自动备份、缓存和授权', async t=>{
  const store = await storeFor(t);
  for (const name of ['空项目','保留项目','旧项目']) await store.update({type:'project.add',data:{name}});
  await store.update({...add('保留任务'),projectId:2});
  await store.update({...add('旧任务'),projectId:3});
  const s = await store.update({type:'task.archive',id:2,version:1});
  await store.backup(s,true);
  const access = join(store.dir,'task-access.json'), cache = join(store.dir,'git-cache.json');
  await writeFile(access,JSON.stringify(s.projects.map(p=>({id:p.id,key:p.name}))));
  await writeFile(cache,JSON.stringify({1:'空项目',2:'保留项目',3:'旧项目'}));
  const next = await store.update({type:'project.batch',op:'delete',items:[s.projects[0],s.projects[2]],revision:s.revision});
  assert.deepEqual(next.projects,[s.projects[1]]);
  assert.deepEqual(next.tasks,[s.tasks[0]]);
  assert.deepEqual(next.events,s.events.filter(e=>e.projectId===2));
  assert.deepEqual(await store.read(),next);
  for (const name of await readdir(store.backups)) {
    const b = decode(await readFile(join(store.backups,name),'utf8'));
    assert.doesNotMatch(JSON.stringify(b),/空项目|旧项目|旧任务/);
  }
  assert.deepEqual(JSON.parse(await readFile(access,'utf8')),[{id:2,key:'保留项目'}]);
  assert.deepEqual(JSON.parse(await readFile(cache,'utf8')),{2:'保留项目'});
});

test('永久删除清除历史并保留版本隔离，删除空项目和最后一条记录后仍可继续写入', () => {
  const s = apply(task(),{type:'task.note',id:1,note:'记录正文'});
  const empty = validate(apply(s,{type:'task.delete',id:1,version:2}));
  assert.equal(empty.revision,s.revision+1);
  assert.deepEqual(empty.tasks,[]);
  assert.doesNotMatch(JSON.stringify(empty),/测试多分支|记录正文/);
  const next = apply(empty,add('测试新任务'));
  assert.equal(next.tasks[0].id,2);
  const remove = {type:'project.delete',id:1,version:1,revision:empty.revision};
  assert.throws(()=>apply(next,remove),e=>e.status===409);
  const gone = validate(apply(empty,remove));
  assert.deepEqual(gone.events,[]);
  assert.deepEqual(gone.projects,[]);
  const again = validate(apply(gone,{type:'project.add',data:{name:'测试'}}));
  assert.equal(again.projects[0].id,2);
  assert.equal(again.events[0].id,gone.revision+1);
});
test('自动备份同步清理，保留无关任务、同编号的独立数据和手动导出', async t => {
  const store = await storeFor(t);
  await store.update({type:'project.add',data:{name:'第一项目'}});
  await store.update({type:'project.add',data:{name:'第二项目'}});
  await store.update(add('第一任务'));
  await store.update({type:'task.note',id:1,note:'测试隐私'});
  await store.update(add('归档保留'));
  await store.update({type:'task.archive',id:2,version:1});
  const s = await store.update({...add('无关任务'),projectId:2});
  await store.backup(s,true);
  const auto = (await readdir(store.backups)).find(f=>f.startsWith('before-import-'));
  const save = (name,data)=>writeFile(join(store.backups,name),JSON.stringify(data));
  const read = async name=>decode(await readFile(join(store.backups,name),'utf8'));
  const other = apply(blank(),{type:'project.add',data:{name:'其他来源'}},'2020-03-01T00:00:00.000Z');
  const independent = apply(other,add('另一个同号任务'),'2020-03-01T00:00:00.000Z');
  await save('daily-2020-03-01.json',independent);
  await save('daily-2020-03-02.json',s);
  await save('manual.json',s);
  const after = await store.update({type:'task.delete',id:1,version:2});
  for (const file of [auto,'daily-2020-03-02.json']) {
    const b = await read(file);
    assert.doesNotMatch(JSON.stringify(b),/第一任务|测试隐私/);
    assert.deepEqual(b.tasks,after.tasks);
  }
  const archived = await store.update({type:'project.archive',id:1,version:1});
  const next = await store.update({type:'project.delete',id:1,version:2,revision:archived.revision});
  assert.deepEqual(next.projects,[s.projects[1]]);
  assert.deepEqual(next.tasks,[s.tasks[2]]);
  for (const file of [auto,'daily-2020-03-02.json']) {
    const b = await read(file);
    assert.deepEqual(b.projects,next.projects);
    assert.deepEqual(b.tasks,next.tasks);
    assert.ok(b.events.every(e=>e.projectId===2));
  }
  assert.deepEqual(await read('daily-2020-03-01.json'),independent);
  assert.deepEqual(await read('manual.json'),s);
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
