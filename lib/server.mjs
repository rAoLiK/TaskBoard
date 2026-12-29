import http from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Store, ROOT } from './store.mjs';
import { syncTasks, linkProject } from './task-sync.mjs';
import { makePortable } from './portable.mjs';
import { createRunner, REVIEW_CONCURRENCY } from './agents.mjs';
import { createModelCatalog, createToolCatalog } from './agent-models.mjs';
import { createBranch, portablePath, localPath } from './git.mjs';
import { snapshots as readGit, comparison, commitHistory, profiles, configure, discover } from './connections.mjs';
import core from '../web/model.js';

const { ensure, BoardError, MAX_BYTES, project } = core;
export const HOST = '127.0.0.1';
export const DEFAULT_PORT = 4178;
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const assets = new Set(['/index.html', '/web/style.css', '/web/model.js', '/web/handoff.js',
  '/web/api.js', '/web/views.js', '/web/sessions.js', '/web/history.js', '/web/history.css', '/web/dialogs.js', '/web/app.js']);
const secret = () => randomBytes(24).toString('hex');
const fileIdentity = createHash('sha256').update(pathToFileURL(join(ROOT,'index.html')).href.toLowerCase()).digest('hex');

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function body(req) {
  ensure(req.headers['content-type']?.split(';')[0] === 'application/json', '只支持 JSON', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    ensure(size <= MAX_BYTES + 65536, '上传文件过大', 413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    ensure(data && typeof data === 'object' && !Array.isArray(data), '无效请求');
    return data;
  } catch { throw new BoardError('请求格式无效'); }
}

async function siblings() {
  const parent = resolve(ROOT, '..');
  const folders = (await readdir(parent, { withFileTypes: true }))
    .filter(e => e.isDirectory() && !e.name.startsWith('.'));
  const result = [];
  for (const dir of folders) {
    const full = join(parent, dir.name);
    try {
      await stat(join(full, '.git'));
      result.push({ name: dir.name, path: portablePath(full) });
    } catch { /* skip plain directories */ }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

async function mutate(store, action, runner) {
  ensure(action.type !== 'session.run', '整组执行须先确认工作树');
  ensure(action.type !== 'git.branch', '请使用分支创建入口');
  ensure(!Object.hasOwn(action,'runState'), '执行状态由看板服务维护');
  if (['project.add', 'project.edit'].includes(action.type) && action.data?.path && !action.data.host) {
    ensure(typeof action.data.path === 'string', '项目路径须为文本');
    action.data.path = portablePath(localPath(action.data.path.trim()));
  }
  return store.update(() => {
    runner.guard(action);
    return action;
  });
}

async function newBranch(store, input, runner) {
  const action = { ...input, type: 'git.branch', actor: '人工', note: '' };
  let created;
  try {
    return await store.update(async state => {
      runner.guard(action);
      // Validate task and project versions before the only Git write.
      core.apply(state, action);
      created = await createBranch(project(state, input.projectId), input);
      return action;
    });
  } catch (error) {
    if (created) throw new BoardError('Git 已建立分支 ' + created.name + '，但关联任务失败。刷新后请手工关联。' + error.message, 500);
    throw error;
  }
}

export function createApp(store = new Store(), { onStop, admin = secret(), instance = secret(), agentOptions, catalogOptions } = {}) {
  const token = secret();
  const runner = createRunner(store, agentOptions);
  const models = createModelCatalog(store, catalogOptions);
  const tools = createToolCatalog(store, catalogOptions);
  let snapshots;
  let cachedRevision;
  async function snapshot(force) {
    const state = await store.read();
    const key = JSON.stringify(state.projects.map(p => [p.id, p.version, p.host, p.path, p.base, p.archived]));
    const valid = snapshots && cachedRevision === key;
    if (valid && (snapshots.pending || (!force && Date.now() - snapshots.at < 20000))) return snapshots.value;
    cachedRevision = key;
    const slot = snapshots = { pending: true, at: Date.now() };
    slot.value = Promise.all([readGit(store, state.projects), syncTasks(store)])
      .then(([repos, tasks]) => ({ repos, sources: tasks.sources, revision: tasks.state.revision, time: new Date().toISOString() }))
      .catch(error => { if (snapshots === slot) snapshots = null; throw error; })
      .finally(() => { slot.pending = false; });
    return slot.value;
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    try {
      const expected = HOST + ':' + server.address().port;
      ensure(req.headers.host === expected, '仅允许本机访问', 403);
      if (req.method === 'GET' && req.url === '/api/ping' && req.headers.origin === 'null') {
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Access-Control-Allow-Origin', 'null');
        return json(res, { service: 'engineering-board', fileIdentity });
      }
      const origin = 'http://' + expected;
      ensure(!req.headers.origin || req.headers.origin === origin, '来源不匹配', 403);
      ensure(!req.headers['sec-fetch-site'] || ['same-origin','none'].includes(req.headers['sec-fetch-site'])
        || (req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate'), '请直接打开本机看板', 403);
      const url = new URL(req.url, origin);
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      const params = url.searchParams;
      if (req.method === 'GET') {
        if (assets.has(path)) {
          const content = await readFile(join(ROOT, path.slice(1)));
          res.writeHead(200, { 'Content-Type': types[extname(path)] + '; charset=utf-8' });
          res.end(content);
          return;
        }
        if (path === '/favicon.ico') { res.writeHead(204); res.end(); return; }
        if (path === '/api/health') return json(res, { service: 'engineering-board', instance });
        if (path === '/api/state') return json(res, {
          state: await store.read(), token, root: resolve(ROOT), dataDir: store.dir, cli: join(ROOT, 'board.mjs'),
          defaultData: store.dir === join(ROOT, 'data'), profiles: await profiles(store), runs: runner.list(),
          reviewConcurrency: REVIEW_CONCURRENCY, taskSessions: true
        });
        ensure(req.headers['x-board-token'] === token, '服务已重启，请刷新页面', 403);
        if (path === '/api/revision') return json(res, { revision: (await store.read()).revision, runs: runner.list() });
        if (path === '/api/portable') {
          const archive = await makePortable(store, params.get('connections') === 'yes');
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment; filename="engineering-board.zip"',
            'Content-Length': archive.length
          });
          res.end(archive);
          return;
        }
        if (path === '/api/git') return json(res, await snapshot(params.has('refresh')));
        if (path === '/api/cache') return json(res, { repos: await readGit(store, (await store.read()).projects, { cachedOnly: true }) });
        if (path === '/api/siblings') return json(res, { folders: params.get('host') ?
          await discover(store, params.get('host'), params.get('path')) : await siblings() });
        if (path === '/api/compare' || path === '/api/history') {
          const p = project(await store.read(), Number(params.get('p')));
          ensure(!p.archived, '请先恢复项目');
          if (path === '/api/history') return json(res, await commitHistory(store, p, {
            branch: params.get('branch') || '', local: params.get('local') === '1',
            offset: Number(params.get('offset')), snapshot: params.get('snapshot') || '', commit: params.get('commit') || ''
          }));
          return json(res, await comparison(store, p, params.get('target'), params.get('base')));
        }
      } else if (req.method === 'POST') {
        if (path === '/api/stop') {
          ensure(onStop && req.headers['x-board-admin'] === admin, '请用停止脚本关闭服务', 403);
          json(res, { ok: true });
          setImmediate(onStop);
          return;
        }
        ensure(req.headers['x-board-token'] === token, '服务已重启，请刷新页面', 403);
        if (path === '/api/agent/tools') return json(res, await tools(await body(req)));
        if (path === '/api/agent/models') return json(res, await models(await body(req)));
        if (path === '/api/run/plan') return json(res, await runner.prepare(await body(req)));
        if (path === '/api/run/session-plan') return json(res, await runner.prepareSession(await body(req)));
        if (path === '/api/run/session-start') {
          const started = await runner.startSession(await body(req));
          snapshots = null;
          return json(res, started, 202);
        }
        if (path === '/api/run/start') {
          const started = await runner.start(await body(req));
          snapshots = null;
          return json(res, started, 202);
        }
        if (path === '/api/run/batch') {
          const batch = await runner.startBatch(await body(req));
          snapshots = null;
          return json(res, batch, 202);
        }
        if (path === '/api/run/stop') return json(res, runner.stop(await body(req)));
        if (path === '/api/action') {
          const action = await body(req);
          const state = await mutate(store, action, runner);
          if (['project.batch','project.delete','task.batch','task.delete'].includes(action.type)) snapshots = null;
          return json(res, { state });
        }
        if (path === '/api/link') {
          const input = await body(req);
          runner.guard({ type: 'project.link', id: input.id });
          ensure(Number.isSafeInteger(input.version), '请核对项目版本');
          const state = await linkProject(store, input.id, { init: input.init === true, version: input.version });
          snapshots = null;
          return json(res, { state });
        }
        if (path === '/api/connection') {
          const input = await body(req);
          runner.guard({ type: 'connection', name: input.name });
          const result = await configure(store, input, input.remove === true);
          snapshots = null;
          return json(res, result);
        }
        if (path === '/api/branch') {
          const state = await newBranch(store, await body(req), runner);
          snapshots = null;
          return json(res, { state });
        }
      }
      throw new BoardError('未找到资源', 404);
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      const message = error instanceof BoardError ? error.message :
        error.code === 'EACCES' ? '无权访问该目录' :
        error.code === 'ENOSPC' ? '磁盘空间不足，未能保存' : '本地服务错误，请检查文件和目录权限';
      if (!(error instanceof BoardError)) console.error(error);
      json(res, { error: message }, error.status || 500);
    }
  });
  server.requestTimeout = 30000;
  server.once('close', runner.close);
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 3000;
  return server;
}

export function listen(server, port) {
  return new Promise((ok, fail) => {
    function cleanup() {
      server.off('error', error);
      server.off('listening', ready);
    }
    function error(e) { cleanup(); fail(e); }
    function ready() { cleanup(); ok('http://' + HOST + ':' + server.address().port); }
    server.once('error', error);
    server.once('listening', ready);
    server.listen(port, HOST);
  });
}
