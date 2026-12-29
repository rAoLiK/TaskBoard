/* Shared by the local service, CLI and the offline HTML page. No I/O. */
(function (root, factory) {
  'use strict';
  const core = factory();
  if (typeof module === 'object' && module.exports) module.exports = core;
  else root.BoardCore = core;
})(globalThis, function () {
  'use strict';
  const STATUS = { todo: '待处理', doing: '进行中', review: '待验收', done: '已完成' };
  const ROLE = { none: '未分配', ai: 'AI', human: '人工' };
  const AGENTS = new Map([['codex','Codex'], ['claude','Claude'], ['claude code','Claude'],
    ['antigravity','Antigravity'], ['agy','Antigravity'], ['pi','Pi']]);
  const AI_TOOLS = [...new Set(AGENTS.values())];
  const REVIEWERS = ['Codex','Claude','Pi'];
  const agentName = (name = '') => AGENTS.get(name.trim().toLowerCase() || 'codex');
  // Labels only. Installed tools determine the available choices. Validation of
  // saved tasks must also work offline and after a model has been retired.
  const EFFORT = { none:'关闭', off:'关闭', minimal:'最低', low:'低', medium:'中', high:'高', xhigh:'超高',
    max:'最高', ultra:'极限', persistent:'持续' };
  const validModel = value => typeof value === 'string' && value.length <= 140 && /^[a-z0-9][a-z0-9._:/-]*(?:\[1m\])?$/i.test(value);
  const validEffort = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
  function agyLevel(id) {
    const level = id.slice(id.lastIndexOf('-') + 1);
    return id.includes('-') && Object.hasOwn(EFFORT,level) ? level : '';
  }
  const PRIORITY = ['P0', 'P1', 'P2', 'P3'];
  const FORMAT = 'engineering-board';
  const MAX_BYTES = 32 * 1024 * 1024;
  const FIELDS = {
    title: '标题', status: '阶段', priority: '优先级', role: '负责人', owner: '负责人',
    model: '模型', effort: '思考等级', session: '会话',
    branches: '关联分支', due: '截止日', description: '任务说明', checks: '验收项',
    progress: '执行进度', result: '交付结果', commits: '提交', artifacts: '产物', blocked: '阻塞原因'
  };
  class BoardError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.name = 'BoardError';
      this.status = status;
    }
  }
  function ensure(ok, message, status = 400) {
    if (!ok) throw new BoardError(message, status);
  }
  function object(data, label = '数据') {
    ensure(data && typeof data === 'object' && !Array.isArray(data), label + '格式错误');
    return data;
  }
  function clean(value, max, label, required = false, lines = false) {
    ensure(typeof value === 'string', label + '须为文本');
    const text = value.replace(/\r\n?/g, '\n').trim();
    ensure(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) && (lines || !/[\n\t]/.test(text)), label + '含有无效字符');
    ensure(!required || text.length, '请填写' + label);
    ensure(text.length <= max, label + '不能超过 ' + max + ' 个字符');
    return text;
  }
  function number(value, zero = false) {
    ensure(Number.isSafeInteger(value) && value >= (zero ? 0 : 1) && value < Number.MAX_SAFE_INTEGER, '编号或版本无效');
    return value;
  }
  function date(value, full = false) {
    if (!full && value === '') return '';
    ensure(typeof value === 'string' && (full ? /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/ : /^\d{4}-\d\d-\d\d$/).test(value)
      && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value), '日期无效');
    return value;
  }
  function list(value, limit, label, transform) {
    ensure(Array.isArray(value) && value.length <= limit, label + '格式不正确或超出 ' + limit + ' 项');
    return value.map(transform);
  }
  function choice(value, options, label) {
    ensure(options.includes(value), label + '无效');
    return value;
  }
  function ref(value) {
    const name = clean(value, 512, '分支名', true);
    ensure(!/[\s~^:?*[\x5c]/.test(name) && !name.includes('..') && !name.includes('@{')
      && !name.endsWith('.') && name !== '@' && name !== 'HEAD' && !name.startsWith('-')
      && name.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock')),
    '分支名不合法，请检查空格和特殊字符');
    return name;
  }
  function unique(values) { return [...new Set(values)]; }
  // Git prints Windows paths with forward slashes. Keep POSIX names case-sensitive.
  function treeKey(path) {
    if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) return path.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
    return path.replace(/\/+$/,'') || (path ? '/' : '');
  }
  function themeColor(value = '') {
    ensure(typeof value === 'string' && (!value || /^#[0-9a-f]{6}$/i.test(value)), '主题色须为六位十六进制颜色');
    return value.toLowerCase();
  }
  const hasSettings = row => row.base || row.guide || row.verify;
  function projectOverrides(rows) {
    const seen = new Set();
    return list(rows, 256, '分支或工作树设置', row => {
      object(row, '独立设置');
      const scope = choice(row.scope, ['branch','worktree'], '配置范围');
      const target = scope === 'branch' ? ref(row.target) : clean(row.target, 4096, '工作树路径', true);
      if (scope === 'branch') ensure(target !== 'board/tasks', '不能配置任务分支');
      else ensure(/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(target) && !treeKey(target).split('/').some(s => s === '.' || s === '..'),
        '请使用完整的工作树绝对路径');
      const key = scope + ':' + (scope === 'branch' ? target : treeKey(target));
      ensure(!seen.has(key), '同一分支或工作树的设置不能重复');
      seen.add(key);
      const guide = clean(row.guide ?? '', 5000, '协作约定', false, true);
      const color = themeColor(row.color);
      ensure(!color || scope === 'branch', '工作树不单独设置主题色');
      return { scope, target, base: row.base ? ref(row.base) : '', guide,
        ...(color ? {color} : {}),
        mode: choice(row.mode ?? 'append', ['append','replace'], '协作约定模式'),
        verify: clean(row.verify ?? '', 2000, '验证命令', false, true) };
    }).filter(row => row.color || hasSettings(row));
  }
  // A worktree setting can only match an observed checkout. It never selects a directory.
  function settingsFor(p, branch, repo, worktree = repo?.branches?.find(b => b.name === branch)?.worktree) {
    const rows = p.overrides || [];
    const byBranch = rows.find(row => row.scope === 'branch' && row.target === branch && hasSettings(row));
    const byTree = worktree && rows.find(row => row.scope === 'worktree' && treeKey(row.target) === treeKey(worktree));
    const layers = [p, byBranch, byTree].filter(Boolean);
    let guide = '', verify = '', base = '', missingBase = '';
    for (const layer of layers) {
      if (layer.guide) guide = guide && layer.mode !== 'replace' ? guide + '\n\n' + layer.guide : layer.guide;
      if (layer.verify) verify = layer.verify;
      if (!layer.base) continue;
      if (repo?.kind === 'repo' && !repo.branches.some(b => b.name === layer.base)) missingBase = layer.base;
      else { base = layer.base; missingBase = ''; }
    }
    return { base: base || repo?.base || '', guide, verify, missingBase,
      scope: byTree ? 'worktree' : byBranch ? 'branch' : 'project' };
  }
  function projectFields(data) {
    object(data);
    const host = clean(data.host ?? '', 80, '连接名称');
    const path = clean(data.path ?? '', 2048, '项目路径');
    ensure(!host || /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(host), '请使用字母、数字、点、横线或下划线命名 SSH 连接');
    ensure(!host || /^\/[^/]/.test(path), '服务器工程请填写绝对路径');
    return {
      name: clean(data.name, 80, '项目名称', true),
      color: themeColor(data.color),
      path, host,
      guide: clean(data.guide ?? '', 5000, '项目协作约定', false, true),
      verify: clean(data.verify ?? '', 2000, '验证命令', false, true),
      overrides: projectOverrides(data.overrides ?? []),
      base: data.base ? ref(data.base) : ''
    };
  }
  function taskFields(data) {
    object(data);
    const role = choice(data.role ?? 'none', Object.keys(ROLE), '负责人类型');
    const owner = role === 'none' ? '' : clean(data.owner ?? '', 60, '负责人');
    const model = role === 'ai' ? clean(data.model ?? '', 140, '模型') : '';
    const effort = role === 'ai' ? clean(data.effort ?? '', 32, '思考等级') : '';
    ensure(!model || validModel(model), '模型请填写有效的模型 ID');
    ensure(!effort || validEffort(effort), '思考等级无效');
    if (effort && agentName(owner) === 'Antigravity' && agyLevel(model)) {
      ensure(agyLevel(model) === effort, '模型 ID 与思考等级不一致');
    }
    const fields = {
      title: clean(data.title, 160, '任务标题', true),
      status: choice(data.status ?? 'todo', Object.keys(STATUS), '任务阶段'),
      priority: choice(data.priority ?? 'P2', PRIORITY, '优先级'),
      session: clean(data.session === undefined ? '' : data.session, 80, '会话名称'),
      role, owner, model, effort,
      branches: unique(list(data.branches ?? [], 32, '分支', ref)),
      due: date(data.due ?? ''),
      description: clean(data.description ?? '', 16000, '任务说明', false, true),
      checks: list(data.checks ?? [], 100, '验收项', item => {
        object(item);
        ensure(typeof item.done === 'boolean', '验收项状态无效');
        return { text: clean(item.text, 500, '验收项', true), done: item.done };
      }),
      progress: clean(data.progress ?? '', 1000, '执行进度', false, true),
      result: clean(data.result ?? '', 16000, '交付结果', false, true),
      commits: unique(list(data.commits ?? [], 100, '提交', item => {
        ensure(typeof item === 'string' && /^[a-f0-9]{4,64}$/i.test(item), '请用 4 至 64 位十六进制提交号');
        return item.toLowerCase();
      })),
      artifacts: clean(data.artifacts ?? '', 8000, '产物路径', false, true),
      blocked: clean(data.blocked ?? '', 1000, '阻塞原因', false, true)
    };
    ensure(!/[\u0085\u2028\u2029]/.test(fields.session), '会话名称须为单行文本');
    ensure(fields.status !== 'done' || !fields.blocked, '请先解除阻塞，再完成任务');
    return fields;
  }
  // A task marked doing may belong to another session. Only an explicit
  // hand-back or a finished board attempt makes it eligible for a retry.
  function executionState(t, events = []) {
    if (t.runState || t.status !== 'doing' || t.role !== 'ai' || t.progress) return t.runState;
    // Older boards dropped the return marker when a person reassigned the task.
    // Recover it only across human edits, never across a claim, Git sync or AI update.
    let edited = false;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.taskId !== t.id || e.kind === 'task.session') continue;
      if (e.kind === 'task.return') return edited ? 'returned' : undefined;
      if (e.actor !== '人工' || !['task.edit','task.note'].includes(e.kind)) break;
      if (e.kind === 'task.edit') edited = true;
    }
  }
  function canStart(t, events) {
    return !t.blocked && (t.status === 'todo' || (t.status === 'doing' && !t.progress &&
      ['paused','returned'].includes(executionState(t, events))));
  }
  function editFields(old, patch) {
    const next = { ...old, ...patch };
    if (next.status !== old.status || next.role !== old.role || next.owner !== old.owner) {
      next.progress = patch.progress ?? '';
    }
    if (patch.progress) ensure(next.role === 'ai' && next.status === 'doing', '只能为进行中的 AI 任务回报进度');
    if (typeof next.owner === 'string' && agentName(next.owner) !== agentName(old.owner)) {
      next.model = patch.model ?? '';
      next.effort = patch.effort ?? '';
    }
    const fields = taskFields(next);
    ensure(old.status === 'review' || fields.status !== 'review' || !fields.blocked, '请先解除阻塞，再提交验收');
    return fields;
  }
  function updateRunState(t, old, action) {
    const human = !action.actor || action.actor === '人工' || action.actor.startsWith('人工 · ');
    // Clearing a blocker on a finished run is not an independent AI claim.
    const unblockOnly = action.type === 'task.edit' && old.blocked && !t.blocked &&
      Object.keys(action.data).length === 1 && ['paused','returned'].includes(old.runState);
    if (t.role !== 'ai' || t.status !== 'doing' || old.progress !== t.progress ||
        (old.owner !== t.owner && !(human && ['paused','returned'].includes(old.runState))) ||
        (!human && !unblockOnly && ['task.note','task.edit'].includes(action.type))) {
      delete t.runState;
    }
    if (t.role !== 'ai' || t.status !== 'doing') return;
    if (action.type === 'task.return') t.runState = 'returned';
    if (action.runState) t.runState = choice(action.runState, ['running','paused'], '看板执行状态');
  }
  function sourceFields(data) {
    return { repoId: number(data.repoId), note: clean(data.note ?? '', 20000, '交接备注', false, true) };
  }
  function blank() {
    return {
      format: FORMAT, schema: 1, revision: 0, nextProject: 1, nextTask: 1,
      projects: [], tasks: [], events: []
    };
  }
  function code(id) { return '#' + String(id).padStart(3, '0'); }
  // Only for people and the project task file. Routes and actions use task.id.
  const taskNumber = t => t.repoId ?? t.id;
  const taskCode = t => code(taskNumber(t));
  function owner(task) {
    return ROLE[task.role] + (task.owner ? ' · ' + task.owner : '');
  }
  function find(items, id, label) {
    const item = items.find(row => row.id === id);
    ensure(item, label + '不存在，请刷新', 404);
    return item;
  }
  const project = (state, id) => find(state.projects, id, '项目');
  const task = (state, id) => find(state.tasks, id, '任务');
  function validateMeta(row) {
    ensure(typeof row.archived === 'boolean', '归档状态无效');
    return {
      id: number(row.id), version: number(row.version), archived: row.archived,
      created: date(row.created, true), updated: date(row.updated, true)
    };
  }
  function validate(data) {
    object(data);
    ensure(data.format === FORMAT && data.schema === 1, '不是兼容的工程看板备份（schema 1）');
    const state = blank();
    state.revision = number(data.revision, true);
    state.nextProject = number(data.nextProject);
    state.nextTask = number(data.nextTask);
    const projects = new Set(), names = new Set(), tasks = new Map(), sources = new Map();
    state.projects = list(data.projects, 5000, '项目', row => {
      object(row);
      const p = { ...validateMeta(row), ...projectFields(row) };
      if (row.taskHead !== undefined) {
        ensure(typeof row.taskHead === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(row.taskHead) && p.path, '工程任务版本无效');
        p.taskHead = row.taskHead;
        sources.set(p.id, new Set());
      }
      ensure(!projects.has(p.id) && p.id < state.nextProject && !names.has(p.name.toLowerCase()), '项目编号或名称重复，或计数器无效');
      projects.add(p.id);
      names.add(p.name.toLowerCase());
      return p;
    });
    state.tasks = list(data.tasks, 100000, '任务', row => {
      object(row);
      const t = { ...validateMeta(row), projectId: number(row.projectId), ...taskFields(row) };
      if (row.runState && t.status === 'doing' && t.role === 'ai') {
        t.runState = choice(row.runState, ['running','paused','returned'], '看板执行状态');
      }
      if (sources.has(t.projectId)) {
        Object.assign(t, sourceFields(row));
        const ids = sources.get(t.projectId);
        ensure(!ids.has(t.repoId), '工程内任务编号重复');
        ids.add(t.repoId);
      }
      ensure(!tasks.has(t.id) && t.id < state.nextTask && projects.has(t.projectId), '任务编号重复、计数器无效或缺少所属项目');
      tasks.set(t.id, t.projectId);
      return t;
    });
    let last = 0;
    state.events = list(data.events, 500000, '协作记录', row => {
      object(row);
      const e = {
        id: number(row.id), time: date(row.time, true), actor: clean(row.actor, 100, '操作者', true),
        kind: clean(row.kind, 40, '事件类型', true), projectId: number(row.projectId, true),
        taskId: number(row.taskId, true), title: clean(row.title, 160, '记录标题'),
        summary: clean(row.summary, 3000, '记录摘要', true, true),
        note: clean(row.note, 20000, '记录内容', false, true)
      };
      ensure(e.id > last && e.id <= state.revision && (!e.projectId || projects.has(e.projectId))
        && (!e.taskId || tasks.get(e.taskId) === e.projectId), '协作记录顺序或归属无效');
      last = e.id;
      return e;
    });
    // A hard delete advances the snapshot without leaving a history entry.
    if (data.eventHead !== undefined) {
      state.eventHead = number(data.eventHead, true);
      ensure(state.eventHead < state.revision, '备份记录版本无效');
    }
    ensure(last === (state.eventHead ?? state.revision), '备份版本与末条记录不符');
    return state;
  }
  function checkVersion(row, action) {
    ensure(action.version === row.version, '此项已被其他窗口或 AI 更新。请保留草稿，刷新后再提交。', 409);
  }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  // Regrouping a task is independent of its execution and review history.
  function sessionOnly(before, after) {
    return !!before && before.session !== after.session && before.archived === after.archived && before.note === after.note &&
      Object.keys(FIELDS).every(key => key === 'session' || same(before[key], after[key]));
  }
  // Rebase a human draft onto a newer record without writing or silently resolving disagreements.
  function reconcile(original, input, latest) {
    ensure(latest && latest.id === original.id && latest.projectId === original.projectId
      && latest.created === original.created && !latest.archived, '原任务已归档或被替换，请另存草稿');
    const merged = {}, conflicts = [], updated = [], kept = [];
    for (const key of Object.keys(FIELDS)) {
      if (['owner','model','effort','progress'].includes(key)) continue;
      const keys = key === 'role' ? ['role','owner','model','effort'] : [key];
      const pick = row => Object.fromEntries(keys.map(k => [k, row[k]]));
      const base = pick(original), local = pick(input), current = pick(latest);
      if (same(local,current)) Object.assign(merged,local);
      else if (same(local,base)) {
        Object.assign(merged,current);
        updated.push(FIELDS[key]);
      } else if (same(current,base)) {
        Object.assign(merged,local);
        kept.push(FIELDS[key]);
      } else {
        conflicts.push({ key, label: FIELDS[key], local, current, base });
      }
    }
    return { merged, conflicts, updated, kept };
  }
  function changed(before, after) {
    const changes = [];
    if (before.status !== after.status) changes.push(STATUS[before.status] + ' → ' + STATUS[after.status]);
    if (owner(before) !== owner(after)) changes.push('指派给 ' + owner(after));
    if (before.priority !== after.priority) changes.push(before.priority + ' → ' + after.priority);
    if (!same(before.branches, after.branches)) changes.push(after.branches.length ?
      '关联 ' + after.branches.join('、').slice(0, 800) : '移除分支关联');
    if (before.blocked !== after.blocked) changes.push(after.blocked ? '阻塞 · ' + after.blocked : '解除阻塞');
    const rest = Object.keys(FIELDS).filter(key => !['status','owner','role','branches','priority','blocked'].includes(key)
      && !same(before[key], after[key]));
    if (rest.length) changes.push('更新' + rest.map(key => FIELDS[key]).join('、'));
    return changes.join('，');
  }
  function append(state, actor, kind, p, t, summary, note, now) {
    delete state.eventHead;
    state.events.push({
      id: ++state.revision, time: now, actor, kind, projectId: p?.id || 0, taskId: t?.id || 0,
      title: t?.title || p?.name || '', summary, note
    });
  }
  // Match creation times as well as IDs. Imported boards can reuse the same numbers.
  function purge(state, removedProjects, removedTasks = []) {
    const targets = new Map(removedProjects.map(p => [p.id, p.created]));
    const pids = new Set(state.projects.filter(p => targets.get(p.id) === p.created).map(p => p.id));
    if (targets.size && !pids.size) return state;
    const removed = new Map(targets.size ? [] : removedTasks.map(t => [t.id, t]));
    const ids = new Set();
    const tasks = state.tasks.filter(t => {
      const old = removed.get(t.id);
      if (!pids.has(t.projectId) && !(old && old.projectId === t.projectId && old.created === t.created)) return true;
      ids.add(t.id);
      return false;
    });
    if (!pids.size && !ids.size) return state;
    const events = state.events.filter(e => !pids.has(e.projectId) && !ids.has(e.taskId));
    return { ...state, revision: state.revision + 1, eventHead: events.at(-1)?.id || 0,
      projects: state.projects.filter(p => !pids.has(p.id)), tasks, events };
  }
  function taskChanges(current, next, action) {
    if (action.type === 'restore' || next === current) return { changed: [], removed: [], removedProjects: [] };
    const kept = new Set(next.projects.map(p => p.id));
    const removedProjects = current.projects.filter(p => !kept.has(p.id));
    const old = new Set(current.tasks);
    const changed = next.tasks.filter(t => !old.has(t));
    if (next.tasks.length >= current.tasks.length) return { changed, removed: [], removedProjects };
    const remaining = new Set(next.tasks.map(t => t.id));
    const removed = current.tasks.filter(t => !remaining.has(t.id));
    return { changed, removed, removedProjects };
  }
  function projectBatch(current, action, actor, note, now) {
    const single = action.type !== 'project.batch';
    const op = single ? (action.type === 'project.delete' ? 'delete' : 'toggle')
      : choice(action.op, ['archive','restore','delete'], '批量操作');
    const items = single ? [action] : list(action.items, 5000, '所选项目', item => object(item));
    ensure(items.length, '请选择项目');
    const indices = new Map(current.projects.map((p, i) => [p.id, i]));
    const selected = new Set();
    for (const item of items) {
      const p = current.projects[indices.get(item.id)];
      ensure(p && !selected.has(p), '项目不存在或重复，请重新选择', 409);
      checkVersion(p, item);
      ensure(single || op === 'delete' || p.archived === (op === 'restore'), '项目归档状态已变更，请重新选择', 409);
      selected.add(p);
    }
    if (op === 'delete') {
      ensure(current.revision === action.revision, '看板已更新，请核对项目任务后再删除', 409);
      return purge(current, [...selected]);
    }
    const state = { ...current, projects: current.projects.slice(), events: current.events.slice() };
    for (const old of selected) {
      const p = { ...old, archived: !old.archived, version: old.version + 1, updated: now };
      state.projects[indices.get(p.id)] = p;
      append(state, actor, 'project.archive', p, null, p.archived ? '归档项目' : '恢复项目', note, now);
    }
    return state;
  }
  function taskBatch(current, action, actor, now) {
    const single = action.type === 'task.delete';
    const op = single ? 'delete' : choice(action.op, ['edit','archive','restore','delete'], '批量操作');
    const items = single ? [action] : list(action.items, 100000, '所选任务', item => object(item));
    ensure(items.length, '请选择任务');
    const indices = new Map(current.tasks.map((t, i) => [t.id, i]));
    const projects = new Map(current.projects.map(p => [p.id, p]));
    const selected = new Set();
    for (const item of items) {
      const old = current.tasks[indices.get(item.id)];
      ensure(old && !selected.has(old), '任务不存在或重复，请重新选择', 409);
      checkVersion(old, item);
      ensure(!projects.get(old.projectId).archived, '请先恢复项目');
      ensure(op === 'delete' || old.archived === (op === 'restore'), '任务归档状态已变更，请重新选择', 409);
      selected.add(old);
    }
    if (op === 'delete') return purge(current, [], [...selected]);
    if (op === 'edit') {
      const keys = Object.keys(object(action.data));
      ensure(keys.length && keys.every(k => ['status','priority','role','owner','model','effort','due','session'].includes(k)
        && typeof action.data[k] === 'string'), '请选择有效的批量修改字段');
      ensure(!keys.includes('owner') || keys.includes('role'), '请选择责任方');
      ensure(!keys.some(k => k === 'model' || k === 'effort') || action.data.role === 'ai', '请指定 AI 责任方');
    }
    const state = { ...current, tasks: current.tasks.slice(), projects: current.projects.slice(), events: current.events.slice() };
    for (const old of selected) {
      const t = { ...old, version: old.version + 1, updated: now };
      let summary, kind = op === 'edit' ? 'task.edit' : 'task.archive';
      if (op === 'edit') {
        Object.assign(t, editFields(old, action.data));
        if (sessionOnly(old, t)) kind = 'task.session';
        else updateRunState(t,old,action);
        summary = changed(old, t);
        if (!summary) continue;
      } else {
        t.archived = op === 'archive';
        summary = t.archived ? '归档任务' : '恢复任务';
      }
      state.tasks[indices.get(t.id)] = t;
      append(state, actor, kind, projects.get(t.projectId), t, summary, '', now);
    }
    return state.revision === current.revision ? current : state;
  }
  // The runner supplies one normal task action per row. Only the completed
  // snapshot reaches the store, so a failed row cannot leave a partial claim.
  function sessionRun(current, actions, now) {
    const items = list(actions, 100000, '会话任务', item => object(item));
    ensure(items.length, '请选择会话任务');
    const group = task(current, items[0].id), ids = new Set();
    let next = current;
    for (const item of items) {
      choice(item.type, ['task.claim','task.edit','task.submit'], '会话执行操作');
      const t = task(current, item.id);
      ensure(!ids.has(t.id), '会话任务重复', 409);
      ids.add(t.id);
      ensure(t.session && t.projectId === group.projectId && t.session === group.session,
        '请选择同一项目、同一会话中的任务', 409);
      ensure(!Object.hasOwn(item.data ?? {}, 'session'), '执行时不能变更任务会话');
      ensure(!t.blocked && ['todo','doing'].includes(t.status), '任务已阻塞或阶段已变更', 409);
      ensure(item.type !== 'task.edit' || item.data?.status === undefined || item.data.status === 'doing',
        '会话执行不能直接修改任务阶段');
      next = apply(next, item, now);
    }
    return next;
  }
  // Returns a new snapshot. A failed operation never mutates its input.
  function apply(current, action, now = new Date().toISOString()) {
    object(action);
    const actor = clean(action.actor ?? '人工', 100, '操作者', true);
    const note = clean(action.note ?? '', 20000, '记录内容', false, true);
    let kind = action.type;
    if (kind === 'session.run') return sessionRun(current, action.actions, now);
    if (kind === 'task.batch' || kind === 'task.delete') return taskBatch(current, action, actor, now);
    if (['project.batch','project.archive','project.delete'].includes(kind)) return projectBatch(current, action, actor, note, now);
    if (kind === 'restore') {
      ensure(current.revision === action.revision, '数据已更新，请重新确认导入', 409);
      const restored = validate(action.data);
      restored.revision = Math.max(restored.revision, current.revision);
      restored.nextTask = Math.max(restored.nextTask, current.nextTask);
      restored.nextProject = Math.max(restored.nextProject, current.nextProject);
      // A stale task editor must never be able to overwrite a replacement snapshot.
      for (const row of restored.projects) row.version = Math.max(row.version, current.revision) + 1;
      for (const row of restored.tasks) row.version = Math.max(row.version, current.revision) + 1;
      append(restored, actor, kind, null, null, '恢复看板备份', note, now);
      return restored;
    }
    const state = { ...current, projects: current.projects.slice(), tasks: current.tasks.slice(), events: current.events.slice() };
    const meta = { version: 1, archived: false, created: now, updated: now };
    let p, t, summary, progress;
    if (kind === 'project.add' || kind === 'project.edit') {
      if (kind === 'project.add') {
        ensure(state.projects.length < 5000, '项目数量超出上限');
        p = { ...meta, id: state.nextProject++, ...projectFields(action.data) };
        state.projects.push(p);
        summary = '添加项目';
      } else {
        const old = project(state, action.id);
        checkVersion(old, action);
        p = { ...old, version: old.version + 1, updated: now };
        Object.assign(p, projectFields({ ...old, ...object(action.data) }));
        ensure(!p.taskHead || p.path, '已接入工程任务，请保留 Git 路径');
        summary = '更新项目设置';
        state.projects[state.projects.indexOf(old)] = p;
      }
      ensure(!state.projects.some(other => other !== p && other.name.toLowerCase() === p.name.toLowerCase()), '项目名称已存在，请检查归档');
    } else if (kind === 'git.branch') {
      p = project(state, action.projectId);
      ensure(!p.host, '服务器仓库只提供只读查询', 403);
      checkVersion(p, action);
      ensure(!p.archived, '请先恢复项目');
      const name = ref(action.name);
      summary = '从 ' + ref(action.source) + ' 创建分支 ' + name;
      if (action.taskId) {
        const old = task(state, action.taskId);
        ensure(!old.archived && old.projectId === p.id, '请选择本项目的未归档任务');
        checkVersion(old, { version: action.taskVersion });
        const branches = unique([name, ...old.branches]);
        ensure(branches.length <= 32, '分支超过 32 项');
        t = { ...old, version: old.version + 1, updated: now, branches };
        state.tasks[state.tasks.indexOf(old)] = t;
        summary += '，设为主关联分支';
      }
    } else if (kind === 'task.add') {
      p = project(state, action.projectId);
      ensure(!p.archived, '请先恢复项目');
      ensure(state.tasks.length < 100000, '任务数量超出上限');
      t = { ...meta, id: state.nextTask++, projectId: p.id, ...taskFields(action.data) };
      if (p.taskHead) {
        t.repoId = state.tasks.reduce((n, other) => other.projectId === p.id ? Math.max(n, other.repoId) : n, 0) + 1;
        number(t.repoId);
        t.note = '';
      }
      state.tasks.push(t);
      progress = t.progress;
      summary = '新建任务';
    } else {
      choice(kind, ['task.edit','task.archive','task.note','task.claim','task.submit','task.approve','task.return'], '操作');
      const old = task(state, action.id);
      p = project(state, old.projectId);
      ensure(!p.archived, '请先恢复项目');
      if (kind !== 'task.note') checkVersion(old, action);
      ensure(!old.archived || kind === 'task.archive', '请先恢复任务');
      t = { ...old, version: old.version + 1, updated: now };
      if (kind === 'task.archive') {
        t.archived = !old.archived;
        summary = t.archived ? '归档任务' : '恢复任务';
      } else if (kind === 'task.note') {
        ensure(note, '请填写协作记录');
        summary = '留言';
      } else {
        const patch = { ...object(action.data ?? {}) };
        for (const key of Object.keys(patch)) ensure(Object.hasOwn(FIELDS, key), '未知任务字段');
        if (kind === 'task.claim') {
          ensure(old.status === 'todo' && !old.blocked, '只能领取未阻塞的待处理任务', 409);
          patch.status = 'doing';
          patch.role = patch.role || 'ai';
          ensure(patch.role !== 'none', '请指定领取人');
          summary = '领取任务';
        } else if (kind === 'task.submit') {
          ensure(!old.archived && old.status !== 'done', '请先重新打开任务');
          ensure((patch.result ?? old.result)?.trim?.(), '请填写交付结果');
          patch.status = 'review';
          summary = '提交验收';
        } else if (kind === 'task.approve' || kind === 'task.return') {
          ensure(old.status === 'review', '任务不在待验收阶段', 409);
          const passed = kind === 'task.approve';
          ensure(passed || note, '请填写退回原因');
          patch.status = passed ? 'done' : 'doing';
          summary = passed ? '验收通过' : '退回修改';
        }
        Object.assign(t, editFields(old, patch));
        if (kind === 'task.submit') ensure(!t.blocked, '请先解除阻塞，再提交验收');
        const diff = changed(old, t);
        ensure(diff || note, '未发现修改');
        summary = [summary, diff].filter(Boolean).join(' · ') || '留言';
      }
      if (kind === 'task.edit' && !note && !action.runState && sessionOnly(old, t)) kind = 'task.session';
      else updateRunState(t,old,action);
      if (old.progress !== t.progress) progress = t.progress;
      state.tasks[state.tasks.indexOf(old)] = t;
    }
    if (t && p.taskHead && note) t.note = note;
    const message = [progress, note || (kind === 'task.submit' ? t.result : '')].filter(Boolean).join('\n');
    ensure(message.length <= 20000, '进度与协作记录合计不能超过 20000 个字符');
    append(state, actor, kind, p, t, summary, message, now);
    return state;
  }
  return { STATUS, ROLE, AI_TOOLS, REVIEWERS, EFFORT, agyLevel, validModel, validEffort, agentName, PRIORITY, FORMAT, MAX_BYTES, BoardError, ensure, blank, ref, project, task, owner, code, taskNumber, taskCode,
    validate, apply, reconcile, taskFields, sourceFields, sessionOnly, changed, append, purge, taskChanges, treeKey, settingsFor, executionState, canStart };
});
