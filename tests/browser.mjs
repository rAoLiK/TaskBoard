// Optional browser regression. Only disposable repositories and test data are mutated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createApp, listen } from '../lib/server.mjs';
import { ROOT, Store } from '../lib/store.mjs';
import { linkProject } from '../lib/task-sync.mjs';
import { scratch, extendHistory } from './fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const launch = process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } :
  { channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome') };
const options = { ...launch, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-background-networking'] };

async function setup(t) {
  const { parent, path, git } = await scratch(t);
  await writeFile(join(path,'file.txt'),'base\n');
  git('add','.');
  git('commit','-qm','Initial revision');
  git('switch','-q','-c','feat/rtl');
  await writeFile(join(path,'file.txt'),'base\nRTL\n');
  git('commit','-qam','RTL update');
  git('switch','-q','main');
  const store = new Store(join(parent,'data'));
  const server = createApp(store);
  const url = await listen(server,0);
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const browser = await chromium.launch(options);
  t.after(() => browser.close());
  const ctx = await browser.newContext({ locale:'zh-CN', viewport:{ width:1366, height:800 },
    permissions:['clipboard-read','clipboard-write'] });
  const errors = [];
  ctx.on('page', p => {
    p.on('pageerror', e => errors.push(e.message));
    p.on('console', m => { if (m.type() === 'error' && !m.text().includes('409')) errors.push(m.text()); });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  page.setDefaultNavigationTimeout(10000);
  await page.goto(url);
  const loc = sel => page.locator(sel).first();
  const click = sel => loc(sel).click();
  const fill = (name, value) => loc('#field-' + name).fill(value);
  const select = (name, value) => loc('#field-' + name).selectOption(value);
  const act = name => click('[data-do="' + name + '"]');
  const button = name => page.getByRole('button',{name,exact:true}).first().click();
  const submit = () => click('#panel button[type=submit]');
  const confirm = () => click('#question button[type=submit]');
  const closed = () => loc('#panel').waitFor({state:'hidden'});
  const tab = name => click('[data-tab="' + name + '"]');
  const synced = () => page.waitForFunction(()=>!window.Board.syncing);
  const current = async()=> (await store.read()).tasks[0];
  return { page,ctx,errors,loc,click,fill,select,act,button,submit,confirm,closed,tab,synced,current,store,parent,path,git,url };
}

test('提交历史绘制分支树，支持搜索、文件统计、定位父提交、范围切换与窄屏详情', { timeout: 45000 }, async t=>{
  const { page, errors, loc, click, button, act, closed, synced, store, path, git } = await setup(t);
  git('commit','-qm','独立提交','--allow-empty');
  git('merge','--no-ff','feat/rtl','-qm','合并 RTL <img src=x>','-m','多行正文\n<probe>');
  const merge = git('rev-parse','HEAD');
  const feature = git('rev-parse','feat/rtl');
  git('tag','-a','v1.0','-m','发布版');
  git('update-ref','refs/remotes/origin/main',merge);
  git('branch','feat/very-long-branch-name-for-overflow-checking-0123456789',feature);
  await store.update({type:'project.add',data:{name:'分支树示例工程与较长项目标题',path,base:'main',color:'#374475',
    overrides:[{scope:'branch',target:'feat/rtl',color:'#855036'}]}});
  await page.reload(); await synced();
  await button('Git 分支'); await act('history');
  const rows = page.locator('.history-row');
  const detail = loc('.history-detail');
  const history = name => click('[data-history='+name+']');
  await rows.first().waitFor();
  assert.equal(await rows.count(),4);
  const styles = (selector, props) => loc(selector).evaluate((el, props) =>
    props.map(k => getComputedStyle(el)[k]), props);
  const sameStyle = async (before, after, ...properties) => {
    assert.deepEqual(await styles(after, properties), await styles(before, properties), after);
  };
  await sameStyle('.git-table th','.history-columns','fontSize','fontWeight','backgroundColor','borderBottomColor');
  await sameStyle('#git-q','#history-q','fontSize','borderRadius','borderColor','backgroundColor');
  const branchName = name => `.git-table .ref-cell [data-branch="${name}"] bdi, .git-table .ref-cell [data-branch="${name}"]:not(:has(bdi))`;
  await sameStyle(branchName('main'),'.history-row .history-ref.head','color','fontFamily');
  await sameStyle(branchName('feat/rtl'),'.history-row .history-ref.local','color','fontFamily');
  await sameStyle('.git-table [data-do=compare]','.history-detail-head [data-do=copy-value]','color');
  assert.equal(await page.locator('.history-graph > g[transform]').count(),4);
  assert.equal(await page.locator('.history-graph path').count(),6);
  assert.match(await detail.textContent(),/合并 RTL <img src=x>[\s\S]*HEAD[\s\S]*origin\/main[\s\S]*v1.0[\s\S]*<probe>/);
  assert.equal(await page.locator('.history-content img,.history-content probe').count(),0);
  await act('copy-value');
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),merge);
  await history('files');
  assert.match(await loc('.history-file').textContent(),/file\.txt[\s\S]*\+1/);
  await click('[data-hash="'+feature+'"]');
  assert.match(await detail.textContent(),/RTL update/);
  await loc('#history-q').fill('rtl');
  assert.equal(await page.locator('.history-row.match').count(),2);
  assert.equal(await rows.count(),4);
  await loc('#history-q').press('Enter');
  assert.match(await detail.textContent(),/RTL update/);
  await loc('#history-q').fill('无此消息');
  assert.match(await loc('.history-find').textContent(),/无匹配/);
  await loc('#history-q').fill('');
  await rows.first().press('ArrowDown');
  assert.equal(await rows.nth(1).getAttribute('aria-current'),'true');
  await loc('#history-branch').selectOption('feat/rtl');
  await rows.first().waitFor();
  assert.equal(await rows.count(),2);
  assert.match(await rows.first().textContent(),/RTL update/);
  for (const width of [1024,768,390,320]) {
    await page.setViewportSize({width,height:720});
    assert.ok(await loc('#panel').evaluate(el=>el.scrollWidth <= el.clientWidth+1), 'dialog width ' + width);
    assert.ok(await loc('.history-list').evaluate(el=>el.scrollWidth <= el.clientWidth+1), 'graph width ' + width);
  }
  await rows.last().click();
  assert.ok(await detail.isVisible());
  assert.match(await detail.textContent(),/首次提交/);
  await history('back');
  assert.ok(await rows.first().isVisible());
  await act('close'); await closed();
  await page.setViewportSize({width:1366,height:800});
  await click('[data-do=history][data-branch="feat/rtl"]');
  await rows.first().waitFor();
  assert.equal(await loc('#history-branch').inputValue(),'feat/rtl');
  assert.equal(await rows.count(),2);
  await act('close'); await closed();
  assert.equal(git('rev-parse','HEAD'),merge);
  assert.deepEqual(errors,[]);
});

test('提交历史分页时保持图与列表对齐，旧请求不能覆盖新范围', { timeout: 45000 }, async t=>{
  const { page, errors, loc, click, button, act, synced, store, path, git } = await setup(t);
  extendHistory(path,git,82);
  await store.update({type:'project.add',data:{name:'分页测试',path,base:'main'}});
  await page.reload(); await synced(); await button('Git 分支');
  await click('[data-do=history][data-branch=main]');
  const rows = page.locator('.history-row');
  await rows.first().waitFor();
  assert.equal(await rows.count(),80);
  await rows.last().click();
  await click('[data-history=parent]');
  await rows.nth(82).waitFor();
  assert.equal(await rows.nth(80).getAttribute('aria-current'),'true');
  const height = await loc('.history-graph').evaluate(el=>el.getBoundingClientRect().height);
  assert.equal(height,await loc('.history-rows').evaluate(el=>el.getBoundingClientRect().height));
  assert.equal(await page.locator('[data-history=more]').count(),0);
  let release;
  const paused = new Promise(resolve=>{ release=resolve; });
  let started;
  const requested = new Promise(resolve=>{ started=resolve; });
  await page.route('**/api/history?*local=1',async route=>{
    const response = await route.fetch();
    started();
    await paused;
    await route.fulfill({response});
  });
  await loc('#history-branch').selectOption(':local');
  await requested;
  await loc('#history-branch').selectOption('feat/rtl');
  await rows.first().waitFor();
  const sent = page.waitForResponse(r=>r.url().endsWith('local=1'));
  release();
  await (await sent).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
  assert.equal(await rows.count(),2);
  assert.equal(await loc('#history-branch').inputValue(),'feat/rtl');
  await act('close');
  assert.deepEqual(errors,[]);
});

test('提交搜索区分未加载和查无结果，手动选择与前后匹配使用同一位置', {timeout:45000}, async t=>{
  const { page, loc, click, errors, synced, store, path, git } = await setup(t);
  extendHistory(path,git,81);
  await store.update({type:'project.add',data:{name:'检索测试',path,base:'main'}});
  await page.reload(); await synced(); await click('nav [data-view=git]');
  await click('[data-do=history][data-branch=main]');
  const rows = page.locator('.history-row');
  const search = loc('#history-q'), more = loc('[data-history=search-more]');
  const status = () => loc('.history-find [role=status]').innerText();
  await rows.first().waitFor();
  await search.fill('Initial revision');
  assert.equal(await rows.count(),80);
  assert.match(await loc('.history-search-more').innerText(),/80 条中无匹配/);
  for (const width of [1024,768,390,320]) {
    await page.setViewportSize({width,height:720});
    assert.ok(await more.isVisible());
    assert.ok(await loc('.history-toolbar').evaluate(el=>el.scrollWidth <= el.clientWidth + 1));
  }
  await more.click(); await rows.nth(81).waitFor();
  assert.equal(await rows.last().getAttribute('aria-current'),'true');
  assert.equal(await search.inputValue(),'Initial revision');
  assert.equal(await status(),'1 / 1');
  assert.equal(await more.isVisible(),false);
  await search.fill('未知提交');
  assert.equal(await status(),'无匹配');
  await page.setViewportSize({width:1366,height:800});
  await search.fill('Revision 7');
  const matches = page.locator('.history-row.match');
  assert.equal(await matches.count(),11);
  await matches.nth(6).click();
  assert.equal(await status(),'7 / 11');
  await search.press('Enter');
  assert.equal(await matches.nth(7).getAttribute('aria-current'),'true');
  await search.press('Shift+Enter');
  assert.equal(await status(),'7 / 11');
  await matches.nth(6).press('ArrowDown');
  assert.equal(await status(),'8 / 11');
  await click('.history-parent');
  assert.equal(await status(),'9 / 11');
  await rows.last().click();
  assert.equal(await status(),'共 11 条');
  await search.press('Enter');
  assert.equal(await status(),'1 / 11');
  await search.press('Shift+Enter');
  assert.equal(await status(),'11 / 11');
  assert.deepEqual(errors,[]);
});

test('筛选时控件不跳动，窄屏能看全任务标题、标签页和操作组', {timeout:45000}, async t=>{
  const { page, loc, click, errors, synced, store, path } = await setup(t);
  await store.update({type:'project.add',data:{name:'开发工程',path}});
  await store.update({type:'task.add',projectId:1,data:{
    title:'检查多分支任务的筛选和编辑布局',role:'ai',owner:'Codex',branches:['feat/rtl','main'],
    checks:[{text:'复核提交历史',done:false}]
  }});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await click('[data-mode=list]');
  const boxes = selector => page.locator(selector).evaluateAll(els=>els.map(el=>el.getBoundingClientRect().toJSON()));
  const fields = '.filters .search, .filters select';
  for (const width of [1366,1080,1024,768,390,320]) {
    await page.setViewportSize({width,height:800});
    const before = await boxes(fields);
    await loc('#task-q').fill('多分支');
    assert.deepEqual(await boxes(fields),before,'搜索时筛选框移位 ' + width);
    const tools = await boxes('.filters .check, .filters button.link:visible');
    assert.equal(new Set(tools.map(b=>b.y + b.height / 2)).size,1,'筛选操作换行 ' + width);
    assert.ok(await loc('.filters').evaluate(el=>el.scrollWidth <= el.clientWidth + 1));
    if (width <= 390) {
      const [viewport,title] = await boxes('#results .scroll, .task-name');
      assert.ok(title.right <= viewport.right + 1,'标题列超出首屏 ' + width);
    }
    await loc('#task-q').fill('');
  }
  await click('.task-name button');
  await loc('#field-title').waitFor();
  const tabs = await boxes('.subtabs button');
  assert.equal(tabs.length,4);
  assert.equal(tabs[0].y,tabs[1].y);
  assert.equal(tabs[2].y,tabs[3].y);
  const actions = await boxes('.task-actions button:visible');
  assert.equal(actions.length,3);
  assert.equal(new Set(actions.map(b=>b.y)).size,1);
  assert.ok(await loc('.dialog-foot').evaluate(el=>el.scrollWidth <= el.clientWidth + 1));
  await page.setViewportSize({width:1366,height:800});
  const controls = await boxes('.task-meta input, .task-meta select, .branch-editor input, [data-do=add-ref]');
  assert.equal(new Set(controls.map(b=>b.height)).size,1);
  assert.deepEqual(errors,[]);
});

test('横向滚动后分支名仍可见，多分支计数不被长名称截断，键盘操作保留焦点', {timeout:45000}, async t=>{
  const { page, loc, click, errors, synced, store, path, git } = await setup(t);
  const branch = 'feat/very-long-branch-name-for-overflow-checking-0123456789';
  git('branch',branch);
  await store.update({type:'project.add',data:{name:'开发工程',path}});
  await store.update({type:'task.add',projectId:1,data:{
    title:'联调',branches:[branch,'main','feat/rtl']
  }});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await page.setViewportSize({width:390,height:800});
  const focused = selector => loc(selector).evaluate(el=>el === document.activeElement);
  const enter = async selector => {
    await loc(selector).press('Enter');
    assert.ok(await focused(selector),'操作后应保留焦点 ' + selector);
  };
  await page.keyboard.press('Tab');
  for (const mode of ['status','branches']) {
    await enter('[data-mode='+mode+']');
    const label = loc('.task-card .branch-name');
    assert.equal(await label.locator('.more').innerText(),'+2');
    assert.ok(await label.evaluate(el=>el.scrollWidth <= el.clientWidth + 1 &&
      el.firstElementChild.scrollWidth > el.firstElementChild.clientWidth));
  }
  await enter('[data-mode=list]');
  assert.equal(await loc('.task-table .branch-name .more').innerText(),'+2');
  const left = () => loc('#results .scroll').evaluate(el=>el.scrollLeft);
  await loc('[data-by=updated]').scrollIntoViewIfNeeded();
  const offset = await left();
  assert.ok(offset > 0);
  await enter('[data-by=updated]');
  assert.equal(await left(),offset);
  for (const view of ['board','projects']) {
    await click('nav [data-view='+view+']');
    const start = '[data-do=batch-start]';
    await loc(start).press('Enter');
    await loc('[data-do=batch-end]').press('Enter');
    assert.ok(await focused(start));
    await loc(start).press('Enter');
    await page.keyboard.press('Escape');
    assert.ok(await focused(start));
  }
  await click('nav [data-view=git]');
  const table = loc('.git-scroll');
  for (const width of [768,390,320]) {
    await page.setViewportSize({width,height:800});
    assert.ok(await table.evaluate(el=>{
      el.scrollLeft = el.scrollWidth;
      const {left,right} = el.getBoundingClientRect();
      return el.scrollLeft > 0 && [...el.querySelectorAll('tbody tr')].every(row=>{
        const name = row.cells[0].getBoundingClientRect();
        const count = row.querySelector('.branch-count').getBoundingClientRect();
        const end = row.lastElementChild.lastElementChild.getBoundingClientRect();
        return Math.abs(name.left-left)<1 && name.right<=count.left &&
          count.width>=32 && count.height>=32 && end.right<=right+1;
      });
    }),'窄屏分支名和操作应同时可见 ' + width);
  }
  const count = loc('.branch-count[data-branch="feat/rtl"]');
  assert.match(await count.getAttribute('aria-label'),/feat\/rtl.*1 项/);
  await count.click();
  assert.equal(await loc('#branch-filter').inputValue(),'1:feat/rtl');
  assert.deepEqual(errors,[]);
});

test('浏览器接入工程，桌面修改写入本地分支，AI 提交后保留并合并草稿', { timeout: 75000 }, async t=>{
  const { page, errors, loc, fill, act, button, submit, confirm, closed, synced, current, parent, path, git } = await setup(t);
  const initial = git('rev-parse','HEAD');
  await act('new-project'); await fill('name','多工作树'); await fill('path',path);
  await submit(); await closed(); await synced();
  await button('项目管理'); await act('link-project');
  await loc('#question select[name=mode]').selectOption('init'); await confirm();
  await page.waitForFunction(()=>Board.project(1)?.taskHead && Board.sources[1]?.head);
  assert.match(await loc('.project-table').innerText(),/board\/tasks/);
  await button('任务看板'); await act('add-task'); await fill('title','工程任务');
  await submit(); await closed();
  const read = () => JSON.parse(git('show','board/tasks:tasks.jsonl'));
  assert.equal(read().title,'工程任务');
  await act('task'); await fill('title','桌面已保存'); await submit(); await closed();
  assert.equal(read().title,'桌面已保存');
  await act('task'); await act('handoff');
  assert.equal(await loc('#brief-mode').inputValue(), 'project');
  assert.match(await loc('#brief-text').inputValue(),/board\/tasks:tasks\.jsonl.*id=1/);
  await loc('#no').click();
  await fill('description','窗口草稿');
  const dir = join(parent,'worktree');
  git('worktree','add','-q',dir,'board/tasks');
  await writeFile(join(dir,'tasks.jsonl'),JSON.stringify({ ...read(), status:'doing', role:'ai', owner:'Codex' }) + '\n');
  git('-C',dir,'commit','-qm','AI update','--','tasks.jsonl');
  git('worktree','remove',dir);
  await submit(); await loc('[data-error]:visible').waitFor();
  assert.equal(await loc('#field-description').inputValue(),'窗口草稿');
  await act('merge-draft');
  await loc('#question .merge-summary').waitFor();
  await confirm();
  await page.waitForFunction(()=>document.querySelector('#field-owner')?.value==='Codex');
  assert.equal(await loc('#field-description').inputValue(),'窗口草稿');
  await submit(); await closed(); await synced();
  assert.equal(read().description,'窗口草稿');
  assert.equal(read().status,'doing');
  assert.equal((await current()).owner,'Codex');
  assert.equal(git('rev-parse','HEAD'), initial);
  assert.equal(git('status','--porcelain'),'');
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  assert.equal(await page.locator('.task-card').count(),1);
  assert.match(await loc('.task-card').innerText(),/桌面已保存/);
  assert.deepEqual(errors,[]);
});

test('三种视图多选、筛选、跨项目修改与归档，确认后永久删除任务和项目', {timeout:75000}, async t=>{
  const { page, errors, loc, fill, select, click, act, button, confirm, closed, synced, store, path, git } = await setup(t);
  await store.update({type:'project.add', data:{name:'工程项目',path}});
  await store.update({type:'project.add', data:{name:'桌面项目'}});
  await store.update({type:'task.add',projectId:1,data:{title:'多分支任务',branches:['main','feat/rtl']}});
  await store.update({type:'task.add',projectId:1,data:{title:'工程任务二'}});
  await store.update({type:'task.add',projectId:2,data:{title:'桌面任务三'}});
  await linkProject(store,1,{init:true});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const cards = '.task-card[data-id="1"]';
  const count = () => loc('#selection-count').innerText();
  const batch = op => click('[data-do=batch][data-op=' + op + ']');
  const finished = () => loc('[data-do=batch-start]').waitFor();
  await button('批量管理');
  assert.ok(await loc('[data-op=delete]').isDisabled());
  await click(cards);
  assert.equal(await count(),'已选 1 项');
  assert.equal(await loc(cards).getAttribute('draggable'),'false');
  assert.ok(await loc('#select-all').evaluate(el=>el.indeterminate));
  await button('按分支');
  assert.equal(await page.locator(cards+'[aria-pressed=true]').count(),2);
  await click(cards);
  assert.equal(await count(),'已选 0 项');
  await click('#select-all');
  assert.equal(await count(),'已选 3 项');
  await button('列表');
  await loc('#task-q').fill('多分支');
  assert.equal(await count(),'已选 1 项');
  await loc('#task-q').fill('');
  assert.equal(await count(),'已选 1 项');
  await click('.task-table tr[data-id="3"] .task-name');
  assert.equal(await count(),'已选 2 项');
  await batch('edit');
  assert.ok(await loc('#question button[type=submit]').isDisabled());
  await select('batch-status','doing'); await select('batch-priority','P1');
  await select('batch-role','ai'); await fill('batch-owner','Codex'); await fill('batch-due','2027-02-02');
  await confirm(); await finished();
  const tasks = (await store.read()).tasks.sort((a,b)=>a.id-b.id);
  assert.ok([tasks[0],tasks[2]].every(t=>t.status==='doing' && t.priority==='P1' && t.owner==='Codex' && t.due==='2027-02-02'));
  assert.equal(tasks[1].version,1);
  assert.match(git('show','board/tasks:tasks.jsonl'),/Codex/);
  await loc('#priority-filter').selectOption('P1');
  await act('batch-start'); await click('#select-all'); await batch('archive'); await confirm(); await finished();
  assert.equal((await store.read()).tasks.filter(t=>t.archived).length,2);
  await act('archive-filter'); await act('batch-start'); await click('#select-all');
  await batch('restore'); await confirm(); await finished();
  assert.equal((await store.read()).tasks.filter(t=>t.archived).length,0);
  await act('archive-filter'); await button('按状态');
  await act('batch-start'); await click(cards); await click('.task-card[data-id="3"]');
  await batch('delete');
  assert.match(await loc('#question').innerText(),/自动备份.*board\/tasks/);
  await click('#no');
  assert.equal((await store.read()).tasks.length,3);
  assert.equal(await count(),'已选 2 项');
  await batch('delete'); await confirm(); await finished();
  assert.deepEqual((await store.read()).tasks.map(t=>t.id),[2]);
  assert.doesNotMatch(git('show','board/tasks:tasks.jsonl'),/多分支任务/);
  await act('task'); await act('delete-task'); await click('#no');
  assert.ok(await loc('#panel').isVisible());
  await act('delete-task'); await confirm(); await closed();
  assert.equal(git('show','board/tasks:tasks.jsonl'),'');
  assert.equal((await store.read()).events.filter(e=>e.taskId).length,0);
  await button('项目管理'); await act('delete-project'); await click('#no');
  assert.equal((await store.read()).projects.length,2);
  await act('delete-project'); await confirm();
  await page.waitForFunction(()=>!Board.project(1)); await synced();
  await page.reload(); await button('项目管理');
  assert.doesNotMatch(await loc('.project-table').innerText(),/工程项目/);
  assert.deepEqual((await store.read()).projects.map(p=>p.name),['桌面项目']);
  assert.deepEqual(errors,[]);
});

test('项目管理按当前和归档列表多选，确认前核对任务总数，恢复保留各任务原状态', {timeout:60000}, async t=>{
  const { page, errors, loc, click, act, button, confirm, synced, store, path, git } = await setup(t);
  for (const [i,name] of ['工程一','桌面项目','保留项目','旧项目'].entries()) {
    await store.update({type:'project.add',data:{name,path:i===0 ? path : ''}});
    await store.update({type:'task.add',projectId:i+1,data:{title:name+'的任务'}});
  }
  await store.update({type:'task.archive',id:1,version:1});
  await store.update({type:'project.archive',id:4,version:1});
  await linkProject(store,1,{init:true});
  const original = git('rev-parse','board/tasks');
  await page.reload(); await button('项目管理'); await synced();
  const box = id => loc('[data-select-project="'+id+'"]');
  const batch = op => click('[data-do=batch][data-op=' + op + ']');
  const names = () => page.locator('.project-table tbody td:first-child').allInnerTexts();
  const finish = async () => { await loc('[data-do=batch-start]').waitFor(); await synced(); };
  await button('批量管理');
  assert.equal(await page.locator('[data-select-project]').count(),3);
  assert.equal(await page.locator('[data-do=edit-project],[data-do=delete-project]').count(),0);
  assert.ok(await loc('[data-op=delete]').isDisabled());
  await box(1).check();
  await click('.project-table tbody tr:nth-child(2) .repo-path');
  assert.ok(await box(2).isChecked());
  assert.ok(await loc('#select-all').evaluate(el=>el.indeterminate));
  assert.equal(await loc('#selection-count').innerText(),'已选 2 个项目');
  await batch('archive'); await click('#no');
  assert.ok(await box(1).isChecked());
  await batch('archive'); await confirm(); await finish();
  assert.deepEqual(await names(),['保留项目']);
  await act('batch-start'); await click('#select-all'); await button('已归档项目');
  assert.equal(await page.locator('#select-all').count(),0);
  assert.deepEqual(await names(),['工程一','桌面项目','旧项目']);
  await act('batch-start'); await click('#select-all'); await box(4).uncheck();
  assert.equal(await page.locator('[data-op=archive]').count(),0);
  await batch('restore'); await confirm(); await finish();
  assert.deepEqual(await names(),['旧项目']);
  assert.equal(git('rev-parse','board/tasks'),original);
  assert.ok((await store.read()).tasks.find(t=>t.id===1).archived);
  await button('返回项目列表');
  await act('batch-start'); await click('#select-all'); await box(3).uncheck();
  await page.setViewportSize({width:390,height:800});
  assert.ok(await loc('.project-table').evaluate(el=>el.scrollWidth <= el.parentElement.clientWidth+1));
  await batch('delete');
  const text = await loc('#question').innerText();
  assert.match(text,/2 个项目/);
  assert.match(text,/2 项任务（含 1 项已归档任务）/);
  assert.match(text,/工程一、桌面项目/);
  assert.doesNotMatch(text,/保留项目|旧项目/);
  await click('#no');
  assert.equal((await store.read()).projects.length,4);
  await batch('delete');
  await store.update({type:'task.note',id:2,note:'确认期间的变更'});
  await confirm();
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('核对项目任务'));
  assert.equal((await store.read()).projects.length,4);
  assert.equal(git('rev-parse','board/tasks'),original);
  await batch('delete'); await confirm(); await finish();
  assert.deepEqual(await names(),['保留项目']);
  assert.equal(git('show','board/tasks:tasks.jsonl'),'');
  assert.deepEqual((await store.read()).tasks.map(t=>t.projectId),[3,4]);
  await button('已归档项目'); await act('batch-start'); await click('#select-all');
  await batch('delete'); await confirm(); await finish();
  assert.deepEqual(await names(),['保留项目']);
  assert.equal(await page.locator('[data-do=project-archive-filter]').count(),0);
  assert.ok((await store.read()).events.every(e=>e.projectId===3));
  await button('任务看板');
  assert.equal(await page.locator('.task-card').count(),1);
  assert.deepEqual(errors,[]);
});

test('跨仓库批量删除遇到冲突时显示进度，只重试未完成的任务', {timeout:60000}, async t=>{
  const { page, errors, loc, click, act, confirm, synced, store, path, parent, git } = await setup(t);
  const second = join(parent,'second');
  const work = join(parent,'agent-work');
  git('clone','-q',path,second);
  for (const [i,root] of [path,second].entries()) {
    await store.update({type:'project.add',data:{name:'测试项目'+i,path:root}});
    await store.update({type:'task.add',projectId:i+1,data:{title:'测试任务'+i,priority:'P'+i}});
    await linkProject(store,i+1,{init:true});
  }
  git('-C',second,'worktree','add','--quiet',work,'board/tasks');
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await act('batch-start'); await click('#select-all');
  await click('[data-op=delete]'); await confirm();
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('已处理 1/2'));
  assert.equal(await loc('#selection-count').innerText(),'已选 1 项');
  assert.deepEqual((await store.read()).tasks.map(t=>t.id),[2]);
  const head = git('rev-parse','board/tasks');
  assert.equal(git('show','board/tasks:tasks.jsonl'),'');
  assert.match(git('-C',second,'show','board/tasks:tasks.jsonl'),/测试任务1/);
  git('-C',second,'worktree','remove',work);
  await click('[data-op=delete]'); await confirm();
  await page.waitForFunction(()=>!Board.state.tasks.length);
  assert.equal(git('rev-parse','board/tasks'),head);
  assert.equal(git('-C',second,'show','board/tasks:tasks.jsonl'),'');
  assert.equal((await store.read()).events.filter(e=>e.taskId).length,0);
  for (const id of [1,2]) await store.update({type:'task.add',projectId:id,data:{title:'项目任务'+id}});
  git('-C',second,'worktree','add','--quiet',work,'board/tasks');
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await click('[data-view=projects]'); await act('batch-start'); await click('#select-all');
  await click('[data-op=delete]'); await confirm();
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('已处理 1/2 个项目'));
  assert.equal(await loc('#selection-count').innerText(),'已选 1 个项目');
  assert.ok(await loc('[data-select-project="2"]').isChecked());
  assert.deepEqual((await store.read()).projects.map(p=>p.id),[2]);
  assert.equal(git('show','board/tasks:tasks.jsonl'),'');
  assert.match(git('-C',second,'show','board/tasks:tasks.jsonl'),/项目任务2/);
  git('-C',second,'worktree','remove',work);
  await click('[data-op=delete]'); await confirm();
  await page.waitForFunction(()=>!Board.state.projects.length);
  assert.equal(git('-C',second,'show','board/tasks:tasks.jsonl'),'');
  assert.deepEqual((await store.read()).events,[]);
  assert.deepEqual(errors,[]);
});

