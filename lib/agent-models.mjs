import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import core from '../web/model.js';
import { installedAgents, queryModels } from './agent-worker.mjs';
import { profiles, remote } from './connections.mjs';
import { localPath } from './git.mjs';
import { ROOT, replaceFile } from './store.mjs';

const { ensure, project, validModel, validEffort, agyLevel } = core;
const worker = await readFile(join(ROOT,'lib','agent-worker.mjs'),'utf8');
const ttl = 15 * 60 * 1000;

export function modelCode(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64');
  return worker + `
const input = JSON.parse(Buffer.from('${data}', 'base64').toString('utf8'));
try {
  requireRun(input.machine && hostname() === input.machine, '执行主机不匹配，请重新验证 SSH 连接');
  const result = input.toolsOnly ? await installedAgents(input) : await queryModels(input);
  console.log('BOARD_REPLY=' + JSON.stringify({ result }));
} catch (error) { console.log('BOARD_REPLY=' + JSON.stringify({error:error.message,status:error.status})); }
`;
}

function probe(connection, input) {
  return connection ? remote(connection, input, modelCode) : queryModels(input);
}

// Derive every destination and excluded checkout from the saved projects.
// The browser cannot supply a host, executable, path or probe command.
async function projectSites(store, projectIds, agent) {
  ensure(Array.isArray(projectIds) && projectIds.length && projectIds.every(Number.isSafeInteger), '请选择项目');
  const state = await store.read();
  const projects = [...new Set(projectIds)].map(id => project(state,id));
  const connections = projects.some(p => p.host) ? await profiles(store) : [];
  const sites = new Map();
  for (const p of projects) {
    ensure(!p.archived, '请先恢复项目');
    const connection = p.host ? connections.find(c => c.name === p.host) : null;
    ensure(!p.host || connection?.machine, '请先在项目管理中验证 SSH 连接');
    const identity = connection ? [connection.machine,connection.target,connection.fallback] : [hostname(),homedir()];
    const key = createHash('sha256').update(JSON.stringify([agent,identity])).digest('hex');
    if (!sites.has(key)) sites.set(key,{ key, connection, roots:[], host:p.host || '本机' });
    if (p.path) sites.get(key).roots.push(connection ? p.path : localPath(p.path));
  }
  return [...sites.values()];
}

function detectTools(connection, input) {
  return connection ? remote(connection, { ...input, toolsOnly:true }, modelCode) : installedAgents(input);
}

export function createToolCatalog(store, { detect = detectTools } = {}) {
  const pending = new Map();
  return async ({ projectIds }) => {
    const sites = await projectSites(store,projectIds);
    // Keep probes short-lived so a new installation appears on the next open.
    const results = await Promise.all(sites.map(async ({key,connection,roots,host}) => {
      const request = JSON.stringify([key,roots.sort()]);
      try {
        if (!pending.has(request)) {
          pending.set(request, Promise.resolve().then(() => detect(connection,{roots}))
            .finally(() => pending.delete(request)));
        }
        const found = await pending.get(request);
        ensure(Array.isArray(found), '无法识别主机上的 AI 工具');
        return { agents:core.AI_TOOLS.filter(name => found.includes(name)) };
      } catch (error) {
        return { error:host + ' · ' + String(error.message).slice(0,200), agents:[] };
      }
    }));
    const agents = core.AI_TOOLS.filter(name => results.every(r => r.agents.includes(name)));
    return { agents, error:results.map(r => r.error).filter(Boolean).join('\n'), hosts:sites.length };
  };
}

