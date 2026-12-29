import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createApp, listen } from '../lib/server.mjs';
import { ROOT, Store } from '../lib/store.mjs';
import { scratch } from './fixture.mjs';
import core from '../web/model.js';
import T from '../web/handoff.js';
import { inflateRawSync } from 'node:zlib';
import { SOURCES } from '../lib/portable.mjs';
const run = promisify(execFile);

function unzip(bytes) {
  const entries = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const length = bytes.readUInt32LE(offset + 18);
    const start = offset + 30;
    const end = start + bytes.readUInt16LE(offset + 26);
    const name = bytes.toString('utf8',start,end);
    entries.set(name,inflateRawSync(bytes.subarray(end,end + length)));
    offset = end + length;
  }
  assert.equal(bytes.readUInt32LE(offset),0x02014b50);
  assert.equal(bytes.readUInt32LE(bytes.length-22),0x06054b50);
  return entries;
}

test('迁移包按文件清单打包，默认排除连接设置、运行令牌、日志和缓存',async t=>{
  const {store,api,cli,parent}=await fixture(t);
  await cli('project','本机');
  await cli('add','--project','本机','--title','迁移检查');
  await writeFile(join(store.dir,'connections.json'),JSON.stringify([{name:'server',target:'example.invalid'}]));
  await writeFile(join(store.dir,'.service.json'),'private');
  await writeFile(join(store.dir,'git-cache.json'),'private');
  await writeFile(join(store.dir,'agent-models.json'),'private');
  const response = await api('portable');
  assert.equal(response.status,200);
  const files = unzip(Buffer.from(await response.arrayBuffer()));
  assert.equal(files.size,SOURCES.length+1);
  for (const f of SOURCES) assert.ok(files.has('工程看板/'+f),f);
  assert.ok(!files.has('工程看板/data/connections.json'));
  assert.ok(!files.has('工程看板/data/agent-models.json'));
  assert.equal(JSON.parse(files.get('工程看板/data/board.json')).tasks[0].title,'迁移检查');
  const file=join(parent,'example.zip');
  await cli('pack',file,'--connections');
  const expanded=unzip(await readFile(file));
  assert.equal(expanded.size,SOURCES.length+2);
  assert.equal(JSON.parse(expanded.get('工程看板/data/connections.json'))[0].name,'server');
  assert.ok(!expanded.has('工程看板/data/.service.json'));
});