test('真实浏览器完成任务、分支、多窗口、备份和迁移操作', {timeout:100000}, async t=>{
  const {page,ctx,errors,loc,click,fill,select,act,button,submit,confirm,closed,tab,synced,current,store,parent,path,git,url} = await setup(t);
  const card = '.task-card[data-id="1"]';
  const preview = loc('#task-preview');
  const cardPositions = () => page.locator('.task-card').evaluateAll(cards => cards.map(el => {
    const {x,y,width,height} = el.getBoundingClientRect();
    return [x,y,width,height];
  }));
  const hoverCard = async () => {
    const before = await cardPositions();
    await loc(card).hover();
    await preview.waitFor();
    assert.deepEqual(await cardPositions(),before);
    assert.ok(await preview.evaluate(el => {
      const box = el.getBoundingClientRect();
      const source = document.querySelector('[aria-describedby="task-preview"]').getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        box.left < source.right && box.right > source.left && box.top < source.bottom && box.bottom > source.top;
    }));
  };
  const launch = async()=>{await click(card); await loc('#panel[open]').waitFor();};
  const text = sel => loc(sel).innerText();
  const expected = async (label, check) => { await check(); console.log('  ✓ ' + label); };
  await expected('从空看板绑定本地仓库',async()=>{
    await act('new-project');
    await fill('name','测试 NoC');
    await fill('path',path);
    await fill('base','main');
    await submit(); await closed(); await synced();
    assert.equal((await store.read()).projects[0].name, '测试 NoC');
    await page.waitForFunction(()=>Board.repo(1)?.branches.length === 2);
    assert.equal(await page.locator('.mast h1, #counts, .lane .count, .empty-lane').count(),0);
    assert.equal(await page.locator('.kanban .lane').count(),4);
  });
  const title = '核对 RTL <demo> 与 DV 锁定';
  await expected('新建多分支任务并编辑两个验收项',async()=>{
    await act('add-task');
    await fill('title',title);
    await select('role','ai'); await fill('owner','Codex');
    await select('priority','P1');
    await fill('branch','feat/rtl'); await act('add-ref'); await act('main-ref');
    await fill('description','确认旧版本与新版本的对照。');
    await act('new-check');
    await page.getByLabel('验收项内容').first().fill('读回提交');
    await act('add-check');
    await page.getByLabel('验收项内容').last().fill('复核锁定');
    await submit(); await closed();
    assert.equal((await current()).title,title);
    assert.deepEqual((await current()).branches,['feat/rtl','main']);
    assert.equal((await current()).checks.length,2);
    assert.equal(await page.locator('demo').count(),0);
    assert.ok((await text(card)).includes('<demo>'));
    await launch(); await tab('git'); await loc('.compare-summary').waitFor();
    assert.match(await text('.commit-list'),/RTL update/);
    await act('toggle-sha'); await tab('delivery');
    assert.ok(git('rev-parse','feat/rtl').startsWith(await loc('#field-commits').inputValue()));
    await submit(); await closed();
    assert.equal((await current()).commits[0].length,12);
    await launch(); await tab('git'); await loc('.compare-summary').waitFor();
    await act('toggle-sha'); await submit(); await closed();
    assert.equal((await current()).commits.length,0);
  });
  await expected('卡片常显五项，悬停或聚焦浮出任务详情，其他卡片保持原位',async()=>{
    await page.mouse.move(0,0);
    const fields = await loc(card).locator('.card-head > span, .card-title, .branch-name').allTextContents();
    assert.deepEqual(fields,['#001','测试 NoC','P1',title,'feat/rtl+1']);
    await hoverCard();
    const content = await preview.innerText();
    for (const value of [title,'feat/rtl\nmain','待处理','AI · Codex','确认旧版本与新版本的对照。','验收 0/2','读回提交','复核锁定']) {
      assert.ok(content.includes(value),value);
    }
    assert.equal(await preview.locator('demo').count(),0);
    assert.doesNotMatch(await text(card),/Codex|验收|确认旧版本/);
    await page.mouse.move(0,0);
    await preview.waitFor({state:'hidden'});
    await loc('.lane-add[data-status=todo]').focus();
    await page.keyboard.press('Tab');
    await preview.waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await preview.isVisible(),false);
    await page.keyboard.press('Enter');
    await loc('#panel[open]').waitFor();
    assert.equal(await loc('#field-owner').inputValue(),'Codex');
    assert.equal(await loc('#field-description').inputValue(),'确认旧版本与新版本的对照。');
    await page.keyboard.press('Escape'); await closed();
  });
  await expected('切换板块和任务标签时标题与导航不横移',async()=>{
    const viewport = page.viewportSize();
    const positions = selector => page.locator(selector).evaluateAll(items => items.map(el => {
      const { x, width } = el.getBoundingClientRect();
      return [x, width];
    }));
    await page.setViewportSize({width:1920,height:520});
    const header = '.bar nav button, .pagehead';
    const before = await positions(header);
    for (const view of ['git','log','projects','board']) {
      await click('nav [data-view="' + view + '"]');
      assert.deepEqual(await positions(header),before,view);
    }
    await page.setViewportSize({width:390,height:800});
    await launch();
    const tabs = '#dialog-title, #field-title, .subtabs button';
    const details = await positions(tabs);
    for (const name of ['delivery','git','history','details']) {
      await tab(name);
      assert.deepEqual(await positions(tabs),details,name);
    }
    await page.keyboard.press('Escape'); await closed();
    await page.setViewportSize(viewport);
  });
  await expected('搜索、筛选、拖动变更状态、跨分支移动',async()=>{
    await loc('#task-q').fill('无此内容');
    assert.equal(await page.locator(card).count(),0);
    await act('clear'); await loc('#branch-filter').selectOption('1:feat/rtl');
    await loc('#role-filter').selectOption('ai');
    assert.equal(await page.locator(card).count(),1);
    await act('clear');
    await loc(card).dragTo(loc('[data-drop=doing]'));
    await loc('[data-drop=doing] .task-card').waitFor();
    assert.equal((await current()).status,'doing');
    await button('按分支');
    assert.equal(await page.locator(card).count(),2);
    assert.equal(await text(card + ' .card-title'),title);
    await hoverCard();
    await loc('#show-empty').check();
    await loc('[data-branch="feat/rtl"] .task-card').dragTo(loc('td[data-branch="main"][data-drop=doing]'));
    await page.waitForFunction(()=>Board.task(1).branches.length===1);
    assert.deepEqual((await current()).branches,['main']);
    await button('列表');
    await loc('[data-change-status="1"]').selectOption('todo');
    await page.waitForFunction(()=>Board.task(1).status==='todo');
    await button('按状态');
  });
  await expected('复制交接、接收远端 JSON、预览并回填',async()=>{
    await launch(); await act('assign');
    await confirm();
    await loc('#brief-text').waitFor();
    await loc('#brief-mode').selectOption('remote');
    const brief = await loc('#brief-text').inputValue();
    const json = JSON.parse(brief.slice(brief.lastIndexOf('\n{')));
    assert.equal(json.version,(await current()).version);
    assert.equal(json.task,1);
    await confirm(); await loc('#question').waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.querySelector('[data-copied]')?.textContent);
    assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/交付格式/);
    await tab('delivery'); await act('reply');
    const reply = { ...json, result:'测试已通过', commits:[git('rev-parse','--short','feat/rtl')], artifacts:'results/summary.json', passed:[1] };
    await loc('#question textarea').fill(JSON.stringify(reply));
    await confirm(); await loc('#question .props').waitFor(); await confirm(); await closed();
    assert.equal((await current()).status,'review');
    assert.equal((await current()).checks[0].done,true);
  });
  await expected('人工退回、补交、验收、留言和归档恢复',async()=>{
    await launch(); await act('return');
    await loc('#question textarea').fill('补充第二项'); await confirm(); await closed();
    assert.equal((await current()).status,'doing');
    await launch(); await tab('delivery');
    await page.getByLabel('验收通过',{exact:true}).last().check();
    await fill('result','两项均已复核');
    await act('submit-review'); await closed();
    assert.equal((await current()).status,'review');
    await launch(); await act('approve'); await confirm(); await closed();
    assert.equal((await current()).status,'done');
    await launch(); await tab('history'); await fill('note','交接完成');
    await act('post-note'); await loc('.history .note').first().waitFor();
    await page.waitForFunction(()=>Board.state.events.at(-1)?.note==='交接完成');
    await act('archive-task'); await confirm(); await closed();
    assert.equal((await current()).archived,true);
    await act('archive-filter'); await launch(); await act('archive-task'); await confirm(); await closed();
    assert.equal((await current()).archived,false);
    await act('clear');
    await launch(); await act('reopen'); await closed();
  });
  await expected('提交比较、关联、创建分支且不切换本地工作树',async()=>{
    await button('Git 分支');
    await click('[data-do=compare][data-branch="feat/rtl"]');
    await loc('.compare-summary').waitFor();
    assert.match(await text('.commit-list'),/RTL update/);
    await act('bind-commit'); await confirm(); await closed();
    assert.ok((await current()).branches.includes('feat/rtl'));
    await act('new-branch'); await fill('name','exp/独立验证'); await select('task','1');
    await submit(); await confirm(); await closed(); await synced();
    assert.equal(git('branch','--show-current'),'main');
    assert.equal(git('rev-parse','exp/独立验证'),git('rev-parse','main'));
    assert.equal((await current()).branches[0],'exp/独立验证');
    await act('trees'); assert.match(await text('#panel'),/主工作树/); await act('close');
    await click('[data-do=branch-tasks][data-branch="exp/独立验证"]');
    assert.equal(await page.locator(card).count(),1);
    await act('clear');
  });
  await expected('其他窗口修改不会覆盖草稿，合并无冲突字段并解决同字段分歧',async()=>{
    await launch(); await fill('title','窗口甲的草稿'); await fill('description','窗口甲保留的补充内容');
    const other = await ctx.newPage();
    await other.goto(url);
    await other.locator(card).click();
    await other.locator('#field-title').fill('窗口乙的标题');
    await other.locator('#field-priority').selectOption('P0');
    await other.locator('#panel button[type=submit]').click();
    await other.locator('#panel').waitFor({state:'hidden'});
    await other.close();
    await submit();
    await loc('[data-error]:visible').waitFor();
    assert.match(await text('[data-error]'),/其他窗口/);
    assert.equal(await loc('#field-title').inputValue(),'窗口甲的草稿');
    await act('merge-draft');
    await loc('#question select[name=title]').selectOption('current');
    await confirm();
    await page.waitForFunction(()=>document.querySelector('#field-title').value==='窗口乙的标题');
    assert.equal(await loc('#field-priority').inputValue(),'P0');
    assert.equal(await loc('#field-description').inputValue(),'窗口甲保留的补充内容');
    assert.notEqual((await current()).description,'窗口甲保留的补充内容');
    await submit(); await closed();
    assert.equal((await current()).description,'窗口甲保留的补充内容');
    assert.equal((await current()).title,'窗口乙的标题');
  });
  await expected('导出、备份预览、恢复与历史记录',async()=>{
    await act('backup');
    const download = page.waitForEvent('download');
    await act('export-json');
    const file = join(parent,'backup.json');
    await (await download).saveAs(file);
    const saved = JSON.parse(await readFile(file,'utf8'));
    assert.deepEqual(saved.tasks,(await store.read()).tasks);
    const zip = page.waitForEvent('download');
    await act('pack');
    const archive = join(parent,'portable.zip');
    await (await zip).saveAs(archive);
    assert.equal((await readFile(archive)).readUInt32LE(0),0x04034b50);
    await act('close');
    await act('add-task'); await fill('title','临时任务'); await submit(); await closed();
    assert.equal((await store.read()).tasks.length,2);
    await act('backup');
    await loc('#import-file').setInputFiles(file);
    await loc('#restore:enabled').waitFor();
    assert.match(await text('#preview'),/1 项任务/);
    await submit(); await confirm(); await closed();
    assert.equal((await store.read()).tasks.length,1);
    await button('协作记录');
    assert.match(await text('#results'),/恢复看板备份/);
    await loc('#log-q').fill('补充第二项');
    assert.match(await text('#results'),/退回修改/);
  });
  await expected('项目管理默认隐藏归档项目，单独查看并恢复原项目及任务',async()=>{
    const names = () => page.locator('.project-table tbody tr td:first-child').allInnerTexts();
    const archiveLink = '[data-do=project-archive-filter]';
    await button('项目管理');
    assert.equal(await page.locator(archiveLink).count(),0);
    await act('archive-project'); await confirm();
    await page.waitForFunction(()=>Board.activeProjects().length===0);
    assert.deepEqual(await names(),[]);
    assert.match(await text('.empty'),/项目已全部归档/);
    await button('已归档项目');
    assert.deepEqual(await names(),['测试 NoC']);
    await button('返回项目列表');
    await act('new-project'); await fill('name','当前工程'); await submit(); await closed(); await synced();
    assert.deepEqual(await names(),['当前工程']);
    await button('已归档项目');
    assert.deepEqual(await names(),['测试 NoC']);
    assert.equal(await page.locator('[data-do=goto-project], [data-do=link-project]').count(),0);
    await button('任务看板');
    assert.equal(await page.locator(card).count(),0);
    await button('项目管理');
    assert.deepEqual(await names(),['当前工程']);
    await button('已归档项目');
    await act('archive-project'); await confirm();
    await page.waitForFunction(()=>Board.activeProjects().length===2);
    assert.deepEqual(await names(),['测试 NoC','当前工程']);
    assert.equal(await page.locator(archiveLink).count(),0);
    await button('任务看板');
    assert.equal(await page.locator(card).count(),1);
  });
  await expected('小屏、键盘与静态 HTML 离线模式',async()=>{
    for (const width of [1440,1024,768,390,320]) {
      await page.setViewportSize({width,height:800});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),'width ' + width);
    }
    await page.keyboard.press('n'); await loc('#field-title').waitFor();
    assert.ok(await loc('#panel').evaluate(el=>el.scrollWidth <= el.clientWidth+1));
    await page.keyboard.press('Escape');
    await closed();
    await page.route('http://127.0.0.1:4178/api/ping',r=>r.fulfill({ contentType:'application/json',headers:{'Access-Control-Allow-Origin':'null'},body:'{}' }));
    await page.goto(pathToFileURL(join(ROOT,'index.html')).href);
    await act('new-project'); await fill('name','离线'); await submit(); await closed();
    await act('add-task'); await fill('title','离线任务'); await submit(); await closed();
    await page.reload(); await loc('.task-card').waitFor();
    assert.match(await text('.task-card'),/离线任务/);
    await click('.task-card'); await act('close'); await closed();
    await page.evaluate(()=>localStorage.setItem(Board.storage+':backup',JSON.stringify(Board.state)));
    await act('batch-start'); await click('#select-all');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1));
    await click('[data-op=delete]'); await confirm();
    await page.waitForFunction(()=>!Board.state.tasks.length);
    await page.reload(); await act('batch-start');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem(Board.storage+':backup')).tasks.length),0);
    await button('项目管理'); await act('delete-project'); await confirm();
    await page.waitForFunction(()=>!Board.state.projects.length);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem(Board.storage+':backup')).events.length),0);
    await page.evaluate(()=>{
      let state = Board.state;
      for (const name of ['离线甲','离线乙','工程只读']) {
        state = Board.C.apply(state,{type:'project.add',data:{name,path:'/mock/'+name}});
      }
      state.projects.at(-1).taskHead = 'a'.repeat(40);
      localStorage.setItem(Board.storage,JSON.stringify(state));
      localStorage.setItem(Board.storage+':backup',JSON.stringify(state));
    });
    await page.reload(); await button('项目管理'); await act('batch-start'); await click('#select-all');
    assert.ok(await loc('[data-op=delete]').isDisabled());
    await page.getByRole('checkbox',{name:'工程只读'}).uncheck();
    await click('[data-op=delete]'); await confirm();
    await page.waitForFunction(()=>Board.state.projects.length===1);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem(Board.storage+':backup')).projects.map(p=>p.name)),['工程只读']);
  });
  assert.deepEqual(errors,[]);
});
