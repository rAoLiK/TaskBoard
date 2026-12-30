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
import { scratch, testAgent, extendHistory } from './fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const launch = process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } :
  { channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome') };
const options = { ...launch, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-background-networking'] };

async function chooseAppearance(page,mode) {
  const control = page.locator('button#appearance');
  const saved = await control.getAttribute('data-mode');
  if (saved === mode) return;
  if (mode === 'system') await control.click({modifiers:['Shift']});
  else {
    // Pinning the current system colour takes a round trip through its opposite.
    if (saved === 'system' && await page.locator('html').getAttribute('data-appearance') === mode) await control.click();
    await control.click();
  }
  assert.equal(await control.getAttribute('data-mode'),mode);
}

async function sampleCatalog(connection,{agent}) {
  if (agent === 'Pi') return [{id:'deepseek/deepseek-flash',efforts:['off','low','high','max']},
    {id:'deepseek/deepseek-v4-pro',efforts:['off','high','max']}];
  if (agent === 'Claude') return [{id:'opus',efforts:['high','max']}];
  if (agent === 'Antigravity') return ['gemini-4-carbon-low','gemini-4-carbon-high','gemini-4-neon-xhigh']
    .map(id => ({id,efforts:[]}));
  return [{id:'gpt-6.3-astra',efforts:['high','persistent'],isDefault:true},
    {id:'gpt-6.2-sol',efforts:['medium','high']},{id:'custom/model',efforts:['medium']}];
}

async function setup(t, agentOptions, catalogOptions = {discover:sampleCatalog}) {
  const { parent, path, git } = await scratch(t);
  await writeFile(join(path,'file.txt'),'base\n');
  git('add','.');
  git('commit','-qm','Initial revision');
  git('switch','-q','-c','feat/rtl');
  await writeFile(join(path,'file.txt'),'base\nRTL\n');
  git('commit','-qam','RTL update');
  git('switch','-q','main');
  const store = new Store(join(parent,'data'));
  const server = createApp(store, {agentOptions,catalogOptions:{
    detect:async()=>['Codex','Claude','Antigravity'], ...catalogOptions
  }});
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

test('会话按项目跨阶段折叠，悬停不弹窗，原列展开、按匹配项选择和批量分组在窄屏可用', {timeout:45000}, async t=>{
  const {page,loc,click,act,fill,confirm,synced,errors,store,path} = await setup(t);
  await store.update({type:'project.add',data:{name:'开发工作台',path,base:'main'}});
  await store.update({type:'project.add',data:{name:'共享组件'}});
  const add = (projectId,title,data={})=>store.update({type:'task.add',projectId,
    data:{title,session:'迭代计划',branches:['main'],...data}});
  await add(1,'选择文件');
  await add(1,'导出报告',{status:'done'});
  await add(1,'跨日归档',{session:'独立任务'});
  await add(2,'检索记录');
  await add(2,'单独下载');
  await page.reload(); await loc('.session-summary').waitFor(); await synced();
  const group = '.session-group:has-text("开发工作台")';
  const summary = loc(group+' .session-summary');
  assert.equal(await page.locator('.session-group').count(),2);
  assert.equal(await page.locator('.lane.todo .session-group').count(),2);
  assert.equal(await page.locator(group+' .session-count').count(),2);
  assert.deepEqual(await page.locator(group+' .session-count').allTextContents(),['1','1']);
  assert.deepEqual(await page.locator('.task-card .card-title').allTextContents(),['跨日归档']);
  assert.match(await summary.innerText(),/已交付 1\/2/);
  await summary.hover(); await page.waitForTimeout(250);
  assert.ok(await loc('#task-preview').isHidden());
  assert.equal(await summary.locator('[title]').count(),0);
  const count = summary.locator('.session-count').first();
  await count.hover(); await loc('#mark-tip').waitFor();
  assert.equal(await loc('#mark-tip').innerText(),await count.getAttribute('aria-label'));
  assert.equal(await summary.getAttribute('aria-expanded'),'false');
  await page.mouse.move(0,0);
  assert.ok(await loc('#mark-tip').isHidden());
  await summary.focus(); await page.keyboard.press('Enter');
  assert.equal(await page.locator(group+' .task-card').count(),2);
  assert.doesNotMatch(await loc(group).innerText(),/检索记录/);
  await summary.hover(); await page.waitForTimeout(250);
  assert.ok(await loc('#task-preview').isHidden());
  const member = loc(group+' .task-card');
  await member.locator('.card-head > .id').hover();
  await loc('#task-preview').waitFor();
  assert.match(await loc('#task-preview').innerText(),/迭代计划/);
  await loc('#task-preview .preview-meta').hover();
  assert.ok(await loc('#task-preview').isVisible());
  await page.mouse.move(0,0);
  await loc('#task-preview').waitFor({state:'hidden'});
  await summary.click();
  const search = loc('#task-q');
  await click('.lane.todo .lane-toggle');
  assert.match(await summary.innerText(),/已交付 1\/2/);
  await act('filter-toggle');
  await search.fill('导出报告');
  assert.ok(await loc('.lane.todo '+group).isVisible());
  await summary.click();
  assert.deepEqual(await page.locator(group+' .member-phase').allTextContents(),['已完成']);
  await summary.click();
  await click('.lane.todo .lane-toggle');
  await search.fill('迭代计划');
  assert.equal(await page.locator('.session-group').count(),2);
  assert.equal(await page.locator('.task-card').count(),0);
  await search.fill('选择文件');
  assert.equal(await page.locator('.session-group').count(),1);
  assert.ok(await loc('[data-do=session-run]').isHidden());
  assert.match(await summary.innerText(),/匹配 1 项/);
  await act('session-show');
  assert.equal(await search.inputValue(),'');
  assert.equal(await page.locator(group+' .task-card').count(),2);
  await act('batch-start');
  const box = loc(group+' [data-select-session]');
  await search.fill('选择文件');
  await box.check();
  assert.equal(await loc('#selection-count').innerText(),'已选 1 项');
  await search.fill('');
  assert.ok(await box.evaluate(el=>el.indeterminate));
  await box.check();
  assert.equal(await loc('#selection-count').innerText(),'已选 2 项');
  await click('[data-do=batch][data-op=edit]'); await fill('batch-session','移动端界面适配');
  await confirm(); await loc('[data-do=batch-start]').waitFor();
  assert.match(await summary.innerText(),/移动端界面适配/);
  await chooseAppearance(page,'dark');
  for (const width of [320,375,590,780,800,1024]) {
    await page.setViewportSize({width,height:780});
    assert.ok(await page.locator('.session-head').evaluateAll(rows=>rows.every(row=>row.scrollWidth<=row.clientWidth)));
  }
  await page.setViewportSize({width:375,height:780});
  await act('batch-start'); await box.check(); await click('[data-do=batch][data-op=edit]');
  await loc('[name=clear-session]').check(); await confirm(); await loc('[data-do=batch-start]').waitFor();
  assert.equal(await page.locator('.session-group').count(),1);
  assert.equal(await page.locator('.task-card').count(),3);
  assert.deepEqual((await store.read()).tasks.map(t=>t.session),['','','独立任务','迭代计划','迭代计划']);
  assert.deepEqual(errors,[]);
});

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
  assert.equal(await loc('.history-count').innerText(),'共 4 条');
  assert.equal(await loc('.history-end').isVisible(),false);
  const styles = (selector, props) => loc(selector).evaluate((el, props) =>
    props.map(k => getComputedStyle(el)[k]), props);
  const sameStyle = async (before, after, ...properties) => {
    assert.deepEqual(await styles(after, properties), await styles(before, properties), after);
  };
  await sameStyle('.git-table th','.history-columns','fontSize','fontWeight','backgroundColor','borderBottomColor');
  await sameStyle('#git-q','#history-q','fontSize','borderRadius','borderColor','backgroundColor');
  const branchName = name => `.git-table .ref-cell [data-branch="${name}"] bdi, .git-table .ref-cell [data-branch="${name}"]:not(:has(bdi))`;
  assert.notDeepEqual(await styles(branchName('main'),['color']),await styles(branchName('feat/rtl'),['color']));
  await sameStyle(branchName('main'),'.history-row .history-ref.head','color','fontFamily');
  await sameStyle(branchName('feat/rtl'),'.history-row .history-ref.local:has-text("feat/rtl")','color','fontFamily');
  await sameStyle('.git-table [data-do=compare]','.history-detail-head [data-do=copy-value]','color');
  assert.equal(await page.locator('.history-graph > g[transform]').count(),4);
  assert.equal(await page.locator('.history-graph path').count(),6);
  assert.match(await detail.textContent(),/合并 RTL <img src=x>[\s\S]*HEAD[\s\S]*origin\/main[\s\S]*v1.0[\s\S]*<probe>/);
  assert.equal(await page.locator('.history-content img,.history-content probe').count(),0);
  await act('copy-value');
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),merge);
  await history('files');
  assert.match(await loc('.history-file').textContent(),/file\.txt[\s\S]*\+1/);
  assert.equal(await page.locator('.history-stats .added').count(),0);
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

test('项目设置逐级继承和恢复，工作树配置用于交接、分支比较与执行确认', { timeout: 55000 }, async t=>{
  const { page,errors,loc,click,fill,select,act,button,submit,closed,synced,store,parent,path,git,tab } = await setup(t,testAgent());
  git('branch','release');
  git('worktree','add','-q',join(parent,'第二个工作树'),'feat/rtl');
  await store.update({type:'project.add',data:{name:'开发工程',path,base:'main'}});
  await store.update({type:'task.add',projectId:1,data:{title:'独立配置测试',role:'ai',owner:'Codex',branches:['feat/rtl','main']}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const tree = await page.evaluate(()=>Board.branch(1,'feat/rtl').worktree);
  const scope = name => click('[data-scope="'+name+'"]');
  const preview = () => loc('#scope-preview').textContent();
  await button('项目管理'); await act('edit-project');
  await fill('guide','公共约定'); await fill('verify','npm test');
  const top = (await loc('#panel .subtabs').boundingBox()).y;
  await scope('branch');
  await select('scope-target','feat/rtl');
  assert.match(await preview(),/公共约定.*npm test/s);
  await select('scope-base','feat/rtl'); await fill('scope-guide','分支环境'); await fill('scope-verify','make branch');
  await select('scope-target','main');
  assert.equal(await loc('#field-scope-guide').inputValue(),'');
  await select('scope-target','feat/rtl');
  assert.equal(await loc('#field-scope-guide').inputValue(),'分支环境');
  await scope('worktree'); await select('scope-target',tree);
  assert.equal(await loc('#field-scope-base').inputValue(),'');
  assert.match(await preview(),/公共约定\n\n分支环境.*make branch/s);
  await fill('scope-guide','独立环境'); await select('scope-mode','replace');
  assert.doesNotMatch(await preview(),/公共约定|分支环境/);
  await select('scope-mode','append'); await fill('scope-verify','make rtl'); await select('scope-base','release');
  assert.equal((await loc('#panel .subtabs').boundingBox()).y,top);
  await page.setViewportSize({width:375,height:660});
  await click('#scope-preview summary');
  assert.ok(await loc('#panel .dialog-body').evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.match(await preview(),/公共约定\n\n分支环境\n\n独立环境.*make rtl/s);
  await submit(); await closed(); await synced();
  assert.equal((await store.read()).projects[0].overrides.length,2);
  await page.setViewportSize({width:1366,height:800});
  await button('任务看板'); await act('task');
  await tab('git'); await loc('.compare-summary').waitFor();
  assert.equal(await loc('#field-base').inputValue(),'release');
  await select('target','main'); assert.equal(await loc('#field-base').inputValue(),'main');
  await loc('h3.compare-summary').waitFor();
  assert.deepEqual(await page.locator('#comparison h3').allInnerTexts(),['最近提交']);
  await select('target','feat/rtl'); assert.equal(await loc('#field-base').inputValue(),'release');
  await tab('details'); await act('handoff');
  assert.match(await loc('#brief-text').inputValue(),/比较基线　release[\s\S]+公共约定\n\n分支环境\n\n独立环境[\s\S]+make rtl/);
  await click('#no'); await act('start-run'); await loc('.run-plan').waitFor();
  assert.match(await loc('#question .settings-preview summary').innerText(),/工作树 · 基线 release/);
  await click('#question .settings-preview summary');
  const expanded = await loc('#question .settings-preview').innerText();
  assert.match(expanded,/工作树[\s\S]*比较基线\s*release[\s\S]*独立环境[\s\S]*make rtl/);
  assert.equal(expanded.match(/release/g).length,1);
  await click('#no'); await act('close'); await closed();
  await button('项目管理'); await act('edit-project'); await scope('worktree');
  assert.equal(await loc('#field-scope-target').inputValue(),tree);
  await click('#scope-reset');
  assert.doesNotMatch(await preview(),/独立环境|make rtl/);
  assert.match(await preview(),/分支环境.*make branch/s);
  await submit(); await closed(); await synced();
  assert.deepEqual((await store.read()).projects[0].overrides.map(r=>r.scope),['branch']);
  await act('edit-project'); await scope('branch'); await click('#scope-reset'); await submit(); await closed();
  assert.deepEqual((await store.read()).projects[0].overrides,[]);
  assert.deepEqual(errors,[]);
});

test('指派 AI 后确认执行，刷新进度并由人工验收', { timeout: 45000 }, async t=>{
  const { page, errors, loc, click, select, act, confirm, closed, current, store, path } = await setup(t,testAgent('review',3500));
  await store.update({type:'project.add',data:{name:'开发工程',path}});
  await store.update({type:'task.add',projectId:1,data:{title:'测试执行',branches:['main']}});
  await writeFile(join(path,'dirty.txt'),'保留');
  await page.reload(); await loc('.task-card').waitFor();
  await act('task'); await act('assign');
  assert.equal(await loc('#field-assign-model').inputValue(),'');
  assert.equal(await loc('#field-assign-effort').inputValue(),'');
  await click('#field-assign-model');
  await click('.suggestions:popover-open [data-value="gpt-6.2-sol"]');
  await select('assign-effort','high');
  await confirm();
  await act('start-run'); await loc('.run-plan').waitFor();
  assert.match(await loc('.run-plan').innerText(),/Codex.*本机/);
  assert.match(await loc('.run-plan').innerText(),/gpt-6\.2-sol[\s\S]+high/);
  assert.ok((await loc('.run-plan').innerText()).includes(path));
  await confirm();
  assert.equal((await current()).status,'todo');
  await loc('#question [name=allowDirty]').check(); await confirm();
  await loc('[data-do=stop-run]').waitFor();
  assert.equal((await current()).status,'doing');
  assert.equal(await loc('#field-title').isDisabled(),true);
  await act('close'); await closed();
  await page.reload(); await loc('.task-card .card-head > .id').hover();
  await loc('#task-preview [data-run]').waitFor();
  await loc('#task-preview .card-title').click();
  await loc('#panel [data-run]').waitFor();
  await loc('[data-do=approve]').waitFor({timeout:15000});
  assert.equal((await current()).status,'review');
  assert.equal(await loc('#field-model').inputValue(),'gpt-6.2-sol');
  assert.equal(await loc('#field-effort').inputValue(),'high');
  assert.match(await loc('#field-result').inputValue(),/npm test/);
  await act('approve'); await confirm(); await closed();
  assert.equal((await current()).status,'done');
  assert.equal(await readFile(join(path,'dirty.txt'),'utf8'),'保留');
  assert.deepEqual(errors,[]);
});

test('提示位于最上层弹窗，复制仅提示一次，重绘和关闭后不丢失也不遮挡按钮', {timeout:45000}, async t=>{
  const {page,loc,act,tab,click,button,closed,store,path,synced,errors} = await setup(t);
  await store.update({type:'project.add',data:{name:'示例工程',path,base:'main'}});
  await store.update({type:'task.add',projectId:1,data:{title:'核对提交',branches:['main'],status:'review',result:'完成'}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await page.setViewportSize({width:320,height:650});
  await chooseAppearance(page,'dark');
  const toast = loc('#toast');
  const visible = async (host,message) => {
    await loc(host + ' > #toast').waitFor();
    assert.equal(await page.locator('#toast').count(),1);
    assert.equal(await toast.innerText(),message);
    assert.ok(await toast.evaluate(el=>{
      const box = el.getBoundingClientRect();
      const bar = el.closest('dialog')?.querySelector('.dialog-foot')?.getBoundingClientRect();
      if (box.left < 0 || box.top < 0 || box.bottom > innerHeight || box.right > innerWidth) return false;
      if (bar && box.left < bar.right && box.bottom > bar.top && box.top < bar.bottom) return false;
      if (getComputedStyle(el).pointerEvents !== 'none') return false;
      // Playwright's visibility check alone also passes for a toast behind a modal backdrop.
      el.style.pointerEvents = 'auto';
      const top = document.elementFromPoint(box.x + box.width/2,box.y + box.height/2);
      el.style.pointerEvents = '';
      return top === el;
    }),host);
  };
  await act('task'); await tab('git'); await button('复制路径');
  await visible('#panel','已复制');
  assert.doesNotMatch(await loc('#panel .dialog-head').textContent(),/已复制/);
  await act('handoff'); await visible('#question','已复制');
  await page.evaluate(()=>Board.error(new Error('复制失败，请重试')));
  await visible('#question','复制失败，请重试');
  assert.ok(await loc('#toast.error').isVisible());
  await click('#no'); await visible('#panel','复制失败，请重试');
  await page.evaluate(()=>Board.openTask(1));
  await visible('#panel','复制失败，请重试');
  await act('close'); await closed(); await visible('body','复制失败，请重试');
  await button('Git 分支'); await act('history'); await click('.history-row'); await act('copy-value');
  await page.waitForFunction(()=>document.querySelector('#toast').textContent==='已复制');
  await visible('#panel','已复制');
  assert.equal(await loc('#toast.error').count(),0);
  await toast.waitFor({state:'hidden',timeout:5000});
  assert.deepEqual(errors,[]);
});

test('简短确认无空白正文，取消保留草稿，执行和验收只显示一次同名主机', {timeout:45000}, async t=>{
  const { page, loc, act, click, fill, confirm, closed, synced, store, path, errors } = await setup(t);
  await store.update({type:'project.add',data:{name:'示例工程',path}});
  const data = {branches:['main'],role:'ai',owner:'Codex'};
  await store.update({type:'task.add',projectId:1,data:{...data,title:'检查交付',status:'review',result:'完成'}});
  await store.update({type:'task.add',projectId:1,data:{...data,title:'检查工作树'}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const color = selector => loc(selector).evaluate(el=>getComputedStyle(el).color);
  const mainColor = await color('.task-card .branch-name');
  await click('.task-card[data-id="1"]');
  await fill('title','草稿');
  await act('close');
  const question = loc('#question');
  assert.equal(await question.locator('.dialog-body').count(),0);
  assert.equal(await loc('#no').innerText(),'继续编辑');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'no');
  const size = await question.boundingBox();
  assert.ok(size.width <= 400 && size.height < 140);
  await page.keyboard.press('Escape');
  assert.equal(await loc('#field-title').inputValue(),'草稿');
  await act('close'); await click('#no');
  assert.equal(await loc('#field-title').inputValue(),'草稿');
  await act('close'); await confirm(); await closed();
  assert.equal((await store.read()).tasks[0].title,'检查交付');

  let host = 'gpu-host';
  await page.route('**/api/run/plan',async route=>{
    const {mode,agent} = route.request().postDataJSON();
    await route.fulfill({json:{agent:agent || 'Codex',mode,host,machine:'gpu-host',branch:'main',settings:{base:agent === 'Claude' ? 'release' : 'main',scope:'project'},
      project:'示例工程',hash:'1234567890',cwd:'/work/sample'}});
  });
  await click('.task-card[data-id="1"]'); await act('ai-review');
  const firstRow = loc('#review-plan .run-plan dd');
  assert.equal(await firstRow.innerText(),'gpu-host');
  assert.equal(await color('#review-plan .run-plan bdi'),mainColor);
  assert.match(await loc('#review-plan').innerText(),/main（基线） · 1234567890/);
  assert.doesNotMatch(await loc('#review-plan').innerText(),/比较基线/);
  assert.equal(await loc('#no').innerText(),'取消');
  assert.ok((await question.boundingBox()).width > size.width);
  host = '计算节点';
  await page.selectOption('#review-agent','Claude');
  assert.equal(await firstRow.innerText(),'计算节点（gpu-host）');
  assert.match(await loc('#review-plan').innerText(),/比较基线\s*release/);
  assert.notEqual(await color('#review-plan .run-plan bdi:has-text("release")'),mainColor);
  await click('#no'); await act('close'); await closed();
  host = 'GPU-HOST';
  await click('.task-card[data-id="2"]'); await act('start-run');
  assert.equal(await loc('#question .run-plan dd').innerText(),'Codex · GPU-HOST');
  assert.equal(await color('#question .run-plan bdi'),mainColor);
  await click('#no'); await act('close'); await closed();
  await act('batch-start'); await click('#select-all'); await click('[data-op=ai-review]');
  assert.equal(await loc('[data-review-state=ready] .subtle').innerText(),'示例工程 · GPU-HOST');
  assert.equal(await color('[data-review-state=ready] bdi'),mainColor);
  assert.match(await loc('[data-review-state=ready]').innerText(),/main（基线） · 1234567890/);
  assert.deepEqual(errors,[]);
});

test('项目、SSH 连接及提交明细只显示一次相同信息，窄屏保留操作和完整标题', {timeout:45000}, async t=>{
  const {page,loc,button,act,closed,click,tab,store,path,git,synced,errors} = await setup(t);
  git('commit','--allow-empty','-qm','修复任务筛选后切换分支时的滚动位置');
  await store.update({type:'project.add',data:{name:'主工程',path,base:'main'}});
  await store.update({type:'project.add',data:{name:'未接入工程'}});
  await writeFile(join(store.dir,'connections.json'),JSON.stringify([
    {name:'gpu-host',machine:'GPU-HOST',target:'gpu-host',fallback:'gpu-alt'},
    {name:'office',machine:'compute-01',target:'user@internal.example'}
  ]));
  await store.update({type:'task.add',projectId:1,data:{title:'核对滚动位置',branches:['main']}});
  const note = 'AI 验收待确认\n人工补充的原文';
  await store.update({type:'task.note',id:1,version:1,actor:'人工',note});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await button('Git 分支');
  assert.equal((await loc('#results').innerText()).match(/未绑定目录/g).length,1);
  await button('项目管理');
  const rows = page.locator('.connections tbody tr');
  assert.equal((await rows.first().innerText()).match(/gpu-host/gi).length,1);
  assert.match(await rows.first().innerText(),/同连接名[\s\S]*gpu-alt/);
  assert.match(await rows.last().innerText(),/office（compute-01）[\s\S]*user@internal.example/);
  await page.setViewportSize({width:320,height:780});
  await chooseAppearance(page,'dark');
  for (const selector of ['.project-table','.connections table']) {
    assert.ok(await loc(selector).evaluate(el=>el.parentElement.scrollWidth <= el.parentElement.clientWidth+1));
  }
  await click('[data-do=connection][data-host="gpu-host"]');
  assert.equal(await loc('#field-target').inputValue(),'gpu-host');
  await act('close'); await closed();
  await button('任务看板'); await act('task');
  await tab('history');
  assert.equal(await loc('.history .event .note').innerText(),note);
  await tab('git'); await loc('.commit-list').waitFor();
  assert.ok(await loc('.commit-list tr').evaluate(row=>{
    const [sha,subject,action] = [...row.cells].map(cell=>cell.getBoundingClientRect());
    return subject.top >= sha.bottom && subject.top >= action.bottom && subject.width >= row.clientWidth-1;
  }));
  await act('toggle-sha');
  assert.equal(await loc('.commit-list [data-do=toggle-sha]').innerText(),'取消关联');
  assert.deepEqual(errors,[]);
});

test('AI 验收单独确认，保留人工入口和原负责人，证据不足可转人工', {timeout:60000}, async t=>{
  const { page, loc, click, act, confirm, closed, errors, store, path, synced } = await setup(t,testAgent('acceptance',850));
  await store.update({type:'project.add',data:{name:'验收工程',path}});
  const first = {title:'核对 file.txt 的内容为 base',role:'human',owner:'林禾',status:'review',
    branches:['main'],result:'文件已提供',artifacts:'file.txt'};
  await store.update({type:'task.add',projectId:1,data:first});
  await store.update({type:'task.add',projectId:1,data:{...first,title:'核对报告',artifacts:'',owner:'Claude',role:'ai'}});
  await store.update({type:'task.add',projectId:1,data:{...first,title:'再次核对 file.txt 的内容为 base'}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await chooseAppearance(page,'dark');
  await click('.task-card[data-id="1"]');
  const openReview = async () => {
    for (const op of ['ai-review','approve','return']) assert.ok(await loc('[data-do='+op+']').isVisible(),op);
    await act('ai-review');
    await loc('#review-plan .run-plan').waitFor();
    assert.equal(await page.locator('#review-concurrency').count(),0);
  };
  await openReview();
  assert.equal(await loc('#review-agent').inputValue(),'Codex');
  await page.keyboard.press('Escape');
  await loc('#question').waitFor({state:'hidden'});
  assert.equal((await store.read()).tasks[0].status,'review');
  await page.setViewportSize({width:320,height:780});
  await openReview();
  await page.selectOption('#review-agent','Claude');
  await loc('#review-plan .run-plan').waitFor();
  assert.ok(await loc('#question').evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  await confirm();
  await loc('[data-do=stop-run]').waitFor();
  assert.equal(await loc('[data-do=stop-run]').innerText(),'停止验收');
  assert.equal(await page.locator('#panel [data-do=stop-batch-review]').count(),0);
  await loc('.acceptance-result').waitFor({timeout:15000});
  assert.match(await loc('.acceptance-result').innerText(),/验收通过[\s\S]*Claude[\s\S]*file.txt/);
  await click('[data-tab=history]');
  const review = loc('.history .event');
  assert.equal((await review.innerText()).match(/验收通过/g).length,1);
  assert.match(await review.innerText(),/Claude[\s\S]*AI 验收通过[\s\S]*待验收 → 已完成[\s\S]*file.txt/);
  const reviewed = (await store.read()).tasks[0];
  assert.equal(reviewed.status,'done');
  assert.equal(reviewed.owner,first.owner);
  assert.equal(reviewed.result,first.result);
  await act('close'); await closed();
  await page.setViewportSize({width:1366,height:800});
  await click('.task-card[data-id="2"]');
  await openReview();
  assert.equal(await loc('#review-agent').inputValue(),'Claude');
  await confirm();
  await loc('.acceptance-result').waitFor({timeout:15000});
  assert.match(await loc('.acceptance-result').innerText(),/待确认[\s\S]*缺少可核对的报告/);
  assert.equal(await loc('.task-card[data-id="2"] .task-mark').getAttribute('data-state'),'uncertain');
  await click('[data-tab=history]');
  assert.equal(await loc('.history .event-text').innerText(),'AI 验收待确认');
  assert.doesNotMatch(await loc('.history .event .note').innerText(),/AI 验收待确认/);
  assert.equal((await store.read()).tasks[1].status,'review');
  await act('approve'); await confirm(); await closed();
  assert.equal((await store.read()).tasks[1].status,'done');
  await writeFile(join(path,'file.txt'),'different\n');
  await click('.task-card[data-id="3"]');
  await openReview();
  const dirty = loc('#question [name=allowDirty]');
  assert.ok(await dirty.evaluate(el => el.required && !el.checked));
  await dirty.check();
  await confirm();
  await loc('.acceptance-result').waitFor({timeout:15000});
  assert.match(await loc('.acceptance-result').innerText(),/验收退回[\s\S]*Codex[\s\S]*内容与要求不符/);
  assert.equal(await loc('.task-card[data-id="3"] .task-mark').getAttribute('data-state'),'returned');
  assert.equal((await store.read()).tasks[2].status,'doing');
  assert.equal(await loc('[data-do=ai-review]').count(),0);
  assert.deepEqual(errors,[]);
});

test('批量 AI 验收复用任务状态，支持在详情停止整批、刷新后继续和独立结论', {timeout:75000}, async t=>{
  const { page, loc, click, act, confirm, errors, store, path, synced } = await setup(t,testAgent('acceptance',1800));
  await store.update({type:'project.add',data:{name:'验收工程',path}});
  await store.update({type:'project.add',data:{name:'未接入工程'}});
  const task = {status:'review',branches:['main'],role:'human',owner:'林禾',result:'已提交文件'};
  for (const [i,data] of [
    {title:'核对结果文件',artifacts:'file.txt'}, {title:'核对报告内容'},
    {title:'等待开发',status:'todo'}, {title:'分支不可用',branches:['missing']}, {title:'未绑定目录'}
  ].entries()) await store.update({type:'task.add',projectId:i === 4 ? 2 : 1,data:{...task,...data}});
  await writeFile(join(path,'附录.txt'),'notes');
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await page.setViewportSize({width:320,height:780});
  await chooseAppearance(page,'dark');
  const start = async limit => {
    await act('batch-start');
    await click('#select-all');
    await click('[data-do=batch][data-op=ai-review]');
    await loc('#review-plan [data-review-ready]').waitFor({timeout:15000});
    assert.equal(await page.locator('[data-review-state=ready]').count(),2);
    const concurrency = loc('#review-concurrency');
    assert.equal(await concurrency.inputValue(),'2');
    assert.deepEqual(await concurrency.locator('option').allTextContents(),['1 项（串行）','2 项']);
    if (limit === 1) await concurrency.selectOption('1');
    assert.equal((await loc('#review-plan').innerText()).split(path).length,2);
    assert.equal(await loc('#review-plan h3').innerText(),'跳过原因');
    for (const id of [3,4,5]) {
      const skipped = loc('[data-review-task="' + id + '"][data-review-state=skipped]');
      assert.ok((await skipped.innerText()).trim().length);
    }
    assert.ok(await loc('#question').evaluate(el=>el.scrollWidth <= el.clientWidth+1));
    const dirty = loc('#question [name=allowDirty]');
    assert.ok(await dirty.evaluate(el=>el.required && !el.checked));
    await dirty.check();
    const started = page.waitForResponse(r=>r.url().endsWith('/api/run/batch'));
    await confirm();
    const {runs} = await (await started).json();
    assert.equal(Object.values(runs).filter(r=>!r.queued).length,limit);
    await loc('.task-card [data-state=inspecting]').waitFor();
    assert.ok(await loc('#results > .kanban:only-child').isVisible());
    assert.equal(await page.locator('.task-card [data-state=inspecting]').count(),limit);
    assert.equal(await page.locator('.task-card [data-state=queued]').count(),2-limit);
    assert.equal(await page.locator('#main [data-do=stop-batch-review]').count(),0);
  };
  await start(1);
  await click('.task-card:has([data-state=queued])');
  assert.match(await loc('#panel [data-run]').innerText(),/等待验收/);
  assert.equal(await loc('#panel [data-do=stop-run]').innerText(),'停止本项');
  assert.ok(await loc('#panel .dialog-foot').evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  await act('stop-batch-review');
  assert.match(await loc('#question').innerText(),/2 项/);
  await confirm();
  await loc('#panel [data-do=ai-review]').waitFor();
  await act('close');
  await loc('.task-card [data-live-mark]').waitFor({state:'hidden',timeout:15000});
  assert.deepEqual((await store.read()).tasks.map(t=>t.status),['review','review','todo','review','review']);
  await page.setViewportSize({width:1366,height:800});
  await chooseAppearance(page,'light');
  await start(2);
  await page.reload();
  await loc('.task-card [data-state=inspecting]').waitFor();
  assert.ok(await loc('#results > .kanban:only-child').isVisible());
  await loc('.task-card [data-live-mark]').waitFor({state:'hidden',timeout:25000});
  const state = await store.read();
  assert.deepEqual(state.tasks.map(t=>t.status),['done','review','todo','review','review']);
  assert.ok(state.tasks.slice(2).every(t=>t.version===1));
  await click('.task-card[data-id="2"]');
  assert.match(await loc('.acceptance-result').innerText(),/待确认[\s\S]*缺少可核对的报告/);
  assert.ok(await loc('[data-do=approve]').isVisible());
  assert.deepEqual(errors,[]);
});

test('安装 Pi 后重新打开可直接指派，批量验收可指定独立模型与思考等级', {timeout:50000},async t=>{
  let tools = ['Codex','Claude'];
  const { page, loc, act, click, select, fill, confirm, closed, errors, store, path, synced } =
    await setup(t,testAgent('acceptance',900),{discover:sampleCatalog,detect:async()=>tools});
  await store.update({type:'project.add',data:{name:'工具检测',path}});
  const data = {branches:['main'],role:'ai',owner:'Codex',model:'custom/model',effort:'medium',
    status:'review',artifacts:'file.txt',result:'核对结果'};
  for (const title of ['检查文档','检查报告']) await store.update({type:'task.add',projectId:1,data:{...data,title}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await act('task');
  assert.equal(await page.locator('#people option[value=Pi]').count(),0);
  await act('close'); await closed();
  tools = [...tools,'Pi'];
  await act('task');
  await loc('#people option[value=Pi]').waitFor({state:'attached'});
  await click('[data-tab=details]');
  await fill('owner','Pi');
  await loc('#models option[value="deepseek/deepseek-flash"]').waitFor({state:'attached'});
  await fill('model','deepseek/deepseek-flash');
  await select('effort','low');
  await act('close'); await confirm(); await closed();
  await act('batch-start'); await click('#select-all'); await click('[data-op=ai-review]');
  await page.selectOption('#review-agent','Pi');
  await loc('#review-settings input').check();
  await loc('#review-models option[value="deepseek/deepseek-v4-pro"]').waitFor({state:'attached'});
  await fill('review-model','deepseek/deepseek-v4-pro');
  assert.equal(await page.locator('#field-review-effort option[value=low]').count(),0);
  await select('review-effort','high');
  await loc('[data-review-ready]').waitFor({timeout:15000});
  const started = page.waitForResponse(r=>r.url().endsWith('/api/run/batch'));
  await confirm();
  const {runs} = await (await started).json();
  assert.equal(Object.keys(runs).length,2);
  assert.ok(Object.values(runs).every(r=>!r.queued));
  for (const r of Object.values(runs)) assert.deepEqual([r.agent,r.model,r.effort],['Pi','deepseek/deepseek-v4-pro','high']);
  await loc('.task-card [data-state=inspecting]').waitFor();
  await loc('.task-card [data-live-mark]').waitFor({state:'hidden',timeout:20000});
  const state = await store.read();
  assert.ok(state.tasks.every(t=>t.status==='done' && t.owner==='Codex' && t.model==='custom/model' && t.effort==='medium'));
  assert.ok(state.events.filter(e=>e.actor==='AI 验收 · Pi' && e.kind==='task.approve').length===2);
  assert.deepEqual(errors,[]);
});

test('外观跟随系统，手动切换保留视图与搜索，刷新后记住选择且导航不溢出', {timeout:45000}, async t=>{
  const { page, ctx, url, loc, click, act, errors, store, path, synced } = await setup(t);
  await store.update({type:'project.add',data:{name:'开发工程',path,color:'#173150',
    overrides:[{scope:'branch',target:'main',color:'#073929'}]}});
  await store.update({type:'task.add',projectId:1,data:{title:'验证配色',branches:['main']}});
  const appearance = loc('button#appearance');
  const search = loc('#task-q');
  const background = () => search.evaluate(el=>getComputedStyle(el).backgroundColor);
  const expectMode = async (choice, effective) => {
    await loc('html[data-appearance='+effective+']').waitFor();
    assert.equal(await appearance.getAttribute('data-mode'),choice);
    assert.equal(await appearance.getAttribute('aria-label'),effective === 'dark' ? '切换到浅色' : '切换到深色');
    assert.equal(await appearance.locator('svg:visible').count(),1);
  };
  await page.emulateMedia({colorScheme:'light'});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  assert.equal(await page.locator('.system select').count(),0);
  assert.equal(await page.locator('button#appearance').count(),1);
  assert.equal((await appearance.innerText()).trim(),'');
  await expectMode('system','light');
  await click('[data-mode=list]');
  await act('filter-toggle');
  await search.fill('配色');
  const light = await background();
  const customColors = () => page.locator('.task-table td:nth-child(2)[data-color]').evaluateAll(els =>
    els.map(el=>[el.dataset.color, getComputedStyle(el).color]));
  const original = await customColors();
  assert.deepEqual(original.map(([hex])=>hex),['#173150']);
  const branchColor = () => loc('.task-table .branch-name').evaluate(el=>getComputedStyle(el).color);
  const lightBranch = await branchColor();
  await page.emulateMedia({colorScheme:'dark'});
  await expectMode('system','dark');
  const dark = await background();
  assert.notEqual(dark,light);
  assert.notEqual(await branchColor(),lightBranch);
  (await customColors()).forEach(([swatch,color],i)=>{
    assert.equal(swatch,original[i][0]);
    assert.notEqual(color,original[i][1]);
  });
  await appearance.press('Enter');
  await expectMode('light','light');
  assert.equal(await background(),light);
  assert.deepEqual(await customColors(),original);
  assert.equal(await branchColor(),lightBranch);
  await page.emulateMedia({colorScheme:'light'});
  await appearance.press('Space');
  await expectMode('dark','dark');
  assert.equal(await search.inputValue(),'配色');
  assert.equal(await loc('.task-name button').innerText(),'验证配色');
  await page.reload(); await synced();
  await expectMode('dark','dark');
  assert.equal(await background(),dark);
  await page.emulateMedia({media:'print'});
  assert.equal(await background(),light);
  await page.emulateMedia({media:'screen'});
  const other = await ctx.newPage();
  await other.goto(url);
  await other.locator('html[data-appearance=dark]').waitFor();
  await chooseAppearance(other,'light');
  await expectMode('light','light');
  await other.close();
  await appearance.click();
  await expectMode('dark','dark');
  for (const width of [1366,768,600,390,320]) {
    await page.setViewportSize({width,height:800});
    assert.ok(await loc('.bar').evaluate(bar=>[...bar.querySelectorAll('button')].every(el=>{
      const {left,right,width} = el.getBoundingClientRect();
      return width > 0 && left >= 0 && right <= innerWidth + 1;
    })), '导航控件超出窗口 ' + width);
  }
  await chooseAppearance(page,'system');
  await expectMode('system','light');
  await page.emulateMedia({colorScheme:'dark'});
  await expectMode('system','dark');
  await appearance.click();
  await expectMode('light','light');
  await appearance.click();
  await expectMode('dark','dark');
  assert.deepEqual(errors,[]);
});

test('看板页头默认收起筛选，保留生效条件与快捷操作，斜杠展开搜索', {timeout:45000}, async t=>{
  const {page,loc,act,click,store,synced,errors} = await setup(t);
  await store.update({type:'project.add',data:{name:'项目名称很长时也应为筛选和批量管理保留空间'}});
  for (const [title,priority] of [['检查接口','P1'],['更新接口','P2'],['部署服务','P1']]) {
    await store.update({type:'task.add',projectId:1,data:{title,priority}});
  }
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const toggle = loc('[data-do=filter-toggle]'), filters = loc('#task-filters');
  const top = async () => (await loc('.kanban').boundingBox()).y;
  assert.equal(await toggle.getAttribute('aria-controls'),'task-filters');
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.ok(await filters.isHidden());
  assert.ok(await loc('[data-do=batch-start]').isVisible());
  assert.ok(await loc('[data-do=archive-filter]').isVisible());
  const compact = await top();
  assert.ok((await loc('.mast').boundingBox()).height <= 50 && compact <= 130,'桌面导航和页头应保持紧凑');
  await loc('#project-select').selectOption('1');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  assert.ok(await filters.isVisible());
  assert.ok(await top() >= compact + (await filters.boundingBox()).height);
  await loc('#task-q').fill('接口');
  await loc('#priority-filter').selectOption('P1');
  await toggle.click();
  assert.equal(await top(),compact);
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.ok(await filters.isHidden());
  assert.ok(await loc('#filter-count').isVisible());
  assert.equal(await loc('#filter-count').innerText(),'2');
  assert.deepEqual(await page.locator('.task-card .card-title').allTextContents(),['检查接口']);
  await act('batch-start'); await click('#select-all');
  assert.equal(await loc('#selection-count').innerText(),'已选 1 项');
  await act('batch-end');
  for (const mode of ['light','dark']) {
    await chooseAppearance(page,mode);
    for (const width of [1366,1024,768,600,390,320]) {
      await page.setViewportSize({width,height:800});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),
        '收起筛选后页面溢出 ' + mode + ' ' + width);
    }
  }
  await click('#clear');
  assert.ok(await filters.isHidden());
  assert.ok(await loc('#filter-count').isHidden());
  assert.equal(await page.locator('.task-card').count(),3);
  await page.keyboard.press('/');
  assert.ok(await filters.isVisible());
  assert.ok(await loc('#task-q').evaluate(el=>el === document.activeElement && !el.value));
  assert.equal(await loc('#priority-filter').inputValue(),'');
  await act('archive-filter');
  const views = await loc('.segments').boundingBox();
  const batch = await loc('[data-do=batch-start]').boundingBox();
  assert.ok(views.x + views.width < batch.x, '窄屏归档页的批量管理入口不与视图切换重叠');
  assert.deepEqual(errors,[]);
});

test('Git 分支和协作记录沿用看板筛选入口，各页独立保留展开状态和条件', {timeout:45000}, async t=>{
  const {page,loc,act,button,store,synced,errors,path,git} = await setup(t);
  git('update-ref','refs/remotes/origin/demo','main');
  await store.update({type:'project.add',data:{name:'筛选测试',path,base:'main'}});
  await store.update({type:'task.add',projectId:1,data:{title:'验证接口'}});
  await store.update({type:'task.note',id:1,note:'已更新文档'});
  await store.update({type:'task.note',id:1,note:'请复核接口'});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const toggle = loc('[data-do=filter-toggle]'), count = loc('#filter-count');
  const appearance = () => toggle.evaluate(el=>{
    const {color,fontSize,gap} = getComputedStyle(el);
    const {x,y,width,height} = el.getBoundingClientRect();
    return [color,fontSize,gap,x,y,width,height];
  });
  const initial = await appearance();
  const header = () => loc('.pagehead').evaluate(el=>[el.offsetTop,el.offsetHeight]);
  const compact = await header();
  await button('项目管理');
  assert.deepEqual(await header(),compact);
  assert.equal(await toggle.count(),0);
  await button('任务看板');
  const openSearch = async (label,view)=>{
    await button(label);
    assert.deepEqual(await header(),compact);
    assert.deepEqual(await appearance(),initial,'筛选入口的样式和位置应一致 ' + view);
    assert.equal(await toggle.getAttribute('aria-controls'),view+'-filters');
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    assert.ok(await loc('#'+view+'-filters').isHidden());
    assert.ok(await count.isHidden());
    await page.keyboard.press('/');
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    assert.ok(await loc('#'+view+'-q').evaluate(el=>el === document.activeElement));
  };
  await toggle.click();
  await loc('#task-q').fill('验证');
  await openSearch('Git 分支','git');
  const rows = page.locator('.git-table tbody tr');
  assert.equal(await rows.count(),2);
  await loc('#remote-refs').check();
  assert.equal(await rows.count(),3);
  await loc('#git-q').fill('feat/rtl');
  assert.equal(await count.innerText(),'2');
  assert.equal(await rows.count(),1);
  await openSearch('协作记录','log');
  const events = page.locator('.log-list .event');
  await loc('#log-kind').selectOption('note');
  assert.equal(await events.count(),2);
  await loc('#log-q').fill('复核');
  await toggle.click();
  assert.equal(await count.innerText(),'2');
  assert.equal(await events.count(),1);
  await button('Git 分支');
  assert.ok(await loc('#git-filters').isVisible());
  assert.equal(await loc('#git-q').inputValue(),'feat/rtl');
  assert.ok(await loc('#remote-refs').isChecked());
  await act('clear');
  assert.equal(await rows.count(),2);
  assert.ok(await count.isHidden());
  await button('协作记录');
  assert.ok(await loc('#log-filters').isHidden());
  assert.equal(await count.innerText(),'2');
  assert.equal(await events.count(),1);
  await act('clear');
  assert.ok(await count.isHidden());
  assert.ok(await events.count() > 2);
  await button('任务看板');
  assert.ok(await loc('#task-filters').isVisible());
  assert.equal(await loc('#task-q').inputValue(),'验证');
  assert.equal(await count.innerText(),'1');
  assert.deepEqual(errors,[]);
});

test('筛选时控件不跳动，窄屏能看全任务标题、标签页和操作组', {timeout:45000}, async t=>{
  const { page, loc, click, act, errors, synced, store, path } = await setup(t);
  await store.update({type:'project.add',data:{name:'开发工程',path}});
  await store.update({type:'task.add',projectId:1,data:{
    title:'检查多分支任务的筛选和编辑布局',role:'ai',owner:'Codex',branches:['feat/rtl','main'],
    checks:[{text:'复核提交历史',done:false}]
  }});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await click('[data-mode=list]');
  await act('filter-toggle');
  const boxes = selector => page.locator(selector).evaluateAll(els=>els.map(el=>el.getBoundingClientRect().toJSON()));
  const fields = '.filters .search, .filters select';
  for (const width of [1366,1080,1024,768,390,320]) {
    await page.setViewportSize({width,height:800});
    const before = await boxes(fields);
    await loc('#task-q').fill('多分支');
    assert.deepEqual(await boxes(fields),before,'搜索时筛选框移位 ' + width);
    const tools = await boxes('[data-do=filter-toggle], #clear:visible');
    assert.equal(tools.length,2);
    assert.equal(new Set(tools.map(b=>b.y + b.height / 2)).size,1,'筛选操作换行 ' + width);
    assert.ok(await loc('.filters').evaluate(el=>el.scrollWidth <= el.clientWidth + 1));
    if (width <= 390) {
      const [viewport,title] = await boxes('#results .scroll, .task-name');
      assert.ok(title.right <= viewport.right + 1,'标题列超出首屏 ' + width);
    }
    await loc('#task-q').fill('');
  }
  await click('.task-name button');
  await loc('#field-model').waitFor();
  const tabs = await boxes('.subtabs button');
  assert.equal(tabs.length,4);
  assert.equal(tabs[0].y,tabs[1].y);
  assert.equal(tabs[2].y,tabs[3].y);
  const actions = await boxes('.task-actions button:visible');
  assert.equal(actions.length,4);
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
  assert.equal(await loc('#filter-count').innerText(),'1');
  assert.deepEqual(errors,[]);
});

test('四列独立滚动，展开会话、切换单列和刷新不重置其他列，筛选后回到顶部', {timeout:45000}, async t=>{
  const {page,loc,act,click,store,synced,errors} = await setup(t);
  await store.update({type:'project.add',data:{name:'窗口测试'}});
  for (const status of ['todo','doing','review','done']) {
    for (let i=0;i<9;i++) {
      await store.update({type:'task.add',projectId:1,data:{
        title:'测试 '+status+' '+i, status, branches:['main'],
        description:status==='todo' ? '需要滚动查看的长说明。'.repeat(100) : '',
        session:status==='doing' && i>=7 ? '一起处理' : ''
      }});
    }
  }
  await page.setViewportSize({width:1366,height:660});
  await page.reload(); await loc('.session-summary').waitFor(); await synced();
  const offsets = () => page.locator('.lane .stack').evaluateAll(stacks=>stacks.map(s=>s.scrollTop));
  const positions = () => page.locator('.lane header').evaluateAll(items=>items.map(el=>el.getBoundingClientRect().top));
  const wheel = async (stage,amount) => {
    await loc('.lane.'+stage+' .task-card .card-title').hover();
    await page.mouse.wheel(0,amount);
    await page.waitForFunction(stage=>document.querySelector('.lane.'+stage+' .stack').scrollTop > 0,stage);
  };
  const before = await positions();
  assert.ok(await page.locator('.lane .task-card').evaluateAll(cards=>cards.every(card=>
    card.querySelector('.card-title').getBoundingClientRect().bottom<=card.getBoundingClientRect().bottom)));
  const card = loc('.lane.todo .task-card');
  const number = card.locator('.card-head > .id');
  const preview = loc('#task-preview');
  for (const part of ['.card-project','.branch-name','.priority','.card-title']) {
    await card.locator(part).hover(); await page.waitForTimeout(220);
    assert.ok(await preview.isHidden(),part);
  }
  await number.hover();
  await card.hover({position:{x:4,y:4}});
  await page.waitForTimeout(220);
  assert.ok(await preview.isHidden());
  await number.hover(); await preview.waitFor();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(240);
  assert.ok(await preview.isHidden());
  await card.locator('.card-title').hover();
  await number.hover(); await preview.waitFor();
  await page.mouse.wheel(0,100);
  await page.waitForFunction(()=>document.querySelector('#task-preview').scrollTop > 0);
  const box = await preview.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height-25,{steps:10});
  const scrollTop = () => preview.evaluate(el=>el.scrollTop);
  const top = await scrollTop();
  await page.evaluate(()=>Board.refreshView());
  assert.ok(await preview.isVisible());
  assert.equal(await scrollTop(),top);
  assert.equal(await card.getAttribute('aria-describedby'),'task-preview');
  for (const delta of [2500,-2500]) {
    await page.mouse.wheel(0,delta);
    await page.waitForFunction(d=>{
      const el = document.querySelector('#task-preview');
      return d>0 ? el.scrollTop + el.clientHeight >= el.scrollHeight - 1 : el.scrollTop===0;
    },delta);
    await page.mouse.wheel(0,delta);
    await page.waitForTimeout(140);
    assert.ok(await preview.isVisible());
    assert.deepEqual(await offsets(),[0,0,0,0]);
    assert.equal(await page.evaluate(()=>window.scrollY),0);
  }
  await page.mouse.move(box.x+box.width+4,box.y+box.height-25);
  await preview.waitFor({state:'hidden'});
  assert.equal(await card.getAttribute('aria-describedby'),null);
  await loc('.lane.review .task-card .card-head > .id').hover();
  await preview.waitFor();
  assert.ok(await preview.evaluate(el=>el.scrollHeight===el.clientHeight));
  await page.mouse.wheel(0,240);
  await page.waitForTimeout(140);
  assert.ok(await preview.isVisible());
  assert.deepEqual(await offsets(),[0,0,0,0]);
  await page.mouse.move(0,0);
  await preview.waitFor({state:'hidden'});
  await wheel('todo',212);
  await page.waitForTimeout(220);
  assert.ok(await preview.isHidden());
  const [offset] = await offsets();
  assert.deepEqual(await offsets(),[offset,0,0,0]);
  await wheel('review',340);
  const expected = await offsets();
  assert.deepEqual(await positions(),before);
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  assert.ok(await page.locator('.lane').evaluateAll(lanes=>
    new Set(lanes.map(el=>el.clientHeight)).size===1 && lanes.every(el=>el.getBoundingClientRect().bottom<=innerHeight)));
  await act('session-toggle');
  assert.deepEqual(await offsets(),expected);
  await click('.lane.doing .lane-toggle'); await click('.lane.doing .lane-toggle');
  assert.deepEqual(await offsets(),expected);
  await act('batch-start'); await act('batch-end');
  assert.deepEqual(await offsets(),expected);
  const refreshed = page.waitForResponse(r=>r.url().endsWith('/api/git?refresh=1'));
  await act('refresh'); await refreshed; await synced();
  assert.deepEqual(await offsets(),expected);
  await act('filter-toggle');
  assert.deepEqual(await offsets(),expected);
  await loc('#task-q').fill('测试');
  assert.deepEqual(await offsets(),[0,0,0,0]);
  await page.setViewportSize({width:375,height:720});
  assert.ok(await loc('.lane.todo .stack').evaluate(el=>el.scrollHeight>el.clientHeight));
  assert.ok(await loc('.lane.done header').evaluate(el=>el.getBoundingClientRect().top>innerHeight));
  // The page itself scrolls on narrow screens. Short previews must trap the wheel too.
  await loc('.lane.review .task-card .card-head > .id').hover();
  await preview.waitFor();
  const pageTop = await page.evaluate(()=>window.scrollY);
  assert.ok(pageTop>0);
  await preview.locator('.preview-meta').hover();
  for (const delta of [420,-420]) {
    await page.mouse.wheel(0,delta);
    await page.waitForTimeout(140);
    assert.equal(await page.evaluate(()=>window.scrollY),pageTop);
    assert.deepEqual(await offsets(),[0,0,0,0]);
    assert.ok(await preview.isVisible());
  }
  assert.deepEqual(errors,[]);
});

test('长分支下拉框保持布局，页面隐藏滚动条仍能滚动，键盘可选模型并切换工具', { timeout:45000 }, async t=>{
  const { page, errors, loc, click, act, select, fill, synced, store } = await setup(t);
  await store.update({type:'project.add',data:{name:'开发工程'}});
  const branch = 'feat/' + 'a'.repeat(100) + '中文';
  for (let i=0;i<6;i++) await store.update({type:'task.add',projectId:1,data:{
    title:'任务 '+i,branches:[branch],role:'ai',owner:'Codex'}});
  await page.setViewportSize({width:1280,height:480});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await act('filter-toggle');
  const filter = loc('#branch-filter');
  const height = await filter.evaluate(el=>el.offsetHeight);
  await filter.selectOption({index:2});
  assert.equal(await filter.evaluate(el=>el.offsetHeight),height);
  assert.equal(await page.evaluate(()=>document.documentElement.clientWidth),1280);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).scrollbarWidth),'none');
  assert.match(await loc('.branch-name.mono').evaluate(el=>getComputedStyle(el).fontFamily),/DengXian/);
  await page.mouse.move(130,400); await page.mouse.wheel(0,320);
  await page.waitForFunction(()=>document.querySelector('.lane.todo .stack').scrollTop > 0);
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  await act('task');
  assert.equal(await loc('#panel .dialog-body').evaluate(el=>getComputedStyle(el).scrollbarWidth),'none');
  await loc('#models option[value="gpt-6.3-astra"]').waitFor({state:'attached'});
  await click('#field-model');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  assert.equal(await loc('#field-model').inputValue(),'gpt-6.3-astra');
  await select('effort','high');
  await click('#field-owner'); await click('.suggestions:popover-open [data-value="Claude"]');
  assert.equal(await loc('#field-model').inputValue(),'');
  assert.equal(await loc('#field-effort').inputValue(),'');
  await fill('model','custom/xyz');
  await select('role','human');
  assert.equal(await loc('#field-model').isVisible(),false);
  await select('role','ai');
  assert.equal(await loc('#field-model').inputValue(),'');
  await fill('owner','Antigravity');
  await loc('#models option[value="gemini-4-carbon-low"]').waitFor({state:'attached'});
  await fill('model','gemini-4-carbon-low');
  assert.equal(await page.locator('#field-effort option[value=xhigh]').count(),0);
  await select('effort','high');
  assert.equal(await loc('#field-model').inputValue(),'gemini-4-carbon-high');
  await fill('model','gemini-4-neon-xhigh');
  assert.equal(await loc('#field-effort').inputValue(),'xhigh');
  await loc('#field-model').blur();
  await click('#field-model'); await click('#models-choices [data-value=""]');
  await select('effort','');
  assert.equal(await loc('#field-model').inputValue(),'');
  assert.equal(await loc('#field-effort').inputValue(),'');
  assert.deepEqual(errors,[]);
});

test('动态模型列表按工具自动获取，刷新失败保留选择与缓存，工具切换丢弃迟到的结果', {timeout:45000}, async t=>{
  let version = 1, count = 0, release, started;
  const wait = new Promise(resolve => { release = resolve; });
  const pending = new Promise(resolve => { started = resolve; });
  t.after(release);
  const discover = async (_, {agent}) => {
    if (agent === 'Claude') { started(); await wait; return [{id:'slow-claude',efforts:['low']}]; }
    count++;
    if (version === 3) throw new Error('暂时离线');
    return [{id:'future-model',efforts:version === 1 ? ['high','persistent'] : ['low','newlevel']},
      {id:'edition-'+version,efforts:[]}];
  };
  const { page, errors, loc, fill, select, click, act, closed, submit, current, store } = await setup(t,undefined,{discover});
  await store.update({type:'project.add',data:{name:'模型测试'}});
  await store.update({type:'project.add',data:{name:'新项目'}});
  await page.reload(); await act('add-task'); await fill('title','动态模型'); await select('role','ai');
  await loc('#models option[value="edition-1"]').waitFor({state:'attached'});
  const values = selector => page.locator(selector+' option').evaluateAll(nodes=>nodes.map(el=>el.value));
  await fill('model','future-model'); await select('effort','high');
  const projectId = await loc('#field-project').inputValue() === '1' ? '2' : '1';
  const changed = page.waitForRequest(r=>r.url().endsWith('/api/agent/models') && r.postDataJSON().projectIds[0]===Number(projectId));
  await select('project',projectId);
  await changed;
  await loc('#models option[value="edition-1"]').waitFor({state:'attached'});
  assert.equal(await loc('#field-model').inputValue(),'');
  assert.equal(await loc('#field-effort').inputValue(),'');
  await fill('model','future-model');
  assert.deepEqual(await values('#field-effort'),['','high','persistent']);
  await select('effort','persistent');
  version = 2;
  await click('.model-refresh');
  await loc('#models option[value="edition-2"]').waitFor({state:'attached'});
  assert.equal(await loc('#field-effort').inputValue(),'persistent');
  await select('effort','newlevel');
  version = 3;
  await click('.model-refresh');
  await page.getByText('使用缓存',{exact:true}).waitFor();
  assert.deepEqual(await values('#models'),['','future-model','edition-2']);
  assert.equal(await loc('#field-effort').inputValue(),'newlevel');
  await submit(); await closed(); await act('task');
  await page.getByText('使用缓存',{exact:true}).waitFor();
  assert.equal(count,3);
  assert.equal((await current()).effort,'newlevel');
  const late = page.waitForResponse(r=>r.url().endsWith('/api/agent/models') &&
    r.request().postDataJSON().agent==='Claude' && r.request().postDataJSON().mode==='auto');
  await fill('owner','Claude'); await pending;
  await fill('owner','Codex');
  await loc('#models option[value="edition-2"]').waitFor({state:'attached'});
  release();
  await (await late).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
  assert.deepEqual(await values('#models'),['','future-model','edition-2']);
  assert.equal(await loc('#field-model').inputValue(),'');
  assert.equal(await loc('#field-effort').inputValue(),'');
  assert.deepEqual(errors,[]);
});

test('独立 AI 领取后实时更新进度，保留编辑草稿且不再提供重复执行', {timeout:45000}, async t=>{
  const { page, loc, act, fill, confirm, closed, synced, store, current, errors } = await setup(t);
  await store.update({type:'project.add',data:{name:'独立会话'}});
  await store.update({type:'task.add',projectId:1,data:{title:'验证进度',role:'ai',owner:'Codex',branches:['main'],
    checks:[{text:'单测',done:false},{text:'联调',done:false}]}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const poll = () => page.evaluate(()=>Board.poll());
  const update = async (type,data,note) => {
    await store.update({type,id:1,version:(await current()).version,actor:'AI · Codex',data,note});
    await poll();
  };
  const start = loc('[data-do=start-run]');
  const progress = () => loc('#task-progress').innerText();
  await act('task');
  assert.ok(await start.isVisible());
  await update('task.claim',{owner:'Codex'});
  assert.equal(await loc('.task-mark').getAttribute('data-state'),'claimed');
  assert.equal(await start.isVisible(),false);
  assert.equal(await loc('[data-do=stop-run]').isVisible(),false);
  assert.match(await progress(),/已认领[\s\S]*等待进度回报/);
  await update('task.note',{},'已准备测试环境');
  assert.match(await progress(),/已准备测试环境/);
  await update('task.edit',{progress:'单测已通过，正在联调 <probe>',checks:[{text:'单测',done:true},{text:'联调',done:false}],commits:['ace1234']});
  assert.match(await progress(),/正在联调 <probe>[\s\S]*1 个提交/);
  assert.equal(await loc('.task-mark').getAttribute('data-state'),'doing');
  assert.equal(await loc('[data-tab=delivery] .tab-count').innerText(),'1/2');
  assert.doesNotMatch(await progress(),/验收 1\/2/);
  await act('close'); await closed();
  await loc('.doing .task-card .card-head > .id').hover(); await loc('#task-preview').waitFor();
  assert.match(await loc('#task-preview').innerText(),/正在联调 <probe>/);
  assert.equal(await page.locator('#task-preview probe').count(),0);
  await loc('#task-preview .card-title').click(); await fill('description','正在编辑的说明');
  await update('task.edit',{progress:'联调已结束，整理报告'});
  assert.equal(await loc('#field-description').inputValue(),'正在编辑的说明');
  assert.ok(await loc('#stale').isVisible());
  assert.match(await progress(),/联调已结束/);
  await act('close'); await confirm(); await closed();
  await act('task');
  await update('task.submit',{result:'联调报告已生成'});
  assert.equal(await loc('#field-result').inputValue(),'联调报告已生成');
  assert.ok(await loc('[data-do=approve]').isVisible());
  assert.equal((await current()).progress,'');
  await update('task.return',{},'补充集成验证');
  assert.equal(await start.innerText(),'继续执行');
  await store.update({type:'task.edit',id:1,version:(await current()).version,actor:'人工',data:{owner:'Antigravity'}});
  await poll();
  assert.equal(await start.innerText(),'继续执行');
  assert.match(await progress(),/已退回 · 待执行[\s\S]*补充集成验证/);
  assert.doesNotMatch(await progress(),/已认领|等待进度回报/);
  assert.deepEqual(errors,[]);
});

test('阻塞任务可改派或单独解除，保留退回意见并等待手动启动', { timeout:45000 },async t=>{
  const {page,loc,act,click,confirm,current,store,path,select,errors}=await setup(t,testAgent());
  await store.update({type:'project.add',data:{name:'联调',path}});
  await store.update({type:'task.add',projectId:1,data:{title:'调整排版',role:'ai',owner:'Codex',model:'custom/model',
    effort:'high',branches:['main'],status:'review',result:'初版',artifacts:'slides.pptx'}});
  await store.update({type:'task.return',id:1,version:1,note:'重排'});
  const block=async()=>store.update({type:'task.edit',id:1,version:(await current()).version,data:{blocked:'运行服务异常'}});
  await block();
  await page.reload();await act('task');
  const start=loc('[data-do=start-run]'),assign=loc('[data-do=assign]');
  assert.equal(await assign.innerText(),'重新指派');
  assert.equal(await start.isVisible(),false);
  assert.equal(await loc('[data-do=submit-review]').isVisible(),false);
  await act('assign');
  const agent=loc('#question [name=agent]');
  await agent.fill('Claude');
  await click('#no');
  assert.equal((await current()).owner,'Codex');
  await act('assign');
  await agent.fill('Antigravity');
  assert.equal(await loc('#field-assign-model').inputValue(),'');
  assert.equal(await loc('#question [name=unblock]').isChecked(),false);
  await confirm();
  await page.waitForFunction(()=>Board.editor.original.owner==='Antigravity');
  assert.equal((await current()).blocked,'运行服务异常');
  assert.equal(await start.isVisible(),false);
  await act('unblock');
  await start.waitFor();
  assert.equal(await start.innerText(),'继续执行');
  assert.match(await loc('#task-progress').innerText(),/退回意见 · 重排/);
  assert.equal((await current()).artifacts,'slides.pptx');
  await block();await page.evaluate(()=>Board.poll());
  await act('assign');
  await agent.fill('Codex');
  await loc('#question [name=unblock]').check();
  await confirm();await start.waitFor();
  const updated=await current();
  assert.equal(updated.owner,'Codex');
  assert.equal(updated.runState,'returned');
  assert.equal(updated.status,'doing');
  assert.equal(updated.blocked,'');
  assert.equal(updated.result,'初版');
  assert.deepEqual(await page.evaluate(()=>Object.keys(Board.runs)),[]);
  await page.setViewportSize({width:390,height:844});
  await act('assign');await select('assign-role','human');
  await agent.fill('测试人员');await confirm();
  await page.waitForFunction(()=>Board.editor.original.role==='human');
  assert.equal((await current()).status,'todo');
  assert.equal(await start.isVisible(),false);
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
  assert.match(await loc('#brief-text').inputValue(),/git show refs\/board\/guide:TASKS\.md/);
  await loc('#no').click();
  await fill('description','窗口草稿');
  const dir = join(parent,'worktree');
  git('worktree','add','-q',dir,'board/tasks');
  await writeFile(join(dir,'tasks.jsonl'),JSON.stringify({ ...read(), status:'doing', role:'ai', owner:'Codex',progress:'工程回归已完成 4 项' }) + '\n');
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
  assert.equal(read().progress,'工程回归已完成 4 项');
  assert.equal((await current()).owner,'Codex');
  assert.equal(git('rev-parse','HEAD'), initial);
  assert.equal(git('status','--porcelain'),'');
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  assert.equal(await page.locator('.task-card').count(),1);
  assert.match(await loc('.task-card').innerText(),/桌面已保存/);
  await act('task');
  assert.equal(await loc('[data-do=start-run]').isVisible(),false);
  assert.match(await loc('#task-progress').innerText(),/工程回归已完成 4 项/);
  await act('close'); await closed();
  assert.deepEqual(errors,[]);
});

test('负责人按项目、归档状态与责任方分组，清空名称后仍可按 AI 筛选', {timeout:45000}, async t=>{
  const { page, errors, loc, select, click, act, confirm, closed, synced, store } = await setup(t);
  for (const name of ['甲','乙','归档工程']) await store.update({type:'project.add',data:{name}});
  const rows = [[1,'ai','专用助手'],[1,'human','张三'],[1,'ai','旧助手'],[2,'ai','其他助手'],[3,'human','归档成员'],[1,'ai','']];
  for (const [projectId,role,owner] of rows) {
    await store.update({type:'task.add',projectId,data:{title:owner || '未命名 AI',role,owner}});
  }
  await store.update({type:'task.archive',id:3,version:1});
  await store.update({type:'project.archive',id:3,version:1});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await act('filter-toggle');
  const names = id => page.locator('#'+id+' option').evaluateAll(nodes=>nodes.map(el=>el.value));
  const role = loc('#role-filter');
  assert.ok((await names('role-filter')).includes('ai:其他助手'));
  assert.doesNotMatch(await role.textContent(),/旧助手|归档成员/);
  await loc('#project-select').selectOption('1');
  assert.deepEqual(await names('role-filter'),['','none','ai','ai:专用助手','human','human:张三']);
  await act('archive-filter');
  assert.deepEqual(await names('role-filter'),['','none','ai','ai:旧助手','human']);
  await act('archive-filter');
  await role.selectOption('ai:专用助手');
  assert.equal(await page.locator('.task-card').count(),1);
  await act('task');
  assert.deepEqual((await names('people')).sort(),['Antigravity','Claude','Codex','专用助手']);
  await select('role','human');
  assert.equal(await loc('#field-owner').inputValue(),'');
  assert.deepEqual(await names('people'),['张三']);
  await act('close'); await confirm(); await closed();
  await act('batch-start'); await click('#select-all'); await click('[data-op=edit]');
  await select('batch-role','human');
  assert.deepEqual(await names('batch-people'),['张三']);
  await select('batch-role','ai');
  assert.ok((await names('batch-people')).includes('专用助手'));
  await confirm(); await loc('[data-do=batch-start]').waitFor();
  assert.equal(await role.inputValue(),'');
  assert.doesNotMatch(await role.textContent(),/专用助手/);
  await role.selectOption('ai');
  assert.equal(await page.locator('.task-card').count(),2);
  assert.deepEqual(errors,[]);
});

test('每张卡片仅有一个无文字状态图标，多分支实时同步图标、筛选和全选范围', {timeout:45000}, async t=>{
  const {page,loc,button,act,store,synced,errors} = await setup(t);
  await store.update({type:'project.add',data:{name:'很长的工程名称用于检查小屏幕状态图标是否被挤出'}});
  for (const [i,data] of [
    {status:'todo'}, {status:'doing'}, {status:'review',branches:['main','test']},
    {status:'done'}, {status:'doing',blocked:'等待回复'}, {}, {}
  ].entries()) {
    await store.update({type:'task.add',projectId:1,data:{title:'任务 '+i,branches:['main'],...data}});
  }
  for (const [id,runState] of [[6,'running'],[7,'paused']]) {
    await store.update({type:'task.claim',id,version:1,data:{owner:'Codex'},runState});
  }
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const marks = id => page.locator(`.task-card[data-id="${id}"] .task-mark`);
  const state = id => marks(id).first().getAttribute('data-state');
  assert.deepEqual(await Promise.all([1,2,3,4,5,6,7].map(state)),
    ['todo','doing','review','done','blocked','unknown','paused']);
  const tip = loc('#mark-tip');
  await marks(5).hover(); await tip.waitFor();
  assert.equal(await tip.innerText(),'已阻塞');
  assert.ok(await loc('#task-preview').isHidden());
  await page.mouse.move(0,0); assert.ok(await tip.isHidden());
  const fits = async () => assert.ok(await page.locator('.task-card').evaluateAll(cards=>cards.every(card=>{
    const icons = card.querySelectorAll('svg.task-mark');
    const mark = icons[0];
    if (icons.length !== 1 || mark.textContent || !mark.getAttribute('aria-label')) return false;
    const box = mark.getBoundingClientRect();
    return box.width >= 14 && box.left >= card.querySelector('.card-project').getBoundingClientRect().right &&
      box.right <= card.querySelector('.priority').getBoundingClientRect().left && card.scrollWidth <= card.clientWidth + 1;
  })));
  await fits();
  await chooseAppearance(page,'dark');
  await page.setViewportSize({width:320,height:780});
  await fits();
  await button('按分支'); await act('batch-start'); await fits(); await act('batch-end');
  const {revision} = await store.read();
  const review = {id:'review',mode:'acceptance',queued:true,agent:'Codex'};
  const runs = {3:review,6:{id:'execution',mode:'execution',agent:'Codex'}};
  await page.route('**/api/revision',route=>route.fulfill({json:{revision,runs}}));
  const poll = () => page.evaluate(()=>Board.poll());
  await poll();
  assert.equal(await state(6),'executing');
  assert.equal(await marks(3).count(),2);
  const card = await loc('.task-card[data-id="3"]').elementHandle();
  await marks(3).first().hover(); await tip.waitFor();
  assert.equal(await tip.innerText(),'排队等待验收');
  for (const [expected,changes] of [['queued',{}],['inspecting',{queued:false}],['stopping',{stopping:true}]]) {
    Object.assign(review,changes);
    await poll();
    assert.deepEqual(await marks(3).evaluateAll(els=>els.map(el=>el.dataset.state)),[expected,expected]);
    await page.waitForFunction(()=>document.querySelector('#mark-tip:not([hidden])')?.textContent ===
      document.querySelector('.task-mark:hover')?.getAttribute('aria-label') && !!document.querySelector('.task-mark:hover'));
    assert.ok(await card.evaluate(el=>el.isConnected));
  }
  // The run ID and board revision stay fixed while the icon changes.
  await act('filter-toggle');
  const query = loc('#task-q'), mark = loc('#mark-filter');
  Object.assign(review,{queued:true,stopping:false});
  await poll();
  await query.fill('排队');
  assert.equal(await marks(3).count(),2);
  await act('batch-start'); await loc('#select-all').check();
  assert.equal(await loc('#selection-count').innerText(),'已选 1 项');
  review.queued = false; await poll();
  assert.equal(await marks(3).count(),0);
  assert.equal(await loc('#selection-count').innerText(),'已选 0 项');
  await query.fill('验收中');
  assert.equal(await marks(3).count(),2);
  await query.fill('');
  await mark.selectOption('stopping');
  assert.equal(await marks(3).count(),0);
  review.stopping = true; await poll();
  assert.equal(await marks(3).count(),2);
  Object.assign(review,{stopping:false,finishing:true}); await poll();
  assert.equal(await marks(3).count(),0);
  await mark.selectOption('saving');
  assert.equal(await marks(3).count(),2);
  if (await page.evaluate(()=>!!Board.selectFace && CSS.supports('selector(select:open)'))) {
    await mark.click();
    review.finishing = false;
    await poll();
    assert.ok(await mark.evaluate(el=>el.matches(':open')));
    assert.equal(await marks(3).count(),0);
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(errors,[]);
});

test('项目主题色保留，分支按名称区分颜色，跨项目、筛选、展开、预览与不同视图保持一致', {timeout:45000}, async t=>{
  const { page, loc, click, act, button, store, synced, path, errors } = await setup(t);
  await store.update({type:'project.add',data:{name:'甲工程',path}});
  await store.update({type:'project.add',data:{name:'乙工程'}});
  for (const [projectId, title, branches] of [
    [1,'联调',['main','feat/rtl']], [1,'单测',['feat/rtl']], [2,'对照',['main']], [1,'复核',['main']]
  ]) await store.update({type:'task.add',projectId,data:{title,branches,priority:'P1'}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const card = id => '.task-card[data-id="' + id + '"]';
  const color = selector => loc(selector).evaluate(el=>getComputedStyle(el).color);
  const colors = selector => Promise.all(['.card-project','.branch-name','.priority'].map(s=>color(selector+' '+s)));
  const first = await colors(card(1));
  const second = await colors(card(2));
  const other = await colors(card(3));
  assert.deepEqual(await colors(card(4)),first);
  assert.equal(first[0],second[0]);
  assert.notEqual(first[1],second[1]);
  assert.notEqual(first[0],other[0]);
  assert.equal(first[1],other[1]);
  assert.equal(first[2],other[2]);
  await loc(card(1)+' .card-head > .id').hover(); await loc('#task-preview').waitFor();
  assert.deepEqual(await colors('#task-preview'),first);
  assert.equal(await color('#task-preview .branch-name bdi'),second[1]);
  await loc('#project-select').selectOption('1');
  await act('filter-toggle');
  await loc('#task-q').fill('单测');
  await loc('.todo h2').dblclick();
  assert.deepEqual(await colors('.expanded '+card(2)),second);
  await click('.lane-toggle'); await loc('#task-q').fill('');
  await button('按分支');
  assert.deepEqual(await colors('.matrix '+card(1)),first);
  assert.equal(await color('.matrix [data-branch="main"] bdi'),first[1]);
  assert.equal(await color('.matrix [data-branch="feat/rtl"] bdi'),second[1]);
  await loc('#project-select').selectOption('0');
  assert.equal(await color('.matrix th .branch-name'),other[1]);
  await button('列表');
  const row = '.task-table tr:has([data-id="2"])';
  assert.equal(await color(row+' td:nth-child(2)'),first[0]);
  assert.equal(await color(row+' .branch-name'),second[1]);
  assert.equal(await color('.task-table tr:has([data-id="1"]) .branch-name'),first[1]);
  await click('.task-table [data-id="1"]');
  assert.equal(await color('#chosen-branches .mono:has-text("main")'),first[1]);
  assert.equal(await color('#chosen-branches .mono:has-text("feat/rtl")'),second[1]);
  await page.keyboard.press('Escape');
  await click('nav [data-view="git"]');
  assert.equal(await color('.git-table [data-branch="main"] bdi'),first[1]);
  assert.equal(await color('.git-table [data-branch="feat/rtl"] bdi'),second[1]);
  await click('.git-table [data-do=trees][data-branch="main"]');
  assert.equal(await color('.tree h3'),first[1]);
  assert.deepEqual(errors,[]);
});

test('浅色和深色下主线与开发分支明显异色，同一工程的十二个分支不重复用色', {timeout:45000}, async t=>{
  const { page, loc, click, store, synced, errors } = await setup(t);
  await store.update({type:'project.add',data:{name:'多分支工程'}});
  const branches = ['main','feat/rtl',...Array.from({length:10},(_,i)=>'topic/'+i)];
  await store.update({type:'task.add',projectId:1,data:{title:'对照分支',branches}});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await click('.task-card');
  const labels = page.locator('#chosen-branches .mono');
  assert.deepEqual(await labels.allTextContents(),branches);
  for (const colorScheme of ['light','dark']) {
    await page.emulateMedia({colorScheme});
    await loc('html[data-appearance='+colorScheme+']').waitFor();
    // Sample sRGB pixels so distinct CSS formulas that paint the same shade cannot pass.
    const palette = await labels.evaluateAll(els=>{
      const ctx = document.createElement('canvas').getContext('2d');
      els.forEach((el,i)=>{
        ctx.fillStyle = getComputedStyle(el).color;
        ctx.fillRect(i,0,1,1);
      });
      const bytes = ctx.getImageData(0,0,els.length,1).data;
      return els.map((_,i)=>Array.from(bytes.slice(i*4,i*4+3)));
    });
    assert.equal(new Set(palette.map(rgb=>rgb.join(','))).size,branches.length,colorScheme);
    const [main,feature] = palette;
    assert.ok(Math.hypot(...main.map((v,i)=>v-feature[i])) >= 40,`${colorScheme} main ${main} / feat/rtl ${feature}`);
  }
  assert.deepEqual(errors,[]);
});

test('自定义主题色只影响项目，旧分支颜色不参与显示，编辑和恢复继承后仍保留原值', {timeout:45000}, async t=>{
  const { page, loc, click, submit, closed, synced, select, fill, store, path, errors } = await setup(t);
  await store.update({type:'project.add',data:{name:'甲工程',path,
    overrides:[{scope:'branch',target:'main',color:'#174563'},
      {scope:'branch',target:'feat/rtl',color:'#336611',guide:'保留说明',verify:'make rtl',base:'main'}]}});
  await store.update({type:'project.add',data:{name:'乙工程'}});
  for (const [projectId,title,branches] of [[1,'主线',['main','feat/rtl']],[1,'联调',['feat/rtl']],[2,'对照',['main']],[2,'对照联调',['feat/rtl']]]) {
    await store.update({type:'task.add',projectId,data:{title,branches}});
  }
  const board = async () => { await click('nav [data-view=board]'); await page.mouse.move(0,0); };
  const edit = async () => { await click('nav [data-view=projects]'); await click('[data-do=edit-project][data-p="1"]'); };
  const scope = name => click('[data-scope="'+name+'"]');
  const branch = name => select('scope-target',name);
  const save = async () => { await submit(); await closed(); await synced(); };
  const color = selector => loc(selector).evaluate(el=>getComputedStyle(el).color);
  const projectColor = () => color('.task-card[data-id="1"] .card-project');
  const shade = id => color('.task-card[data-id="'+id+'"] .branch-name');
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const before = await Promise.all([projectColor(),shade(1),shade(2),shade(3)]);
  assert.notEqual(before[1],before[2]);
  assert.equal(before[1],before[3]);
  assert.equal(before[2],await shade(4));
  await edit();
  assert.equal(await loc('#color-field .color-picker').innerText(),'自动');
  await fill('color','#713859');
  await scope('branch'); await branch('main');
  assert.equal(await page.locator('#project-override input[type=color]').count(),0);
  assert.equal(await loc('#field-scope-target option:checked').innerText(),'main');
  assert.equal(await loc('#scope-reset').isVisible(),false);
  await fill('scope-verify','make test'); await click('#scope-reset');
  assert.equal(await loc('#field-scope-verify').inputValue(),'');
  await branch('feat/rtl');
  assert.match(await loc('#field-scope-target option:checked').innerText(),/已配置/);
  assert.equal(await loc('#field-scope-guide').inputValue(),'保留说明');
  await fill('scope-verify','make rtl test');
  await scope('worktree');
  await scope('branch'); await branch('main');
  assert.equal(await loc('#scope-reset').isVisible(),false);
  await save();
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  assert.equal(await projectColor(),'rgb(113, 56, 89)');
  assert.equal(await shade(1),before[1]);
  assert.equal(await shade(2),before[2]);
  assert.equal(await shade(3),before[3]);
  await loc('.task-card[data-id="1"] .card-head > .id').hover(); await loc('#task-preview').waitFor();
  assert.equal(await color('#task-preview .branch-name'),await shade(1));
  assert.equal(await color('#task-preview .branch-name bdi'),await shade(2));
  await edit(); await click('#color-field button');
  await scope('branch'); await branch('main');
  await page.setViewportSize({width:375,height:660});
  assert.ok(await loc('#panel .dialog-body').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await save(); await board();
  assert.deepEqual(await Promise.all([projectColor(),shade(1),shade(2),shade(3)]),before);
  const [p] = (await store.read()).projects;
  assert.deepEqual(p.overrides.map(row=>[row.target,row.color]),[['main','#174563'],['feat/rtl','#336611']]);
  const {base,guide,verify} = p.overrides[1];
  assert.deepEqual([base,guide,verify],['main','保留说明','make rtl test']);
  await click('nav [data-view=projects]'); await click('[data-do=new-project]');
  await fill('name','浅色工程'); await fill('color','#ffffff'); await save();
  const swatch = '.project-table [data-p="3"] [data-color]';
  assert.equal(await loc(swatch).getAttribute('data-color'),'#ffffff');
  assert.notEqual(await color(swatch),'rgb(255, 255, 255)');
  assert.deepEqual(errors,[]);
});

test('按卡片图标状态搜索和筛选，列表可独立筛选阶段，任务只从看板页头新建', {timeout:45000}, async t=>{
  const {page,loc,click,act,button,store,synced,errors} = await setup(t);
  await store.update({type:'project.add',data:{name:'状态筛选'}});
  for (const [status,title,extra] of [
    ['todo','清理已完成列表'], ['doing','编译接口'], ['review','发布接口'], ['review','检查日志'], ['done','构建接口'],
    ['doing','部署接口',{blocked:'等待回复'}], ['doing','整理日志',{role:'ai',owner:'Codex'}], ['review','维护文档']
  ]) await store.update({type:'task.add',projectId:1,data:{title,status,branches:['main'],...extra}});
  await store.update({type:'task.note',id:1,note:'曾进入 review 阶段，已退回'});
  await store.update({type:'task.return',id:8,version:1,note:'补充说明'});
  await store.update({type:'task.note',id:4,actor:'AI 验收 · Codex',note:'AI 验收待确认\n需要核实'});
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  await act('filter-toggle');
  const query = loc('#task-q'), mark = loc('#mark-filter');
  const cards = () => page.locator('.task-card').evaluateAll(nodes=>nodes.map(el=>el.dataset.id).sort());
  assert.match(await mark.getAttribute('aria-label'),/状态/);
  assert.equal(await mark.locator('option[value=""]').innerText(),'全部状态');
  const choices = await mark.locator('option').evaluateAll(nodes=>nodes.map(el=>el.value).sort());
  assert.deepEqual(choices,['','todo','doing','review','done','blocked','claimed','executing','queued',
    'inspecting','stopping','saving','paused','returned','uncertain','unknown'].sort());
  assert.equal(await page.locator('[data-do=add-task]').count(),1);
  assert.ok(await loc('.pagehead .primary[data-do=add-task]').isVisible());
  for (const [text,id] of [['已完成','5'],['进行中','2'],['review','3'],['AI 验收待确认','4'],
    ['已阻塞','6'],['claimed','7'],['已退回','8']]) {
    await query.fill(text);
    assert.deepEqual(await cards(),[id],text);
  }
  await query.fill('');
  await mark.selectOption('doing');
  assert.deepEqual(await cards(),['2']);
  await click('.pagehead [data-do=add-task]');
  assert.equal(await loc('#field-status').inputValue(),'todo');
  assert.match(await loc('label:has(#field-status)').innerText(),/阶段/);
  await page.keyboard.press('Escape');
  await loc('#panel').waitFor({state:'hidden'});
  await mark.selectOption('claimed');
  await query.fill('接口');
  assert.deepEqual(await cards(),[]);
  await query.fill('日志');
  await button('按分支');
  assert.equal(await mark.inputValue(),'claimed');
  assert.deepEqual(await cards(),['7']);
  assert.equal(await page.locator('[data-do=add-task]').count(),1);
  await button('批量管理'); await click('#select-all');
  assert.equal(await loc('#selection-count').innerText(),'已选 1 项');
  await button('列表');
  assert.equal(await mark.inputValue(),'claimed');
  assert.equal(await loc('.task-table .task-mark').getAttribute('data-state'),'claimed');
  const stage = loc('#status-filter');
  assert.equal(await stage.getAttribute('aria-label'),'阶段筛选');
  assert.deepEqual(await stage.locator('option').allTextContents(),['全部阶段','待处理','进行中','待验收','已完成']);
  assert.ok((await page.locator('.task-table thead th').allTextContents()).includes('阶段'));
  assert.equal(await page.locator('.task-table tbody tr').count(),1);
  await stage.selectOption('review');
  assert.equal(await page.locator('.task-table tbody tr').count(),0);
  assert.equal(await loc('#selection-count').innerText(),'已选 0 项');
  await stage.selectOption('');
  await button('按阶段');
  assert.deepEqual(await cards(),['7']);
  await click('#clear');
  assert.equal(await mark.inputValue(),'');
  assert.equal(await page.locator('.lane').count(),4);
  assert.deepEqual(await cards(),['1','2','3','4','5','6','7','8']);
  assert.deepEqual(errors,[]);
});

test('阶段列双击全宽平铺，筛选、悬浮、新建和全选只作用于当前列，支持还原', {timeout:45000}, async t=>{
  const {page,loc,click,act,button,store,synced,closed,errors} = await setup(t);
  await store.update({type:'project.add',data:{name:'分栏项目'}});
  for (let i=0;i<12;i++) {
    await store.update({type:'task.add',projectId:1,data:{
      title:'测试分栏任务 ' + i, status:i<9?'todo':i<11?'doing':'done', branches:['main'], description:'悬浮验证'
    }});
  }
  const before = await store.read();
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const lanes = page.locator('.kanban .lane');
  const cards = page.locator('.kanban .task-card');
  const laneWidth = async () => (await lanes.first().boundingBox()).width;
  const expand = name => loc('.lane.' + name + ' h2').dblclick();
  const escape = () => page.keyboard.press('Escape');
  const order = await page.locator('.todo .task-card').evaluateAll(nodes=>nodes.map(el=>el.dataset.id));
  const normalWidth = await laneWidth();
  await act('filter-toggle');
  await loc('#task-q').fill('分栏');
  await expand('todo');
  assert.equal(await lanes.count(),1);
  assert.equal(await laneWidth(),(await loc('#results').boundingBox()).width);
  assert.ok((await laneWidth())>3*normalWidth);
  assert.deepEqual(await cards.evaluateAll(nodes=>nodes.map(el=>el.dataset.id)),order);
  const a = await cards.first().boundingBox(), b = await cards.nth(1).boundingBox();
  assert.ok(b.x>a.x && b.y===a.y);
  await cards.first().locator('.card-head > .id').hover(); await loc('#task-preview').waitFor();
  assert.match(await loc('#task-preview').innerText(),/悬浮验证/);
  assert.deepEqual(await cards.nth(1).boundingBox(),b);
  await loc('#task-preview .card-title').click(); await loc('#field-title').waitFor();
  await escape(); await closed();
  assert.equal(await lanes.count(),1);
  await loc('#task-q').fill('不存在');
  assert.equal(await cards.count(),0);
  await button('返回');
  assert.equal(await loc('#task-q').inputValue(),'不存在');
  await loc('#task-q').fill('分栏');
  assert.equal(await lanes.count(),4);
  await loc('.lane.doing').dblclick({position:{x:3,y:130}});
  await act('refresh'); await synced();
  assert.equal(await lanes.count(),1);
  assert.equal(await cards.count(),2);
  await button('批量管理'); await click('#select-all');
  assert.equal(await loc('#selection-count').innerText(),'已选 2 项');
  await escape(); assert.equal(await lanes.count(),1);
  await escape(); assert.equal(await lanes.count(),4);
  assert.equal(await loc('#task-q').inputValue(),'分栏');
  await expand('review');
  assert.equal(await cards.count(),0);
  await button('新建任务');
  assert.equal(await loc('#field-status').inputValue(),'review');
  await escape(); await closed();
  await loc('.lane.review header').dblclick();
  assert.equal(await lanes.count(),4);
  await loc('.lane.done .lane-toggle').focus(); await page.keyboard.press('Enter');
  assert.equal(await cards.count(),1);
  await page.setViewportSize({width:375,height:720});
  assert.ok(await loc('.kanban').evaluate(el=>el.scrollWidth===el.clientWidth));
  await button('列表');
  assert.equal(await page.locator('.task-table tbody tr').count(),12);
  await button('按阶段');
  assert.equal(await lanes.count(),4);
  assert.deepEqual(await store.read(),before);
  assert.deepEqual(errors,[]);
});

test('任务、会话、全选、列表、项目和弹窗共用相同的勾选框和半选标记', {timeout:45000}, async t=>{
  const {page,loc,act,click,button,store,synced,tab,closed,errors} = await setup(t);
  await store.update({type:'project.add',data:{name:'勾选样式'}});
  for (const title of ['检查文档','检查报告','单独核对']) {
    await store.update({type:'task.add',projectId:1,data:{title,session:title==='单独核对'?'':'一起检查',
      branches:['main'],checks:[{text:'已核对',done:true}]}});
  }
  await page.reload(); await loc('.session-summary').waitFor(); await synced();
  const style = selector=>loc(selector).evaluate(el=>{
    const box = getComputedStyle(el), mark = getComputedStyle(el,'::before');
    return {size:[el.offsetWidth,el.offsetHeight],border:box.border,bg:box.backgroundColor,radius:box.borderRadius,
      glyph:mark.content==='none' ? null : [mark.width,mark.height,mark.backgroundColor,mark.maskImage]};
  });
  const all = '#select-all', group = '[data-select-session]', single = '.task-card[data-id="3"]';
  await act('session-toggle'); await act('batch-start');
  assert.doesNotMatch(await loc('.session-head').innerText(),/选择本组/);
  assert.match(await loc(group).getAttribute('aria-label'),/一起检查/);
  for (const width of [320,1024,1600,1366]) {
    await page.setViewportSize({width,height:800});
    const inset = async (container,selector)=>loc(container).evaluate((el,sel)=>{
      const card = el.getBoundingClientRect(), box = el.querySelector(sel).getBoundingClientRect();
      return [box.x-card.x,box.y-card.y];
    },selector);
    assert.deepEqual(await inset('.session-head',group),await inset(single,'.selection-box'));
    assert.ok(await loc('.session-head').evaluate(el=>el.scrollWidth<=el.clientWidth));
  }
  const empty = await style(all);
  assert.deepEqual(empty.size,[15,15]);
  assert.deepEqual(await style(group),empty);
  assert.deepEqual(await style(single+' .selection-box'),empty);
  await click('.session-body .task-card');
  assert.deepEqual(await style(group),await style(all));
  assert.deepEqual((await style(group)).glyph.slice(0,2),['9px','2px']);
  await loc(group).press('Space');
  assert.equal(await loc('.session-summary').getAttribute('aria-expanded'),'true');
  await click(single);
  for (const mode of ['light','dark']) {
    await chooseAppearance(page,mode);
    const checked = await style(all);
    assert.ok(checked.glyph && checked.glyph[3]!=='none');
    for (const selector of [group,single+' .selection-box','.session-body .selection-box']) {
      assert.deepEqual(await style(selector),checked);
    }
    const card = selector=>loc(selector).evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).border]);
    assert.deepEqual(await card('.session-summary'),await card(single));
  }
  const checked = await style(all);
  await button('按分支');
  assert.deepEqual(await style('.matrix .selection-box'),checked);
  await button('列表');
  assert.deepEqual(await style('.task-table .selection-box'),checked);
  await loc('.task-table .task-mark').hover(); await loc('#mark-tip').waitFor();
  assert.equal(await loc('#mark-tip').innerText(),'待处理');
  await act('batch-end'); await act('task'); await tab('delivery');
  assert.deepEqual(await style('#checks input[type=checkbox]'),checked);
  await act('close'); await closed();
  await button('项目管理'); await act('batch-start'); await loc(all).check();
  assert.deepEqual(await style('[data-select-project]'),checked);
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
  await act('filter-toggle');
  await loc('#task-q').fill('多分支');
  assert.equal(await count(),'已选 1 项');
  await loc('#task-q').fill('');
  assert.equal(await count(),'已选 1 项');
  await click('.task-table tr[data-id="3"] .task-name');
  assert.equal(await count(),'已选 2 项');
  await batch('edit');
  assert.ok(await loc('#question button[type=submit]').isDisabled());
  assert.match(await loc('label:has(#field-batch-status)').innerText(),/阶段/);
  await select('batch-status','doing'); await select('batch-priority','P1');
  await select('batch-role','ai'); await fill('batch-owner','Codex'); await fill('batch-due','2027-02-02');
  await fill('batch-model','custom/model'); await select('batch-effort','medium');
  await confirm(); await finished();
  const tasks = (await store.read()).tasks.sort((a,b)=>a.id-b.id);
  assert.ok([tasks[0],tasks[2]].every(t=>t.status==='doing' && t.priority==='P1' && t.owner==='Codex' && t.due==='2027-02-02'));
  assert.ok([tasks[0],tasks[2]].every(t=>t.model==='custom/model' && t.effort==='medium'));
  assert.equal(tasks[1].version,1);
  assert.match(git('show','board/tasks:tasks.jsonl'),/Codex/);
  await loc('#priority-filter').selectOption('P1');
  await act('batch-start'); await click('#select-all'); await batch('archive'); await confirm(); await finished();
  assert.equal((await store.read()).tasks.filter(t=>t.archived).length,2);
  await act('archive-filter'); await act('batch-start'); await click('#select-all');
  await batch('restore'); await confirm(); await finished();
  assert.equal((await store.read()).tasks.filter(t=>t.archived).length,0);
  await act('archive-filter'); await button('按阶段');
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
    await loc(card+' .card-head > .id').hover();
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
  await expected('卡片常显五项，悬停编号或用键盘聚焦卡片浮出任务详情，其他卡片保持原位',async()=>{
    await page.mouse.move(0,0);
    const fields = await loc(card).locator('.card-head > span, .card-title, .branch-name').allTextContents();
    assert.deepEqual(fields,['#001','测试 NoC','P1',title,'feat/rtl+1']);
    await hoverCard();
    const content = await preview.innerText();
    for (const value of [title,'feat/rtl\nmain','阶段','待处理','AI · Codex','确认旧版本与新版本的对照。','验收 0/2','读回提交','复核锁定']) {
      assert.ok(content.includes(value),value);
    }
    assert.equal(await preview.locator('demo').count(),0);
    assert.doesNotMatch(await text(card),/Codex|验收|确认旧版本/);
    await page.mouse.move(0,0);
    await preview.waitFor({state:'hidden'});
    await loc('.lane.todo .lane-toggle').focus();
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
  await expected('搜索、筛选、拖动变更阶段、跨分支移动',async()=>{
    await act('filter-toggle');
    await loc('#task-q').fill('无此内容');
    assert.equal(await page.locator(card).count(),0);
    await act('clear'); await loc('#branch-filter').selectOption('1:feat/rtl');
    await loc('#role-filter').selectOption('ai');
    assert.equal(await page.locator(card).count(),1);
    await act('clear');
    await hoverCard();
    await preview.locator('.card-title').dragTo(loc('[data-drop=doing]'));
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
    assert.match(await loc('[data-change-status="1"]').getAttribute('aria-label'),/阶段/);
    await loc('[data-change-status="1"]').selectOption('todo');
    await page.waitForFunction(()=>Board.task(1).status==='todo');
    await button('按阶段');
  });
  await expected('复制交接、接收远端 JSON、预览并回填',async()=>{
    await launch();
    assert.ok(await loc('[data-do=start-run]').isVisible());
    await act('handoff');
    await loc('#brief-text').waitFor();
    await loc('#brief-mode').selectOption('remote');
    const brief = await loc('#brief-text').inputValue();
    const json = JSON.parse(brief.slice(brief.lastIndexOf('\n{')));
    assert.equal(json.version,(await current()).version);
    assert.equal(json.task,1);
    await confirm(); await loc('#question').waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.querySelector('#panel > #toast:not([hidden])')?.textContent==='交接内容已复制');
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
    assert.equal(await page.locator('[data-do=add-task], [data-do=compare-add]').count(),0);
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
    await act('filter-toggle');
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
    await chooseAppearance(page,'dark');
    await act('new-project'); await fill('name','离线'); await submit(); await closed();
    await act('add-task'); await fill('title','离线任务'); await submit(); await closed();
    await page.reload(); await loc('.task-card').waitFor();
    assert.equal(await loc('html').getAttribute('data-appearance'),'dark');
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

test('会话整组执行经确认只启动一次，逐项交付后可另选模型批量验收', {timeout:75000}, async t=>{
  const script = String.raw`
    const fs = require('node:fs');
    const input = fs.readFileSync(0,'utf8');
    const data = JSON.parse(input.split('\n').find(line=>line.startsWith('{"project"')));
    const emit = row => console.log(JSON.stringify(row));
    const model = process.argv[process.argv.indexOf('--model') + 1];
    let report;
    if (data.tasks) {
      fs.appendFileSync('../development.jsonl', JSON.stringify([model,data.tasks.map(t=>t.id).sort()]) + '\n');
      report = {tasks:data.tasks.map(({id})=>({id,status:'review',result:'完成任务 ' + id,artifacts:id===1?'file.txt':''}))};
    } else {
      if (model !== 'gpt-6.2-sol') process.exit(2);
      const content = fs.readFileSync('file.txt','utf8').trim();
      emit({type:'item.completed',item:{type:'command_execution',exit_code:0,status:'completed'}});
      report = data.artifacts === 'file.txt' && content === 'base'
        ? {verdict:'pass',result:'file.txt 内容符合要求'}
        : {verdict:'uncertain',result:'缺少构建报告'};
    }
    emit({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(report)}});
    emit({type:'turn.completed'});
  `;
  const { page, loc, act, click, fill, select, confirm, errors, store, path, parent, synced } =
    await setup(t,{command:[process.execPath,'-e',script,'--']});
  await store.update({type:'project.add',data:{name:'联调工程',path,base:'main'}});
  const titles = ['核对 file.txt','核对构建报告'];
  for (const title of titles) await store.update({type:'task.add',projectId:1,
    data:{title,session:'演示构建',branches:['main']}});
  await linkProject(store,1,{init:true});
  await page.reload(); await synced();
  const summary = loc('.session-summary');
  await summary.waitFor();
  assert.equal(await summary.getAttribute('aria-expanded'),'false');
  assert.match(await summary.innerText(),/演示构建/);
  assert.equal(await page.locator('.lane.todo .session-summary').count(),1);
  await summary.click();
  assert.equal(await summary.getAttribute('aria-expanded'),'true');
  assert.deepEqual((await page.locator('.session-body .card-title').allTextContents()).sort(),[...titles].sort());
  await act('session-run');
  await loc('#session-plan .run-plan').waitFor({timeout:15000});
  assert.match(await loc('#session-plan').innerText(),/联调工程[\s\S]*main/);
  assert.deepEqual((await page.locator('[data-session-task] strong').allTextContents()).sort(),[...titles].sort());
  assert.ok((await store.read()).tasks.every(row=>row.status==='todo'));
  await loc('#session-models option[value="custom/model"]').waitFor({state:'attached'});
  await fill('session-model','custom/model'); await select('session-effort','medium');
  const started = page.waitForResponse(r=>r.url().endsWith('/api/run/session-start'),{timeout:15000});
  await confirm();
  const active = Object.values((await (await started).json()).runs);
  assert.equal(active.length,2);
  assert.ok(active[0].sessionRunId && active[0].sessionRunId===active[1].sessionRunId);
  await loc('[data-do=session-review]').waitFor({timeout:20000});
  assert.equal(await page.locator('.lane.review .session-summary').count(),1);
  assert.equal(await page.locator('.lane.todo .session-summary').count(),0);
  assert.equal((await readFile(join(parent,'development.jsonl'),'utf8')).trim(),'["custom/model",[1,2]]');
  assert.deepEqual((await store.read()).tasks.map(row=>[row.status,row.result]),[['review','完成任务 1'],['review','完成任务 2']]);
  assert.deepEqual(await page.locator('.session-body .member-phase').allTextContents(),['待验收','待验收']);

  await act('session-review');
  await loc('[data-review-ready]').waitFor({timeout:20000});
  assert.deepEqual((await page.locator('[data-review-state=ready] strong').allTextContents()).sort(),[...titles].sort());
  await loc('#review-settings input').check();
  await loc('#review-models option[value="gpt-6.2-sol"]').waitFor({state:'attached'});
  await fill('review-model','gpt-6.2-sol'); await select('review-effort','high');
  const reviewing = page.waitForResponse(r=>r.url().endsWith('/api/run/batch'),{timeout:15000});
  await confirm();
  const runs = Object.values((await (await reviewing).json()).runs);
  assert.equal(runs.length,2);
  assert.ok(runs.every(r=>r.model==='gpt-6.2-sol' && r.effort==='high'));
  await loc('.session-summary [data-state=inspecting]').waitFor();
  assert.ok(await loc('#results > .kanban:only-child').isVisible());
  await loc('.session-body [data-live-mark]').waitFor({state:'hidden',timeout:25000});
  const state = await store.read();
  assert.deepEqual(state.tasks.map(row=>row.status),['done','review']);
  assert.equal(await page.locator('.lane.review .session-summary').count(),1);
  assert.ok(state.tasks.every(row=>row.session==='演示构建' && row.model==='custom/model' && row.effort==='medium'));
  await click('.session-body .task-card[data-id="2"]');
  assert.match(await loc('.acceptance-result').innerText(),/待确认[\s\S]*缺少构建报告/);
  assert.ok(await loc('[data-do=approve]').isVisible());
  assert.deepEqual(errors,[]);
});

test('工程任务编号用于卡片、排序、搜索及交接，跨工程同号仍定位各自的任务', {timeout:60000}, async t=>{
  const {page,loc,act,button,click,closed,synced,errors,store,path,git,parent} = await setup(t);
  const second = await scratch(t);
  second.git('commit','--allow-empty','-qm','Initial revision');
  // The first task has desktop ID 1. Its neighbour, not that task, is #001.
  git('switch','-q','--orphan','board/tasks');
  const rows = [{id:27,title:'甲的稀疏编号'},{id:1,title:'甲的首项'}];
  await writeFile(join(path,'tasks.jsonl'),rows.map(row=>JSON.stringify({...row,status:'todo'})).join('\n')+'\n');
  git('add','tasks.jsonl');
  git('commit','-qm','Initial tasks');
  git('switch','-q','main');
  await store.update({type:'project.add',data:{name:'甲工程',path}});
  await linkProject(store,1);
  await store.update({type:'project.add',data:{name:'乙工程',path:second.path}});
  await store.update({type:'task.add',projectId:2,data:{title:'乙的首项'}});
  await linkProject(store,2,{init:true});
  await store.update({type:'project.add',data:{name:'仅桌面'}});
  await store.update({type:'task.add',projectId:3,data:{title:'未接入任务'}});
  assert.deepEqual((await store.read()).tasks.map(t=>[t.id,t.repoId]),[[1,27],[2,1],[3,1],[4,undefined]]);
  await page.reload(); await loc('.task-card').waitFor(); await synced();
  const card = id => '.task-card[data-id="'+id+'"]';
  for (const [id,label] of [[1,'#027'],[2,'#001'],[3,'#001'],[4,'#004']]) {
    assert.equal(await loc(card(id)+' .id').innerText(),label);
  }
  await act('filter-toggle');
  await loc('#task-q').fill('甲工程 #1');
  assert.deepEqual(await page.locator('.task-card .card-title').allTextContents(),['甲的首项']);
  await loc('#task-q').fill('#001');
  assert.deepEqual((await page.locator('.task-card .card-title').allTextContents()).sort(),['乙的首项','甲的首项']);
  await click(card(2));
  assert.equal(await loc('#field-title').inputValue(),'甲的首项');
  assert.equal(new URL(page.url()).hash,'#task-2');
  const heading = await loc('#dialog-title').innerText();
  assert.match(heading,/甲工程/);
  assert.deepEqual(heading.match(/#\d+/g),['#001']);
  assert.doesNotMatch(heading,/工程任务\s*1/);
  await act('handoff');
  const brief = () => loc('#brief-text').inputValue();
  assert.match(await brief(),/#001[^\n]*甲的首项[\s\S]*board\/tasks:tasks\.jsonl.*id=1/);
  await loc('#brief-mode').selectOption('local');
  assert.match(await brief(),/ show 2\b[\s\S]* take 2\b/);
  await loc('#brief-mode').selectOption('remote');
  const raw = await brief(), reply = JSON.parse(raw.slice(raw.lastIndexOf('\n{')));
  assert.deepEqual([reply.task,reply.project],[2,1]);
  await click('#no'); await page.keyboard.press('Escape'); await closed();
  await loc('#task-q').fill('');
  await click('[data-mode=list]'); await click('[data-by=id]');
  assert.deepEqual(await page.locator('.task-table tbody td:first-child button').allTextContents(),
    ['#027','#004','#001','#001']);
  await button('协作记录');
  await act('filter-toggle');
  await loc('#log-q').fill('#001');
  const links = page.locator('.event [data-do=task]');
  assert.deepEqual((await links.evaluateAll(items=>items.map(item=>item.dataset.id))).sort(),['2','3']);
  assert.ok((await links.allTextContents()).every(text=>text.includes('#001')));
  await click('.event [data-id="3"]');
  assert.equal(await loc('#field-title').inputValue(),'乙的首项');
  assert.match(await loc('#dialog-title').innerText(),/乙工程/);
  await page.keyboard.press('Escape'); await closed();
  await loc('#log-q').fill('');
  const download = page.waitForEvent('download');
  await act('report');
  const file = join(parent,'report.md');
  await (await download).saveAs(file);
  const report = await readFile(file,'utf8');
  assert.match(report,/#027[^\n]*甲的稀疏编号/);
  assert.match(report,/#001[^\n]*甲的首项/);
  assert.match(report,/#001[^\n]*乙的首项/);
  assert.deepEqual(errors,[]);
});
