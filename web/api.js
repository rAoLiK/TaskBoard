/* A small transport adapter keeps file-mode exports compatible with the local service. */
(function () {
  'use strict';
  const C = window.BoardCore;
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
  const h = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const option = (value, label, selected) => `<option value="${h(value)}"${String(value) === String(selected) ? ' selected' : ''}>${h(label)}</option>`;
  const options = (obj, selected) => Object.entries(obj).map(([v, name]) => option(v, name, selected)).join('');
  const optList = (arr, selected) => arr.map(name => option(name, name, selected)).join('');
  // Give long selected values their own line box, independent of the wrapping menu.
  const selectFace = 'HTMLSelectedContentElement' in window
    ? '<button type="button"><selectedcontent></selectedcontent></button>' : '';
  const zero = n => String(n).padStart(2, '0');
  const today = (now = new Date()) => [now.getFullYear(), zero(now.getMonth() + 1), zero(now.getDate())].join('-');
  function date(value, mode = 'short') {
    if (!value) return '—';
    const dt = new Date(value);
    const day = today(dt);
    const time = zero(dt.getHours()) + ':' + zero(dt.getMinutes());
    if (mode === 'time') return time;
    if (mode === 'full') return day + ' ' + time;
    if (mode === 'day') return day;
    return day === today() ? time : day.slice(5);
  }
  const offline = location.protocol === 'file:';
  const key = 'engineering-board:offline:v1';
  const cleanFilter = () => ({ q: '', branch: '', role: '', priority: '', mark: '', archived: false, status: '' });
  const A = window.Board = {
    C, $, $$, h, option, options, optList, selectFace, date, today, offline, cleanFilter,
    state: C.blank(), repos: {}, sources: {}, profiles: [], runs: {}, info: {}, view: 'board', mode: 'status', expandedLane: '',
    pid: 0, filter: cleanFilter(), selection: null, showArchivedProjects: false, gitQuery: '', remoteRefs: false, logQuery: '', logKind: '',
    sort: 'priority', syncing: false, online: true, drag: null, connected: '', gitError: '',
    activeProjects: () => A.state.projects.filter(p => !p.archived),
    project: id => A.state.projects.find(p => p.id === Number(id)),
    task: id => A.state.tasks.find(t => t.id === Number(id)),
    taskLabel: t => A.project(t.projectId).name + ' ' + C.taskCode(t),
    repo: id => A.repos[id],
    scoped: () => A.activeProjects().filter(p => !A.pid || p.id === A.pid),
    branchNames: id => {
      const tasks = A.state.tasks.filter(t => t.projectId === Number(id) && !t.archived);
      return [...new Set([...(A.repo(id)?.branches || []).map(b => b.name), ...tasks.flatMap(t => t.branches)])];
    },
    branch: (id, name) => A.repo(id)?.branches?.find(b => b.name === name),
    storage: key
  };

  A.ownerNames = (projects, archived = false) => {
    const groups = { ai: new Set(), human: new Set() };
    const scope = new Set(projects);
    for (const t of A.state.tasks) {
      if (t.owner && t.archived === archived && scope.has(t.projectId)) groups[t.role]?.add(t.owner);
    }
    return groups;
  };

  const activeDialog = () => $('#question[open]') || $('#panel[open]');
  const toast = $('#toast');
  let toastTimer, toastFooter;
  function positionToast() {
    if (toast.hidden) return;
    toast.style.bottom = '';
    toast.style.right = '';
    toast.style.maxWidth = '';
    if (!toastFooter) return;
    const bar = toastFooter.getBoundingClientRect();
    const box = toast.getBoundingClientRect();
    if (box.left < bar.right && box.top < bar.bottom && box.bottom > bar.top) {
      // Keep the action row visible even when its buttons wrap on a narrow screen.
      const padding = parseFloat(getComputedStyle(toastFooter).paddingRight);
      toast.style.right = Math.ceil(innerWidth - bar.right + padding) + 'px';
      toast.style.maxWidth = Math.min(540,bar.width - 2 * padding) + 'px';
      toast.style.bottom = Math.ceil(innerHeight - bar.top + 10) + 'px';
    }
  }
  const toastResize = new ResizeObserver(positionToast);
  window.addEventListener('resize',positionToast);
  A.syncToast = () => {
    // Native modal dialogs sit above the page and make their siblings inert.
    // Keep the same live region and expiry time when a dialog is rebuilt or closed.
    const modal = activeDialog();
    const host = modal || document.body;
    if (toast.parentNode !== host) host.append(toast);
    toastResize.disconnect();
    toastFooter = modal && !toast.hidden && $('.dialog-foot',modal);
    if (toastFooter) {
      toastResize.observe(modal);
      toastResize.observe(toastFooter);
      toastResize.observe(toast);
    }
    positionToast();
  };
  A.toast = (text, error = false) => {
    toast.textContent = text;
    toast.className = error ? 'error' : '';
    toast.hidden = false;
    A.syncToast();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      toastResize.disconnect();
      toastFooter = null;
    }, error ? 6200 : 2800);
  };
  A.error = err => {
    const message = err.message || String(err);
    const target = activeDialog()?.querySelector('[data-error]');
    if (target) {
      target.hidden = false;
      target.textContent = message;
      target.focus({ preventScroll: true });
    } else A.toast(message, true);
  };
  A.download = (filename, content, mime = 'text/plain') => {
    const a = document.createElement('a');
    const blob = new Blob([content], { type: mime + ';charset=utf-8' });
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  A.copy = async (value, message = '已复制') => {
    try { await navigator.clipboard.writeText(value); }
    catch {
      const el = document.createElement('textarea');
      el.value = value;
      el.className = 'clipboard';
      (activeDialog() || document.body).append(el);
      el.select();
      let success = false;
      try { success = document.execCommand('copy'); } finally { el.remove(); }
      if (!success) throw new Error('浏览器未允许复制，请选中文本后手动复制');
    }
    A.toast(message);
  };

  let token = '';
  async function request(url, data, timeout = 65000) {
    const headers = token ? { 'X-Board-Token': token } : {};
    if (data) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch('/api/' + url, {
        method: data ? 'POST' : 'GET', headers, cache: 'no-store', body: data ? JSON.stringify(data) : undefined,
        signal: AbortSignal.timeout(timeout)
      });
    } catch (error) {
      if (error.name === 'TimeoutError') throw new Error('请求超时，请刷新确认操作结果');
      throw new Error('本地服务未连接，请运行“启动看板.cmd”后刷新');
    }
    if (res.ok && res.headers.get('Content-Type') === 'application/zip') return res.blob();
    const value = await res.json();
    if (!res.ok) throw new C.BoardError(value.error || '请求失败', res.status);
    return value;
  }
  A.request = request;

  function readFileState() {
    const raw = localStorage.getItem(key);
    return raw ? C.validate(JSON.parse(raw)) : C.blank();
  }
  A.bootstrap = async () => {
    if (offline) {
      A.state = readFileState();
      if (!A.state.revision) {
        try {
          const res = await fetch('http://127.0.0.1:4178/api/ping', { signal: AbortSignal.timeout(850), redirect: 'error' });
          const ping = await res.json();
          const self = new URL(location.pathname, 'file:///').href.toLowerCase();
          const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(self));
          const identity = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('');
          if (ping.service === 'engineering-board' && ping.fileIdentity === identity) {
            location.replace('http://127.0.0.1:4178/' + location.hash);
            return false;
          }
        } catch { /* The HTML file can also work independently. */ }
      }
    } else {
      await A.load();
      const cached = await request('cache').catch(() => null);
      if (cached) A.repos = cached.repos;
    }
    return true;
  };
  A.load = async () => {
    if (offline) A.state = readFileState();
    else {
      const { state, token: fresh, profiles, runs, ...info } = await request('state');
      if (state.revision >= A.state.revision || !token || token !== fresh) {
        A.state = state;
        A.runs = runs || {};
      }
      A.profiles = profiles;
      token = fresh;
      A.info = info;
      A.online = true;
    }
    if (A.pid && !A.activeProjects().some(p => p.id === A.pid)) A.pid = 0;
  };
  A.save = async (action, endpoint = 'action') => {
    let saved;
    if (offline) {
      C.ensure(endpoint === 'action' && action.type !== 'git.branch', '此项需要本地服务');
      const current = readFileState();
      const state = C.apply(current, action);
      const { changed, removed, removedProjects } = C.taskChanges(current, state, action);
      const linked = new Set(current.projects.filter(p => p.taskHead).map(p => p.id));
      C.ensure(!removedProjects.some(p => p.taskHead) && ![...changed, ...removed].some(t => linked.has(t.projectId)),
        '工程任务请通过“启动看板.cmd”写入，离线副本只供查阅');
      const backup = (removedProjects.length || removed.length) && localStorage.getItem(key + ':backup');
      const clean = backup && C.purge(C.validate(JSON.parse(backup)), removedProjects, removed);
      try {
        if (clean) localStorage.setItem(key + ':backup', JSON.stringify(clean));
        if (action.type === 'restore' && current.revision) localStorage.setItem(key + ':backup', JSON.stringify(current));
        localStorage.setItem(key, JSON.stringify(state));
      } catch {
        throw new Error('浏览器空间不足，请先导出备份，再使用本地服务');
      }
      saved = A.state = state;
    } else {
      let response;
      try { response = await request(endpoint, action); }
      catch (error) {
        if (error.status === 409 && (action.type?.startsWith('task.') || action.type === 'project.delete'
          || action.type === 'project.batch' && action.op === 'delete')) await A.refreshGit(true);
        throw error;
      }
      const { state } = response;
      saved = state;
      if (state.revision >= A.state.revision) A.state = state;
      A.online = true;
    }
    if (action.type === 'project.delete' || action.type === 'project.batch' && action.op === 'delete') {
      for (const { id } of action.type === 'project.delete' ? [action] : action.items) {
        delete A.repos[id];
        delete A.sources[id];
        if (A.pid === id) { A.pid = 0; A.filter = A.cleanFilter(); }
        if (A.filter.branch.startsWith(id + ':')) A.filter.branch = '';
      }
    }
    return saved.eventHead === undefined ? saved.events.at(-1) : undefined;
  };

  let syncId = 0;
  A.refreshGit = async (force = false) => {
    if (offline || (A.syncing && !force)) return;
    const id = ++syncId;
    A.syncing = true;
    A.syncLabel();
    try {
      const data = await request('git' + (force ? '?refresh=1' : ''));
      if (id !== syncId) return;
      A.repos = data.repos;
      A.sources = data.sources || {};
      if (data.revision > A.state.revision) {
        await A.load();
        A.markStale?.();
      }
      A.connected = data.time;
      A.gitError = '';
    } catch (e) {
      A.gitError = e.message;
      for (const p of A.activeProjects()) if (p.taskHead) A.sources[p.id] = { error: e.message };
      for (const repo of Object.values(A.repos)) repo.stale = true;
      if (force) A.error(e);
    } finally {
      if (syncId === id) {
        A.syncing = false;
        A.syncLabel();
        A.refreshView?.();
      }
    }
  };
  A.runLabel = run => {
    const agent = run.mode === 'acceptance' ? 'AI 验收 · ' + run.agent : run.agent;
    if (run.queued) return agent + ' · ' + run.stage;
    const seconds = Math.max(0, Math.floor((Date.now() - run.started) / 1000));
    const elapsed = seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
    return [agent, run.stage, run.steps ? run.steps + ' 步' : '', elapsed].filter(Boolean).join(' · ');
  };
  A.poll = async () => {
    if (offline || document.hidden || A.drag) return;
    for (const group of $$('dialog[open] .ai-fields:not([hidden])')) group.dispatchEvent(new Event('checkmodels'));
    try {
      const { revision, runs = {} } = await request('revision', null, 6000);
      if (revision !== A.state.revision || !A.online) {
        const old = A.state.projects;
        await A.load();
        A.refreshView();
        if (JSON.stringify(old) !== JSON.stringify(A.state.projects)) A.refreshGit(true);
      } else {
        const changed = Object.keys(A.runs).join() !== Object.keys(runs).join() ||
          Object.keys(runs).some(id => runs[id].batchId && runs[id].queued !== A.runs[id].queued) ||
          A.runFilterChanged(runs);
        A.runs = runs;
        if (changed) A.refreshView();
      }
      A.markStale?.();
      A.online = true;
    } catch (error) {
      const wasOnline = A.online;
      A.online = false;
      if (wasOnline && A.view === 'board' && (A.markFilter() || $('.session-summary'))) A.results();
      A.refreshRunMarks();
      if (error.status === 403) {
        try { await A.load(); A.refreshView(); A.markStale?.(); A.refreshGit(); } catch {}
      }
    }
    A.syncLabel();
  };
})();
