import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createModelCatalog, createToolCatalog, modelCode, normalizeModels } from '../lib/agent-models.mjs';
import { queryModels } from '../lib/agent-worker.mjs';
import { createApp, listen } from '../lib/server.mjs';
import { Store } from '../lib/store.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'board-models-'));
  t.after(() => rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120}));
  const store = new Store(dir);
  for (const data of [{name:'本地'}, {name:'第二个工程'}, {name:'远端',host:'server',path:'/repo'}]) {
    await store.update({type:'project.add',data});
  }
  const connect = machine => writeFile(join(dir,'connections.json'),
    JSON.stringify([{name:'server',target:'test.invalid',machine}]));
  await connect('verified');
  return {store,connect};
}

test('官方 CLI 协议仅请求目录，Codex 处理分页并排除隐藏项，Claude 不传提示词和账户信息', async () => {
  const fake = (agent,script) => queryModels({agent},{command:[process.execPath,'-e',script,'--']});
  const codex = await fake('Codex',`
    const args = process.argv.slice(1);
    if (args[0] !== 'app-server') process.exit(1);
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params} = JSON.parse(line);
      if (method === 'initialized') return;
      if (method === 'initialize') return console.log(JSON.stringify({id,result:{}}));
      if (method !== 'model/list' || params.includeHidden) process.exit(1);
      const second = params.cursor === 'next';
      console.log(JSON.stringify({id,result:{data:[{id:'secret',hidden:true},{
        id:second ? 'next-model' : 'first-model', isDefault:!second,
        supportedReasoningEfforts:[{reasoningEffort:second?'newlevel':'medium'}]
      }],nextCursor:second?null:'next'}}));
    });`);
  assert.deepEqual(codex.map(row=>[row.id,row.efforts]),[['first-model',['medium']],['next-model',['newlevel']]]);
  const claude = await fake('Claude',`
    const request = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
    if (!process.argv.includes('--safe-mode') || request.type !== 'control_request' ||
        request.request.subtype !== 'initialize') process.exit(1);
    console.log(JSON.stringify({type:'control_response',response:{
      request_id:request.request_id,subtype:'success',response:{account:{private:'private@example.com'},models:[
        {value:'default',supportedEffortLevels:['low']},{value:'future-model',supportedEffortLevels:['high']},
        {value:'basic',supportsEffort:false}
      ]}
    }}));`);
  assert.doesNotMatch(JSON.stringify(claude),/private/);
  const catalog = normalizeModels('Claude',claude);
  assert.deepEqual(catalog.defaultEfforts,['low']);
  assert.deepEqual(catalog.models.map(m=>[m.id,m.efforts]),[['future-model',['high']],['basic',[]]]);
  const agy = await fake('Antigravity',`
    if (process.argv[1] !== 'models') process.exit(1);
    console.log('brand-new-high\\tNew (High)\\nbrand-new-low   New (Low)\\nother\\tOther');`);
  const rows = normalizeModels('Antigravity',agy).models;
  assert.deepEqual(rows.map(m=>m.efforts),[['low','high'],['low','high'],[]]);
  await assert.rejects(fake('Codex',`console.log('invalid')`),/模型列表/);
  await assert.rejects(fake('Antigravity',`console.error('private');process.exit(2)`),/模型列表/);
  await assert.rejects(queryModels({agent:'Claude'},{command:[process.execPath,'-e','setInterval(()=>{},1000)','--'],timeout:100}),/超时/);
});

test('同一台机器合并请求，按工具隔离并持久缓存，自动到期或强制刷新，失败和空目录不覆盖', async t=>{
  const {store} = await fixture(t);
  let time = Date.now(), counter = 0, mode = 'ok';
  const options = {now:()=>time, discover:async (connection,{agent})=>{
    assert.equal(connection,null);
    const id = agent + '-' + ++counter;
    await delay(50);
    if (mode === 'empty') return [];
    if (mode === 'bad') return [{id:'--flag',efforts:[]}];
    if (mode === 'offline') throw new Error('暂时离线');
    return [{id,efforts:['high'],private:'not-for-cache'}];
  }};
  let load = createModelCatalog(store,options);
  const data = {projectIds:[1],agent:'Codex'};
  const original = await store.read();
  assert.equal((await load({...data,mode:'cache'})).due,true);
  assert.equal(counter,0);
  const [a,b] = await Promise.all([load(data),load({...data,projectIds:[2,1]})]);
  assert.deepEqual(a,b);
  assert.equal(a.refreshIn,15*60000);
  assert.equal(a.models[0].id,'Codex-1');
  assert.equal((await load({...data,agent:'Claude'})).models[0].id,'Claude-2');
  load = createModelCatalog(store,options);
  assert.deepEqual(await load(data),a);
  const second = await load({...data,mode:'refresh'});
  assert.equal(second.models[0].id,'Codex-3');
  time += 15*60000 + 1;
  const cached = await load({...data,mode:'cache'});
  assert.equal(cached.due,true);
  assert.deepEqual(cached.models,second.models);
  const latest = await load(data);
  assert.equal(latest.models[0].id,'Codex-4');
  const cache = () => readFile(join(store.dir,'agent-models.json'),'utf8');
  const saved = await cache();
  assert.doesNotMatch(saved,/not-for-cache/);
  for (mode of ['empty','bad','offline']) {
    const failed = await load({...data,mode:'refresh'});
    assert.deepEqual(failed.models,latest.models);
    assert.equal(failed.updated,latest.updated);
    assert.ok(failed.error);
    assert.equal(await cache(),saved);
  }
  mode = 'ok';
  assert.ok((await load(data)).error);
  time += 61000;
  assert.equal((await load(data)).models[0].id,'Codex-8');
  assert.deepEqual(await store.read(),original);
});