async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'board-http-'));
  t.after(() => rm(parent,{recursive:true,force:true,maxRetries:5,retryDelay:120}));
  const store = new Store(join(parent,'data'));
  const server = createApp(store);
  const url = await listen(server,0);
  t.after(() => new Promise(resolve => {server.close(resolve);server.closeAllConnections();}));
  const {token} = await (await fetch(url+'/api/state')).json();
  const api = (path, data, headers={}) => fetch(url+'/api/'+path,{
    method:data ? 'POST' : 'GET', headers:{ 'x-board-token': token,'Content-Type':'application/json',...headers },
    body: data ? JSON.stringify(data) : undefined
  });
  const cli = async (...args) => {
    const {stdout} = await run(process.execPath,[join(ROOT,'board.mjs'),...args],{env:{...process.env,BOARD_DATA:store.dir},cwd:parent,windowsHide:true});
    return stdout.trim();
  };
  return { store, url, api, cli, parent };
}
test('仅允许同源 JSON 写入，私有数据不作为网页文件公开', async t=>{
  const {store,api,url}=await fixture(t);
  const act = { type:'project.add', data:{ name:'工程' } };
  assert.equal((await api('action',act,{'x-board-token':''})).status,403);
  assert.equal((await api('action',act,{Origin:'https://test.invalid'})).status,403);
  assert.equal((await api('action',act,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await api('action',{type:'git.branch'})).status,400);
  assert.equal((await api('stop',{})).status,403);
  assert.equal((await api('action',act)).status,200);
  assert.equal((await store.read()).revision,1);
  assert.equal((await fetch(url+'/api/state',{headers:{Origin:'null'}})).status,403);
  assert.equal((await fetch(url+'/data/board.json')).ok,false);
  const doc = await fetch(url);
  assert.ok(doc.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  const body = await doc.text();
  for (const [,file] of body.matchAll(/(?:src|href)="(web\/[^"]+)"/g)) {
    assert.equal((await fetch(url+'/'+file)).status,200);
  }
  assert.equal((await api('action',{type:'task.add',projectId:1,data:{title:'甲'}})).status,200);
  const stale = await api('action',{type:'task.edit',id:1,version:0,data:{status:'doing'}});
  assert.equal(stale.status,409);
});
test('人工账号不能通过单项或批量操作分配为 AI，命令行领取和留言按人工记录', async t=>{
  const {store,api,cli}=await fixture(t);
  await cli('project','联调');
  await writeFile(join(store.dir,'human-owners.json'),'["alex.chen"]');
  await cli('add','--project','联调','--title','复核任务');
  const data = {role:'ai',owner:' Alex.Chen '};
  for (const action of [
    {type:'task.edit',id:1,version:1,data},
    {type:'task.batch',items:[{id:1,version:1}],op:'edit',data},
    {type:'task.add',projectId:1,data:{...data,title:'测试'}}
  ]) {
    const response = await api('action',action);
    assert.equal(response.status,400);
    assert.match((await response.json()).error,/人工账号/);
  }
  await cli('take','1','--as','alex.chen','--version','1');
  await cli('note','1','--as','alex.chen','--text','人工复核');
  const current=await store.read();
  assert.equal(current.tasks[0].role,'human');
  assert.equal(current.tasks[0].owner,'alex.chen');
  assert.ok(current.events.slice(-2).every(e=>e.actor==='人工 · alex.chen'));
  assert.equal((await api('run/plan',{id:1,version:3,projectVersion:1})).status,400);
});

test('HTTP 和命令行共同领取、分派及回填，恢复前保留历史', async t=>{
  const {cli,api,store,parent}=await fixture(t);
  await cli('project','联调');
  await cli('add','--project','联调','--title','复核任务','--branch','feature/多分支','--branch','main','--check','交付物','--check','复现');
  const results=await Promise.allSettled([cli('take','1','--as','Alice','--version','1'),cli('take','1','--as','Bob','--version','1')]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,2);
  const row=JSON.parse(await cli('show','1','--json')).task;
  assert.equal(row.status,'doing');
  assert.equal(row.version,2);
  await cli('note','1','--text','检查输入');
  await cli('submit','1','--commit','ede680a','--result','完成','--pass','1','--artifacts','output/a.json');
  const state=(await (await api('state')).json()).state;
  assert.equal(state.tasks[0].checks[0].done,true);
  assert.equal(state.tasks[0].status,'review');
  assert.equal((await api('action',{type:'task.return',id:1,version:4,note:'补测'})).status,200);
  await cli('submit','1','--pass','2','--result','已补测');
  await cli('approve','1','--text','复核完成');
  assert.equal((await store.read()).tasks[0].status,'done');
  const saved=join(parent,'备份.json');
  await cli('export',saved);
  await assert.rejects(()=>cli('export',saved));
  await cli('archive','1');
  assert.equal(JSON.parse(await cli('list','--json')).length,0);
  await assert.rejects(()=>cli('restore',saved));
  await cli('restore',saved,'--yes');
  assert.equal(JSON.parse(await cli('list','--branch','main','--json')).length,1);
  assert.equal(JSON.parse(await readFile(saved,'utf8')).tasks[0].archived,false);
});
test('只有项目和任务版本有效时才在本机建分支，关联失败不留下错误的引用', async t=>{
  const {git,path,project}=await scratch(t);
  await writeFile(join(path,'temp.txt'),'v1');
  git('add','.');git('commit','-qm','Initial');
  const {api,store}=await fixture(t);
  await api('action',{type:'project.add',data:project});
  await api('action',{type:'task.add',projectId:1,data:{title:'任务 1'}});
  const args={name:'fix/clean',source:'main',hash:git('rev-parse','main'),projectId:1,version:1,taskId:1,taskVersion:2};
  assert.equal((await api('branch',args)).status,409);
  assert.equal(git('branch','--list','fix/clean'),'');
  assert.equal((await api('branch',{...args,taskVersion:1})).status,200);
  assert.equal(git('rev-parse','fix/clean'),args.hash);
  assert.equal((await store.read()).tasks[0].branches[0],'fix/clean');
  assert.equal((await api('compare?p=1&target=fix%2Fclean&base=main')).status,200);
  await api('action',{type:'project.add',data:{name:'远端',host:'unconfigured',path:'/work/repo'}});
  assert.equal((await api('branch',{...args,projectId:2})).status,403);
  const data=await (await api('git')).json();
  assert.equal(data.repos[2].stale,true);
});
test('离线交接拒绝串单、错误版本和非法验收项', ()=>{
  const s=core.apply(core.blank(),{type:'project.add',data:{name:'工程'}});
  const state=core.apply(s,{type:'task.add',projectId:1,data:{title:'看板',checks:[{text:'命令',done:false}]}});
  const row=state.tasks[0];
  const reply={...T.replyTemplate(row),result:'已验证',passed:[1],commits:['a123bcf']};
  const patch=T.parseReply(row,'\x60\x60\x60json\n'+JSON.stringify(reply)+'\n\x60\x60\x60');
  assert.equal(patch.status,'review');
  assert.equal(patch.checks[0].done,true);
  for(const bad of [{version:42},{task:7},{project:2},{result:''},{commits:['not a SHA']},{passed:[2]}]){
    assert.throws(()=>T.parseReply(row,JSON.stringify({...reply,...bad})));
  }
  const blocked=T.parseReply(row,JSON.stringify({...reply,blocked:'等待输入'}));
  assert.equal(blocked.status,'doing');
});

test('普通 HTTP 操作不能伪造整组执行和内部执行状态',async t=>{
  const {api,store}=await fixture(t);
  await store.update({type:'project.add',data:{name:'工程'}});
  const before=await store.update({type:'task.add',projectId:1,data:{title:'准备执行',session:'会话A'}});
  const claim={type:'task.claim',id:1,version:1,actor:'Codex',runState:'running',data:{role:'ai',owner:'Codex'}};
  const response=await api('action',{type:'session.run',actions:[claim]});
  assert.equal(response.status,400);
  assert.match((await response.json()).error,/整组执行/);
  assert.equal((await api('action',claim)).status,400);
  assert.deepEqual(await store.read(),before);
});