// Store only the IDs, levels and default marker, never the tools' raw replies.
export function normalizeModels(agent, rows) {
  ensure(Array.isArray(rows) && rows.length && rows.length <= 2048, '未获取到有效模型');
  const unique = new Map(), families = new Map();
  for (const row of rows) {
    ensure(validModel(row?.id) && Array.isArray(row.efforts) && row.efforts.length <= 64 &&
      row.efforts.every(validEffort), '模型目录格式无效');
    const id = row.id;
    unique.set(id, { id, efforts:[...new Set(row.efforts)], isDefault:row.isDefault === true });
    const level = agent === 'Antigravity' && agyLevel(id);
    if (level) {
      const family = id.slice(0,-level.length);
      if (!families.has(family)) families.set(family, new Set());
      families.get(family).add(level);
    }
  }
  for (const [family, levels] of families) {
    const choices = Object.keys(core.EFFORT).filter(level => levels.has(level));
    for (const level of levels) unique.get(family + level).efforts = choices;
  }
  if (agent === 'Claude') unique.delete('default');
  ensure(unique.size, '未获取到有效模型');
  const models = [...unique.values()];
  const defaults = rows.find(row => row.isDefault === true)?.efforts;
  return { models, defaultEfforts:defaults ? [...new Set(defaults)] : [...new Set(models.flatMap(m => m.efforts))] };
}

function commonChoices(entries) {
  if (entries.some(item => !item)) return { models:[], defaultEfforts:[] };
  const [first, ...others] = entries;
  const maps = others.map(entry => new Map(entry.models.map(m => [m.id, m.efforts])));
  const models = first.models.filter(m => maps.every(map => map.has(m.id))).map(({id,efforts}) => ({
    id, efforts:efforts.filter(level => maps.every(map => map.get(id).includes(level)))
  }));
  const defaultEfforts = first.defaultEfforts.filter(level => others.every(e => e.defaultEfforts.includes(level)));
  return { models, defaultEfforts };
}

export function createModelCatalog(store, { discover = probe, now = Date.now } = {}) {
  const file = join(store.dir,'agent-models.json');
  const pending = new Map(), failures = new Map();
  async function readCache() {
    try {
      const cache = JSON.parse(await readFile(file,'utf8'));
      return cache && typeof cache === 'object' && !Array.isArray(cache) ? cache : {};
    } catch { return {}; }
  }
  function usable(entry) {
    return Number.isFinite(entry?.at) && Array.isArray(entry.defaultEfforts) && entry.defaultEfforts.every(validEffort)
      && Array.isArray(entry.models) && entry.models.length && entry.models.every(row =>
        validModel(row?.id) && Array.isArray(row.efforts) && row.efforts.every(validEffort));
  }
  async function refresh(site, agent, previous) {
    const { key, connection, roots } = site;
    try {
      const rows = await discover(connection, { agent, roots });
      const entry = { ...normalizeModels(agent,rows), at:now() };
      await store.exclusive(async () => {
        const cache = await readCache();
        cache[key] = entry;
        await replaceFile(file,JSON.stringify(cache));
      });
      failures.delete(key);
      return {entry};
    } catch (error) {
      const failure = { error:String(error.message).slice(0,200), retry:now() + 60000 };
      failures.set(key,failure);
      return { entry:previous, ...failure };
    }
  }
  return async ({ projectIds, agent, mode = 'auto' }) => {
    ensure(core.AI_TOOLS.includes(agent), '请选择有效的 AI 工具');
    ensure(['cache','auto','refresh'].includes(mode), '刷新方式无效');
    const sites = await projectSites(store,projectIds,agent);
    const cache = await readCache();
    const results = await Promise.all(sites.map(async site => {
      const {key,host} = site;
      const entry = usable(cache[key]) ? cache[key] : null;
      const failure = failures.get(key);
      if (mode !== 'refresh') {
        if (failure?.retry > now()) return {host,entry,...failure};
        if (!failure && entry && now()-entry.at < ttl) return {host,entry};
        if (mode === 'cache') return {host,entry,due:true};
      }
      if (!pending.has(key)) pending.set(key,refresh(site, agent, entry).finally(() => pending.delete(key)));
      return {host,...await pending.get(key)};
    }));
    const entries = results.map(row => row.entry);
    const errors = results.filter(r => r.error).map(r => r.host + ' · ' + r.error);
    const updated = Math.min(...entries.map(e => e?.at || 0));
    const nextCheck = errors.length ? Math.min(...results.filter(r => r.error).map(r => r.retry)) : updated + ttl;
    return { ...commonChoices(entries), due:results.some(r => r.due), error:errors.join('\n'),
      updated, refreshIn:Math.max(0,nextCheck-now()), hosts:sites.length };
  };
}