test('只按项目已验证的主机查模型，跨主机批量指派取交集，主机变更不复用原缓存',async t=>{
  const {store,connect} = await fixture(t);
  let fail = false;
  const discover = async (connection,{roots}) => {
    if (!connection) return [{id:'local',efforts:[]},{id:'both',efforts:['low','high']}];
    assert.deepEqual(roots,['/repo']);
    if (fail) throw new Error('连接失败');
    return [{id:connection.machine,efforts:[]},{id:'both',efforts:['high','max']}];
  };
  const load = createModelCatalog(store,{discover});
  const data = {projectIds:[3],agent:'Codex'};
  const remote = await load(data);
  assert.equal(remote.models[0].id,'verified');
  const combined = await load({...data,projectIds:[1,2,3]});
  assert.equal(combined.hosts,2);
  assert.deepEqual(combined.models,[{id:'both',efforts:['high']}]);
  fail = true;
  assert.deepEqual((await load({...data,mode:'refresh'})).models,remote.models);
  await connect('new-host');
  const missing = await load(data);
  assert.deepEqual(missing.models,[]);
  assert.equal(missing.updated,0);
  await connect('');
  await assert.rejects(load(data),/验证 SSH/);
  const script = modelCode({agent:'Codex',machine:'invalid/test',roots:["'; process.exit(41); //"]});
  assert.ok(!script.includes('exit(41)'));
  assert.match(execFileSync(process.execPath,['--input-type=module'],{input:script,encoding:'utf8'}),/主机不匹配/);
});

test('按主机探测已适配的工具，跨主机取交集，下次打开能识别新安装的 Pi', async t=>{
  const {store,connect} = await fixture(t);
  const seen = [], remote = ['Codex','unknown'];
  const tools = createToolCatalog(store,{detect:async (connection,{roots})=>{
    seen.push([connection?.machine,roots]);
    return connection ? remote : ['Codex','Claude','Pi','unknown'];
  }});
  const data = {projectIds:[1,2,3,3]};
  assert.deepEqual(await tools(data),{agents:['Codex'],hosts:2,error:''});
  assert.deepEqual(seen,[[undefined,[]],['verified',['/repo']]]);
  remote.push('Pi');
  assert.deepEqual((await tools(data)).agents,['Codex','Pi']);
  const before = seen.length;
  await connect('');
  await assert.rejects(tools({projectIds:[3]}),/验证 SSH/);
  assert.equal(seen.length,before);
});

test('目录接口要求看板令牌和合法的工具、项目，客户端不能指定主机或程序',async t=>{
  const {store} = await fixture(t);
  const seen = [];
  const server = createApp(store,{catalogOptions:{
    discover:async (...args)=>{seen.push(args);return [{id:'known',efforts:[]}];},
    detect:async (...args)=>{seen.push(args);return ['Pi'];}
  }});
  const url = await listen(server,0);
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const {token} = await (await fetch(url+'/api/state')).json();
  const call = (data,auth=token,route='models') => fetch(url+'/api/agent/'+route,{method:'POST',
    headers:{'Content-Type':'application/json','X-Board-Token':auth},body:JSON.stringify(data)});
  const input = {projectIds:[1],agent:'Codex',target:'bad',command:['invalid'],roots:['/bad']};
  assert.equal((await call(input,'bad')).status,403);
  assert.equal((await call({...input,agent:'arbitrary'})).status,400);
  assert.ok(!(await call({...input,projectIds:[99]})).ok);
  assert.equal((await call(input)).status,200);
  assert.equal((await call(input,'bad','tools')).status,403);
  const found = await call(input,token,'tools');
  assert.deepEqual((await found.json()).agents,['Pi']);
  assert.deepEqual(seen,[[null,{agent:'Codex',roots:[]}],[null,{roots:[]}]]);
});
