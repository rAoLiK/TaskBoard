(function (A) {
  'use strict';
  const { C, $, $$, h, date, option, options, optList, project, repo, task } = A;
  const T = window.BoardText;
  const panel = $('#panel');
  const prompt = $('#question');
  const input = (name, value, attrs = '') => `<input name="${name}" id="field-${name}" value="${h(value)}" ${attrs}>`;
  const area = (name,value,rows,attrs='') => `<textarea name="${name}" id="field-${name}" rows="${rows}" ${attrs}>${h(value)}</textarea>`;
  const select = (name,items,attrs='') => `<select id="field-${name}" name="${name}" ${attrs}>${A.selectFace}${items}</select>`;
  const button = (action, text, cls = '', attrs = '') => `<button type="button" class="${cls}" data-do="${action}" ${attrs}>${text}</button>`;
  const submit = text => `<button class="primary" type="submit">${text}</button>`;
  const cancel = button('close', '取消');
  const gap = '<span class="spacer"></span>';
  const err = '<div class="form-error" tabindex="-1" data-error role="alert" hidden></div>';
  const field = name => $('#field-' + name, panel);
  const val = name => field(name)?.value.trim() || '';
  const split = text => text.split(/[\s,，;；]+/).filter(Boolean);
  const id = () => A.editor?.id;
  const check = (v,attr) => v ? ' ' + attr : '';
  let modalNumber = 0;
  let dirty = false;
  let saving = false;
  let submitHandler;

  // Keep the editable fields and their dynamic datalists. Only replace the
  // browser's suggestion popup when a floating, anchored list is available.
  function bindSuggestions(root) {
    if (!A.selectFace || !HTMLElement.prototype.showPopover || !CSS.supports('position-area: bottom span-right')) return;
    for (const el of $$('input[list]', root)) {
      const source = el.list;
      if (!source) continue;
      const menu = document.createElement('div');
      menu.id = source.id + '-choices';
      menu.className = 'suggestions' + (el.classList.contains('mono') ? ' mono' : '');
      menu.popover = 'manual';
      menu.setAttribute('role','listbox');
      root.append(menu);
      el.removeAttribute('list');
      el.autocomplete = 'off';
      el.setAttribute('role','combobox');
      el.setAttribute('aria-autocomplete','list');
      el.setAttribute('aria-controls',menu.id);
      el.setAttribute('aria-expanded','false');
      let active = -1, lastFilter = '';
      const visible = () => menu.matches(':popover-open');
      function highlight(index) {
        menu.children[active]?.classList.remove('active');
        active = index;
        const row = menu.children[active];
        if (!row) return el.removeAttribute('aria-activedescendant');
        row.classList.add('active');
        el.setAttribute('aria-activedescendant',row.id);
        row.scrollIntoView({block:'nearest'});
      }
      function hide() {
        highlight(-1);
        if (visible()) menu.hidePopover();
        el.setAttribute('aria-expanded','false');
      }
      function show(filter = '') {
        lastFilter = filter;
        const query = filter.toLocaleLowerCase();
        const choices = Array.from(source.options).filter(o => o.value.toLocaleLowerCase().includes(query));
        if (!choices.length || el.matches(':disabled')) return hide();
        highlight(-1);
        menu.innerHTML = choices.map(({value,label},i) =>
          `<div role="option" id="${menu.id}-${i}" data-value="${h(value)}" aria-selected="${value === el.value}">${h(label)}</div>`).join('');
        el.setAttribute('aria-expanded','true');
        if (!visible()) menu.showPopover();
        menu.scrollTop = 0;
        $('[aria-selected=true]',menu)?.scrollIntoView({block:'nearest'});
      }
      function choose(row) {
        el.value = row.dataset.value;
        hide();
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
      }
      menu.onmousedown = e => e.preventDefault();
      menu.onclick = e => {
        const row = e.target.closest('[role=option]');
        if (row) choose(row);
      };
      el.addEventListener('blur',hide);
      source.addEventListener('choiceschange',() => { if (visible()) show(lastFilter); });
      el.addEventListener('click',() => visible() ? hide() : show());
      el.addEventListener('input',e => { if (e.isTrusted) show(el.value); });
      el.addEventListener('keydown',e => {
        if (e.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!visible()) show();
          if (!visible()) return;
          const n = menu.childElementCount;
          highlight(e.key === 'ArrowDown' ? (active+1)%n : active <= 0 ? n-1 : active-1);
        } else if (e.key === 'Escape' && visible()) hide();
        else if (e.key === 'Enter' && visible()) {
          if (active < 0) return hide();
          choose(menu.children[active]);
        }
        else return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },true);
    }
  }

  A.ask = (title, message, yes = '确认', extra = '', alert = false, no = '取消') => new Promise(resolve => {
    const body = (message ? `<p class="question-text">${h(message)}</p>` : '') + extra;
    prompt.classList.toggle('title-only', !body);
    prompt.innerHTML = `<form id="confirm-form">
      <div class="dialog-head"><h2 id="question-title">${h(title)}</h2></div>
      ${body ? `<div class="dialog-body">${body}</div>` : ''}
      <div class="dialog-foot">${gap}<button type="button" id="no">${h(no)}</button>
      <button type="submit" class="primary"${alert ? '' : ' autofocus'}>${h(yes)}</button></div></form>`;
    A.paintThemes(prompt);
    const finish = value => {
      prompt.oncancel = null;
      prompt.close();
      A.syncToast();
      prompt.replaceChildren();
      resolve(value);
    };
    $('#no',prompt).onclick = () => finish(null);
    prompt.oncancel = e => { e.preventDefault(); finish(null); };
    $('form',prompt).onsubmit = e => { e.preventDefault(); finish(Object.fromEntries(new FormData(e.target))); };
    bindSuggestions(prompt);
    prompt.showModal();
    A.syncToast();
  });

  function open({ title, body, footer, onSubmit, type = '', tools = '', tabs = '', watch = true }) {
    modalNumber++;
    const token = modalNumber;
    submitHandler = onSubmit;
    A.editor = null;
    dirty = false;
    panel.className = type;
    panel.innerHTML = `<form id="panel-form" autocomplete="off">
      <div class="dialog-head"><h2 id="dialog-title">${title}</h2>${gap}<span class="subtle small" data-copied role="status"></span>${tools}${button('close','关闭','link')}</div>
      ${err}${tabs}
      <div class="dialog-body">${body}</div>
      ${footer ? `<div class="dialog-foot">${footer}</div>` : ''}
      </form>`;
    const form = $('#panel-form');
    A.paintThemes(panel);
    bindSuggestions(panel);
    if (watch) form.addEventListener('input', e => { if (!e.target.dataset.skip) dirty = true; });
    form.onsubmit = e => { e.preventDefault(); A.guard(() => submitHandler?.(form)); };
    if (!panel.open) panel.showModal();
    A.syncToast();
    const auto = $('[autofocus]', panel);
    if (auto) auto.focus({ preventScroll: true });
    else {
      $('#dialog-title').setAttribute('tabindex','-1');
      $('#dialog-title').focus({ preventScroll: true });
    }
    $('.dialog-body',panel).scrollTop = 0;
    return token;
  }
  function close() {
    modalNumber++;
    dirty = false;
    A.editor = null;
    if (panel.open) panel.close();
    A.syncToast();
    if (location.hash.startsWith('#task-')) history.replaceState(null, '', location.pathname + location.search);
  }
  A.close = close;
  A.tryClose = async () => {
    if (dirty && !await A.ask('放弃未保存的修改？', '', '放弃修改', '', true, '继续编辑')) return;
    close();
  };
  panel.addEventListener('cancel', e => { e.preventDefault(); if (!saving) A.guard(A.tryClose); });
  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
  A.guard = async fn => {
    if (saving) return;
    saving = true;
    const error = $('[data-error]', panel);
    if (error) error.hidden = true;
    const initial = modalNumber;
    if (panel.open) panel.setAttribute('aria-busy', 'true');
    try { await fn(); }
    catch (error) {
      if (error.status === 409) {
        try {
          await A.load();
          A.refreshView();
          A.markStale();
          if ($('#stale:not([hidden])')) $('.dialog-body',panel).scrollTop = 0;
        } catch {}
      }
      if (initial === modalNumber || panel.open) A.error(error);
    } finally { saving = false; panel.removeAttribute('aria-busy'); }
  };

  function branchEditor(p, list) {
    return `<div class="branch-editor">
      <div class="field-label">关联分支</div>
      <div id="chosen-branches"></div>
      <div class="inline"><input name="branch" id="field-branch" list="branch-data" placeholder="选择或输入分支" aria-label="选择或输入分支" maxlength="512">
        <datalist id="branch-data">${optList(A.branchNames(p.id))}</datalist>
        ${button('add-ref','添加')}</div>
    </div>`;
  }
  function chosen() {
    $('#chosen-branches').innerHTML = A.editor.branches.map((name,i) => {
      const row = A.branch(A.editor.pid,name);
      return `<div class="chosen"><span class="mono split branch-name" ${A.theme(A.editor.pid,name)}>${h(name)}</span>
        <span class="small subtle">${row ? row.worktree ? '已检出' : row.remote ? '远端跟踪' : '本地' :
          repo(A.editor.pid)?.kind === 'repo' ? '引用不存在' : ''}</span>${gap}
        ${i ? button('main-ref','设为开发分支','link small','data-index="' + i + '"') : ''}
        ${button('remove-ref','移除','link small','data-index="' + i + '"')}</div>`;
    }).join('');
    A.paintThemes($('#chosen-branches'));
  }
  function addRef() {
    if (!val('branch')) return;
    const name = C.ref(val('branch'));
    if (!A.editor.branches.includes(name)) A.editor.branches.push(name);
    field('branch').value = '';
    chosen();
    dirty = true;
  }
  function checkRow(item = {}) {
    return `<div class="check-row inline"><input type="checkbox" aria-label="验收通过"${check(item.done,'checked')}>
      <input type="text" aria-label="验收项内容" value="${h(item.text)}" placeholder="可核验的完成条件" maxlength="500">
      ${button('remove-check','移除','link small')}</div>`;
  }
  function addCheck() {
    $('#checks').insertAdjacentHTML('beforeend', checkRow());
    $('#checks .check-row:last-child input[type=text]').focus();
  }
  function switchTab(tab) {
    for (const el of $$('[data-pane]',panel)) el.hidden = el.dataset.pane !== tab;
    for (const el of $$('[data-tab]',panel)) el.setAttribute('aria-pressed',String(el.dataset.tab === tab));
    $('.dialog-body',panel).scrollTop = 0;
    if (tab === 'git') taskGit();
  }

  async function installedTools(ids) {
    if (A.offline || !ids.length || ids.some(id => !project(id)?.path || project(id).archived)) return;
    try {
      const { agents, error } = await A.request('agent/tools',{projectIds:[...new Set(ids)]});
      if (!error && Array.isArray(agents)) return agents;
    } catch { /* Keep manual handoff and the usual choices available offline. */ }
  }
  function ownerOptions(role, projectIds, tools = ['Codex','Claude','Antigravity']) {
    if (!role || role === 'none') return '';
    const names = A.ownerNames(projectIds)[role];
    if (role === 'ai') for (const agent of tools) names.add(agent);
    return optList([...names].sort((a,b) => a.localeCompare(b,'zh-CN')));
  }

  const toolDefault = '跟随工具配置';
  const effortLabel = level => Object.hasOwn(C.EFFORT,level) ? C.EFFORT[level] + ' · ' + level : level;
  function aiFields(prefix, task) {
    return `<div class="form-grid ai-fields" hidden>
      <div class="model-field">
        <div class="field-label"><label for="field-${prefix}model">模型</label>${gap}
          <span class="model-status subtle" role="status"></span>
          <button type="button" class="link model-refresh" aria-label="刷新模型列表">刷新</button>
        </div>
        ${input(prefix+'model',task?.model,'list="'+prefix+'models" placeholder="'+toolDefault+'" maxlength="140" autocomplete="off"')}
        <datalist id="${prefix}models"></datalist>
      </div>
      <label>思考等级${select(prefix+'effort','')}</label>
    </div>`;
  }
  function bindAI(root, owner, role, projectIds, task) {
    const group = $('.ai-fields', root);
    const model = $('input',group), effort = $('select',group), list = $('datalist',group);
    const button = $('.model-refresh',group), status = $('.model-status',group);
    button.hidden = A.offline || !!model.closest('fieldset')?.disabled;
    let active;
    const variant = () => active.agent === 'Antigravity' && C.agyLevel(model.value.trim());
    function levels(current, preserve = false) {
      const id = model.value.trim(), preset = variant();
      const values = id ? active.models.find(row => row.id === id)?.efforts || [] : active.defaultEfforts;
      if (preset && current && !preserve) current = preset;
      // Loading or refreshing the catalog must never silently change a saved choice or a draft.
      const extra = preserve && current && !values.includes(current) ? option(current,effortLabel(current),current) : '';
      effort.innerHTML = A.selectFace + option('',preset ? '随模型 · ' + preset : toolDefault,current) +
        values.map(level => option(level,effortLabel(level),current)).join('') + extra;
    }
    function render(current) {
      list.innerHTML = option('',toolDefault) + optList(active.models.map(row => row.id));
      list.dispatchEvent(new Event('choiceschange'));
      levels(current,true);
    }
    async function load(mode) {
      const session = active;
      if (!session?.agent || button.hidden || session.busy) return;
      session.busy = button.disabled = true;
      button.textContent = '刷新中…';
      const current = () => session === active && group.closest('dialog[open]');
      try {
        const request = action => A.request('agent/models',{agent:session.agent,projectIds:session.ids,mode:action});
        let data = await request(mode);
        if (!current()) return;
        if (data.due) {
          if (data.updated && !session.updated) {
            Object.assign(session,data);
            render(effort.value);
          }
          data = await request('auto');
          if (!current()) return;
        }
        if (data.error && !data.updated && session.updated) {
          session.error = data.error;
          session.refreshIn = data.refreshIn;
        } else {
          Object.assign(session,data);
          render(effort.value);
        }
      } catch (error) {
        session.error = error.message;
        session.refreshIn = 60000;
      } finally {
        session.busy = false;
        if (current()) {
          button.disabled = false;
          button.textContent = '刷新';
          const date = session.updated ? '上次更新 ' + new Date(session.updated).toLocaleString('zh-CN') : '';
          status.title = button.title = [session.error,date].filter(Boolean).join('\n');
          status.textContent = session.error ? session.updated ? '使用缓存' : '获取失败' :
            session.hosts > 1 && !session.models.length ? '无共同模型' : '';
          session.next = Date.now() + session.refreshIn;
        }
      }
    }
    const refresh = () => {
      const agent = (!role || role.value === 'ai') && C.agentName(owner.value);
      const ids = [...new Set(projectIds())];
      const key = JSON.stringify([agent,ids]);
      if (active?.key === key) return;
      group.hidden = model.disabled = effort.disabled = !agent;
      if (active) model.value = '';
      const saved = active ? '' : task?.effort;
      active = { key, agent, ids, models:[], defaultEfforts:[] };
      status.textContent = status.title = button.title = '';
      render(saved);
      load('cache');
    };
    button.onclick = () => load('refresh');
    group.addEventListener('checkmodels',() => { if (Date.now() >= active.next) load('cache'); });
    role?.addEventListener('change',refresh);
    owner.addEventListener('input',refresh);
    owner.addEventListener('change',refresh);
    model.addEventListener('input',() => levels(effort.value));
    effort.addEventListener('change',() => {
      const preset = variant();
      if (!preset || !effort.value) return;
      model.value = model.value.trim().slice(0,-preset.length) + effort.value;
      levels(effort.value);
    });
    refresh();
    return refresh;
  }
  function bindOwner(role, owner, list, projectIds) {
    let generation = 0;
    async function suggestions() {
      const current = ++generation, ids = projectIds();
      const kind = role ? role.value : 'ai';
      list.innerHTML = ownerOptions(kind,ids);
      if (kind !== 'ai' || owner.matches(':disabled')) return;
      const tools = await installedTools(ids);
      if (current !== generation || !list.isConnected || !tools?.length) return;
      list.innerHTML = ownerOptions(kind,ids,tools);
      list.dispatchEvent(new Event('choiceschange'));
    }
    role?.addEventListener('change', () => {
      owner.value = '';
      owner.disabled = !role.value || role.value === 'none';
      suggestions();
    });
    suggestions();
    return suggestions;
  }

  function sessionOptions(pid) {
    const names = new Set(A.state.tasks.filter(t => t.projectId === pid && !t.archived && t.session).map(t => t.session));
    return optList([...names].sort((a,b) => a.localeCompare(b,'zh-CN')));
  }
  function sessionField(pid, value, batch = false) {
    const name = batch ? 'batch-session' : 'session';
    const list = pid ? `list="${name}-data"` : '';
    const placeholder = batch ? '不修改' : '选填，输入或选择会话';
    return `<label class="session-field">会话${input(name,value,`maxlength="80" placeholder="${placeholder}" autocomplete="off" ${list}`)}</label>
      ${pid ? `<datalist id="${name}-data">${sessionOptions(pid)}</datalist>` : ''}`;
  }
  function requireSessionSupport() {
    C.ensure(A.offline || A.info.taskSessions,'请重启看板服务并刷新页面后再设置会话');
  }

  // Only surface a verdict for the latest delivery. Later edits or another
  // submission leave the old verdict in the history rather than in the form.
  function acceptanceResult(id) {
    const event = A.lastTaskAction(id);
    const result = A.reviewResult(event);
    if (!result) return '';
    return `<section class="task-progress acceptance-result" role="status">
      <div class="row"><strong>${h(result.title)}</strong><span>${h(result.agent)}</span>
        <time class="subtle" datetime="${h(event.time)}">${date(event.time,'full')}</time></div>
      <div class="note">${h(result.evidence)}</div>
    </section>`;
  }

  A.openTask = (taskId, defaults = {}) => {
    const stored = taskId ? task(taskId) : null;
    const t = defaults.draft ? { ...stored, ...defaults.draft } : stored;
    if (taskId && !t) throw new Error('任务不存在，请刷新');
    const editable = A.activeProjects().filter(row => !A.offline || !row.taskHead);
    const pid = t?.projectId || defaults.p || A.pid || editable[0]?.id;
    const p = project(pid);
    if (!t && A.offline && (p?.taskHead || (!p && A.activeProjects().length))) {
      throw new Error('工程任务只供离线查阅，请用“启动看板.cmd”连接工程后新建');
    }
    if (!p) return A.openProject();
    const events = A.state.events.filter(e => e.taskId === t?.id).reverse();
    const r = repo(pid);
    const status = t?.status || A.expandedLane || 'todo';
    const branches = t ? [...t.branches] : defaults.branch !== undefined ? [defaults.branch].filter(Boolean) :
      A.pid && r?.head ? [r.head] : [];
    const role = t?.role || 'none';
    const run = t && A.runs[t.id];
    const verdict = t && !run && !defaults.draft ? acceptanceResult(t.id) : '';
    const locked = !!run || t?.archived || p.archived || (A.offline && !!p.taskHead);
    const heading = t ? `<span class="id">${C.taskCode(t)}</span>　<span ${A.theme(pid)}>${h(p.name)}</span>${t.archived || p.archived ? '　已归档' : ''}` : '新建任务';
    const checks = t?.checks || [];
    const body = `<div id="stale" class="notice row" hidden>此任务有新版本。${button('merge-draft','核对并合并','link')}
      ${button('draft-copy','下载草稿','link')}${button('reload-task','加载最新版本','link')}</div>
      ${p.taskHead && A.sources[p.id]?.error ? `<div class="notice">任务缓存 · ${h(A.sources[p.id].error)}</div>` : ''}
      ${events[0]?.kind === 'task.run.conflict' ? `<div class="notice">${h(events[0].summary)}。${button('task-tab','查看记录','link','data-tab="history"')}</div>` : ''}
      <fieldset${check(locked,'disabled')}>
      <div class="edit-title">
        ${t ? '' : `<label>项目${select('project',editable.map(row => option(row.id,row.name,pid)).join(''))}</label>`}
        <label class="grow">任务标题${input('title',t?.title,'maxlength="160" required placeholder="要完成的工程任务"' + (t ? '' : ' autofocus'))}</label>
        ${sessionField(pid,t ? t.session : defaults.session)}
      </div>
      </fieldset>
      <div class="subtabs">
        ${button('task-tab','任务详情','','data-tab="details"')}
        ${button('task-tab','交付与验收' + (checks.length ? ` <span class="tab-count">${checks.filter(c=>c.done).length}/${checks.length}</span>` : ''),'','data-tab="delivery"')}
        ${t && p.path && !A.offline && !p.archived ? button('task-tab','Git 变更','','data-tab="git"') : ''}
        ${t ? button('task-tab',`协作记录 <span class="tab-count">${events.length}</span>`,'','data-tab="history"') : ''}
      </div>
      <fieldset data-pane="details"${check(locked,'disabled')}>
        <div id="task-progress" aria-live="polite">${A.taskProgress(stored)}</div>
        <div class="form-grid task-meta">
          <label>阶段${select('status',options(C.STATUS,status))}</label>
          <label>优先级${select('priority',optList(C.PRIORITY,t?.priority || 'P2'))}</label>
          <label>责任方${select('role',options(C.ROLE,role))}</label>
          <label>负责人${input('owner',t?.owner,'maxlength="60" placeholder="可选" list="people" autocomplete="off"' + check(role === 'none','disabled'))}</label>
          ${aiFields('',t)}
          <label>截止日${input('due',t?.due,'type="date"')}</label>
          <datalist id="people"></datalist>
        </div>
        ${branchEditor(p,branches)}
        <label>任务说明${area('description',t?.description,4,'maxlength="16000" placeholder="范围、约束或复现步骤"')}</label>
        <label>阻塞原因${area('blocked',t?.blocked,4,'maxlength="1000" placeholder="留空表示未阻塞"')}</label>
      </fieldset>
      <fieldset data-pane="delivery" hidden${check(locked,'disabled')}>
        ${verdict}
        <div class="field-label">验收项 ${gap} ${button('add-check','添加验收项','link')}</div>
        <div id="checks">${(checks.length ? checks : [{}]).map(checkRow).join('')}</div>
        <label>交付结果${area('result',t?.result,4,'maxlength="16000" placeholder="变更、验证命令、结果及剩余风险"')}</label>
        <label>提交号${input('commits',t?.commits.join(' '),'placeholder="多个提交号用空格分隔" class="mono"')}</label>
        <label>产物与参考路径${area('artifacts',t?.artifacts,3,'maxlength="8000" class="mono" placeholder="报告、日志或结果路径，每行一项"')}</label>
        ${t && !locked && status !== 'done' ? button('reply','粘贴 AI 回填','link') : ''}
      </fieldset>
      <div data-pane="git" hidden></div>
      ${t ? `<div data-pane="history" hidden>
        ${locked ? '' : `<label>留言${area('note','',3,'maxlength="20000" placeholder="记录决策、问题或复核意见"')}</label>
          <div class="inline note-tools"><span class="subtle small">记录为人工留言</span>${gap}${button('post-note','添加留言')}</div>`}
        <div class="history">${A.events(events,true)}</div></div>` : ''}`;
    let footer;
    if (run) footer = `<span data-run="${t.id}" role="status" title="${h(run.cwd)}">${h(A.runLabel(run))}</span>` +
      (run.batchId ? button('stop-batch-review','停止整批','link danger',`data-batch-id="${h(run.batchId)}"`) : '') +
      button('stop-run',stopLabel(run),'danger');
    else if (A.offline && p.taskHead) footer = '<span class="subtle">工程任务 · 离线只读</span>' + gap + cancel;
    else if (locked) footer = p.archived ? '<span class="subtle">请先在项目管理中恢复项目</span>' :
      button('delete-task','删除','link danger') + gap + button('archive-task','恢复任务','primary');
    else if (!t) footer = cancel + gap + button('new-check','添加验收项','link') + submit('创建任务');
    else {
      const review = status === 'review', done = status === 'done';
      const actions = button('assign','交给 AI') + button('unblock','解除阻塞') +
        (!review && !A.offline ? button('start-run',status === 'doing' ? '继续执行' : '开始执行','primary') : '') +
        (review && !A.offline && p.path ? button('ai-review','AI 验收') : '') +
        (review ? button('return','退回修改') + button('approve','验收通过') : button('submit-review','提交验收'));
      footer = button('archive-task','归档','link') + button('delete-task','删除','link danger') +
        `<div class="task-actions">${done ? button('reopen','重新打开') : actions}${submit('保存')}</div>`;
    }
    open({ type: 'task-dialog', title: heading, body, footer, tools: t && !run ? button('handoff','复制交接','link') : '',
      onSubmit: () => saveTask('save') });
    A.editor = { id: t?.id, pid, version: t?.version, branches, original: stored, locked, status, runId: run?.id };
    if (run) syncStopButtons(run);
    if (defaults.draft) {
      dirty = true;
      if (field('note')) field('note').value = defaults.note || '';
    }
    chosen();
    switchTab(defaults.tab || (t && (verdict || status === 'review' || status === 'done') ? 'delivery' : 'details'));
    const refreshOwners = bindOwner(field('role'), field('owner'), $('#people'), () => [A.editor.pid]);
    const refreshAI = bindAI(panel,field('owner'),field('role'),() => [A.editor.pid],t);
    const assign = $('[data-do=assign]',panel);
    if (assign) {
      for (const name of ['role','status','blocked','owner']) field(name).addEventListener('input',refreshExecution);
      refreshExecution();
    }
    field('branch').onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); A.guard(addRef); }
    };
    if (!t) field('project').onchange = () => {
      A.editor.pid = Number(val('project'));
      field('session').value = '';
      $('#session-data').innerHTML = sessionOptions(A.editor.pid);
      refreshOwners();
      refreshAI();
      A.editor.branches = [repo(A.editor.pid)?.head].filter(Boolean);
      $('#branch-data').innerHTML = optList(A.branchNames(A.editor.pid));
      field('branch').value = '';
      chosen();
    };
    if (t) history.replaceState(null, '', '#task-' + t.id);
  };

  function refreshExecution() {
    const t = task(id());
    const start = $('[data-do=start-run]',panel);
    const review = $('[data-do=ai-review]',panel);
    const assign = $('[data-do=assign]',panel);
    const ai = val('role') === 'ai';
    const doing = val('status') === 'doing';
    const blocked = !!val('blocked');
    if (assign) {
      assign.textContent = ai || t?.blocked ? '重新指派' : '交给 AI';
      assign.hidden = !t || !!A.runs[t.id] || (!t.blocked && (t.status === 'review' || (ai && !C.canStart(t,A.state.events))));
      $('[data-do=unblock]',panel).hidden = !t?.blocked || !blocked;
      $('[data-do=submit-review], [data-do=approve]',panel).hidden = blocked;
    }
    if (start) start.hidden = !t || !ai || blocked || !!A.runs[t.id] || !C.canStart(t,A.state.events) ||
      t.version !== A.editor.version || val('status') !== t.status || (doing && val('owner') !== t.owner);
    if (review) review.hidden = !t || blocked || !!t.blocked || !!A.runs[t.id] || t.version !== A.editor.version ||
      t.status !== 'review' || val('status') !== 'review';
  }
  A.markStale = () => {
    A.refreshRunMarks();
    for (const el of $$('[data-run]')) {
      const run = A.runs[el.dataset.run];
      if (run) {
        el.textContent = A.runLabel(run);
        if (el.closest('.dialog-foot')) syncStopButtons(run);
      }
    }
    const editor = A.editor;
    if (!editor?.id || !$('#stale')) return;
    if (!task(editor.id) && !dirty && !prompt.open) {
      close();
      panel.replaceChildren();
      A.toast('该任务已被移除');
      return;
    }
    if (!dirty && !saving && !prompt.open && editor.runId !== A.runs[editor.id]?.id) {
      A.openTask(editor.id);
      if (editor.runId) {
        if (task(editor.id).blocked) {
          field('blocked').focus();
          field('blocked').setSelectionRange(0,0);
          field('blocked').scrollTop = 0;
        }
        A.refreshGit(true);
      }
      return;
    }
    const latest = task(editor.id);
    const stale = latest?.version !== editor.version;
    if (stale && latest && !dirty && !saving && !prompt.open &&
        [latest,editor.original].some(t => t.role === 'ai' && t.status === 'doing')) {
      const current = $('[data-pane]:not([hidden])',panel)?.dataset.pane;
      const top = $('.dialog-body',panel).scrollTop;
      const tab = latest.status === editor.original.status ? current : undefined;
      A.openTask(editor.id,{ tab });
      if (tab) $('.dialog-body',panel).scrollTop = top;
      return;
    }
    const progress = $('#task-progress');
    const html = A.taskProgress(latest,{stale});
    if (progress.innerHTML !== html) progress.innerHTML = html;
    refreshExecution();
    const verdict = $('.acceptance-result',panel);
    if (verdict) verdict.hidden = stale || !!A.runs[editor.id];
    $('#stale').hidden = !stale;
  };
  const scopeNames = {project:'项目默认', branch:'分支', worktree:'工作树'};
  const branchText = (pid,name) => name ? `<bdi ${A.theme(pid,name)}>${h(name)}</bdi>` : '';
  function settingsPreview(settings, pid) {
    const {base, missingBase, guide, verify, scope} = settings;
    const baseline = branchText(pid,base);
    return `<details class="settings-preview">
      <summary>生效配置<span class="subtle">${scopeNames[scope]}${base ? `<span class="summary-base"> · 基线 ${baseline}</span>` : ''}</span></summary>
      <dl class="props">
        <dt>比较基线</dt><dd class="mono">${baseline || '自动'}</dd>
        <dt>协作约定</dt><dd class="note">${h(guide || '—')}</dd>
        <dt>验证命令</dt><dd class="note mono">${h(verify || '—')}</dd>
      </dl></details>${missingBase ? `<p class="dirty small split">基线 ${h(missingBase)} 不存在，暂用 ${h(base || '自动选择')}。</p>` : ''}`;
  }
  function planRevision(plan, pid) {
    const base = plan.mode === 'acceptance' && plan.settings?.base;
    const same = base && base === plan.branch;
    const revision = branchText(pid,plan.branch) + (same ? '（基线）' : '') + ' · ' + h(plan.hash.slice(0,10));
    return { revision, base:same ? '' : branchText(pid,base) };
  }
  function runPlan(plan, pid, shared = false) {
    const acceptance = plan.mode === 'acceptance';
    const {revision, base} = planRevision(plan,pid);
    return `<dl class="props run-plan">
        <dt>${acceptance ? '验收主机' : shared ? '执行主机' : '执行工具'}</dt><dd>${acceptance || shared ? '' : h(plan.agent) + ' · '}${h(A.hostLabel(plan.host,plan.machine))}</dd>
        ${!shared && plan.model ? `<dt class="plan-default">模型</dt><dd class="plan-default">${h(plan.model)}</dd>` : ''}
        ${!shared && plan.effort ? `<dt class="plan-default">思考等级</dt><dd class="plan-default">${h(effortLabel(plan.effort))}</dd>` : ''}
        <dt>工程</dt><dd>${h(plan.project)}</dd>
        <dt>开发分支</dt><dd class="mono">${revision}</dd>
        ${base ? `<dt>比较基线</dt><dd class="mono">${base}</dd>` : ''}
        <dt>${plan.create ? '新建工作树' : '工作树'}</dt><dd class="mono">${h(plan.cwd)}</dd>
      </dl>
      ${!acceptance && plan.settings ? settingsPreview(plan.settings,pid) : ''}
      <p class="subtle">${acceptance ? '本次验收将使用你的模型额度，在独立会话中只读核对任务要求、验收项和工程证据。' : '执行将使用你的模型额度，可读取工程内容、修改文件和运行命令。'}${!acceptance && plan.agent === 'Pi' ? 'Pi 使用当前账号权限运行，没有独立的系统沙箱。' : ''}</p>
      ${plan.dirty ? `<label class="inline-check"><input name="allowDirty" type="checkbox" required>
        工作树有 ${plan.dirty} 项未提交改动，${acceptance ? '仍要验收' : '确认在此继续'}</label>` : ''}`;
  }
  async function beginRun(t) {
    const label = $('[data-copied]',panel);
    label.textContent = '正在核对工作树…';
    let plan;
    try {
      plan = await A.request('run/plan',{id:t.id,version:t.version,projectVersion:project(t.projectId).version},125000);
    } finally { label.textContent = ''; }
    const confirmed = await A.ask('开始执行 ' + C.taskCode(t), t.title, '确认执行',runPlan(plan,t.projectId),true);
    if (confirmed) return startPlan(t,plan,confirmed);
  }
  const pendingSessions = new Map();
  A.executeSession = async tasks => {
    C.ensure(!A.offline && A.info.taskSessions,'请启动最新版看板服务并刷新页面后再执行会话');
    const first = tasks[0];
    C.ensure(first?.session && tasks.every(t => t.projectId === first.projectId && t.session === first.session),
      '请选择同一工程的同一会话');
    const p = project(first.projectId);
    const items = tasks.map(({id,version}) => ({id,version}));
    const rows = tasks.map(t => `<div class="batch-review-item split" data-session-task="${t.id}">
      <div><span class="id">${C.taskCode(t)}</span> <strong>${h(t.title)}</strong></div>
      <div class="subtle small">${C.STATUS[t.status]} · 当前负责人　${h(C.owner(t))}</div>
    </div>`).join('');
    const answer = A.ask('执行会话 · ' + tasks.length + ' 项任务',first.session,'确认执行整组',
      `<p>将以下任务交给同一个 AI，在同一工作树、同一次对话中执行。AI 会逐项提交验收或说明阻塞原因，不会提交或推送代码。</p>
      <label>执行工具<select id="session-agent" name="agent" disabled>${A.selectFace}<option>正在识别…</option></select></label>
      ${aiFields('session-')}
      <div id="session-plan" aria-live="polite"></div>${rows}`,true);
    const tool = $('#session-agent',prompt);
    const model = $('#field-session-model',prompt);
    const effort = $('#field-session-effort',prompt);
    const info = $('#session-plan',prompt);
    const start = $('button[type=submit]',prompt);
    start.disabled = true;
    let plan, generation = 0;
    async function prepare() {
      const version = ++generation;
      const agent = tool.value;
      const current = () => tool.isConnected && version === generation && tool.value === agent;
      const body = {items,projectVersion:p.version,agent,model:model.value.trim(),effort:effort.value};
      plan = null;
      start.disabled = true;
      info.innerHTML = '<p class="subtle">正在核对工作树…</p>';
      // A late response from a previous dialog can invalidate this session's plan key.
      const key = JSON.stringify([p.id,first.session]);
      while (pendingSessions.has(key)) await pendingSessions.get(key).catch(() => {});
      if (!current()) return;
      const request = A.request('run/session-plan',body,250000);
      pendingSessions.set(key,request);
      try {
        const next = await request;
        if (!current()) return;
        C.ensure(next.key && next.agent === agent,'请重新核对执行工具和工作树');
        info.innerHTML = runPlan(next,p.id,true);
        A.paintThemes(info);
        plan = next;
        start.disabled = false;
      } catch (error) {
        if (current()) info.innerHTML = `<p class="danger split">${h(error.message)}</p>`;
      } finally { pendingSessions.delete(key); }
    }
    installedTools([p.id]).then(detected => {
      if (!tool.isConnected) return;
      const available = C.AI_TOOLS.filter(agent => !detected || detected.includes(agent));
      if (!available.length) {
        tool.innerHTML = A.selectFace + '<option>未识别到可用的 AI 工具</option>';
        return;
      }
      const preferred = first.role === 'ai' && C.agentName(first.owner);
      const shared = available.includes(preferred) && tasks.every(t => t.role === 'ai' && C.agentName(t.owner) === preferred);
      tool.innerHTML = A.selectFace + optList(available,shared ? preferred : 'Codex');
      tool.disabled = false;
      const common = key => shared && tasks.every(t => t[key] === first[key]) ? first[key] || '' : '';
      model.value = common('model');
      bindAI(prompt,tool,null,() => [p.id],{effort:common('effort')});
      tool.onchange = prepare;
      prepare();
    });
    const confirmed = await answer;
    if (!confirmed) return;
    C.ensure(plan && plan.agent === confirmed.agent,'请重新核对执行工具和工作树');
    const selected = confirmed['session-model'].trim();
    C.ensure(!selected || C.validModel(selected),'模型请填写有效的模型 ID');
    const response = await A.request('run/session-start',{key:plan.key,allowDirty:!!confirmed.allowDirty,
      model:selected,effort:confirmed['session-effort'] || ''},250000);
    if (response.state.revision >= A.state.revision) {
      A.state = response.state;
      A.runs = response.runs;
    }
    A.selection = null;
    A.render();
    A.toast('已启动会话，共 ' + tasks.length + ' 项任务');
  };
  function reviewCandidate(t) {
    const p = project(t.projectId);
    const skip = t.archived || p?.archived ? '已归档' : A.runs[t.id] ? '正在执行' :
      t.status !== 'review' ? '非待验收任务' : t.blocked ? '任务受阻' :
      !p?.path ? '未绑定工程目录' : !t.branches.length ? '未关联开发分支' : '';
    return { t, p, skip };
  }
  function batchReviewPlan(rows) {
    const ready = rows.filter(row => row.plan);
    const skipped = rows.filter(row => !row.plan);
    const dirty = ready.filter(row => row.plan.dirty).length;
    const contexts = ready.map(({plan,p}) => {
      const {revision, base} = planRevision(plan,p.id);
      const defaults = [plan.model, plan.effort && effortLabel(plan.effort)].filter(Boolean).join(' · ');
      return `<div class="subtle">${h(plan.project)} · ${h(A.hostLabel(plan.host,plan.machine))}${defaults ? `<span class="plan-default"> · ${h(defaults)}</span>` : ''}</div>
        <div class="mono">${revision}${base ? ' · 基线 ' + base : ''}</div>
        <div class="mono muted">${h(plan.cwd)}</div>
        ${plan.dirty ? `<div class="small dirty">${plan.dirty} 项未提交改动</div>` : ''}`;
    });
    const shared = contexts.length > 1 && contexts.every(value => value === contexts[0]);
    const detail = ({ t, p, plan, skip },index) => {
      return `<div class="batch-review-item split" data-review-task="${t.id}" data-review-state="${plan ? 'ready' : 'skipped'}">
        <div><span class="id">${C.taskCode(t)}</span> <strong>${h(t.title)}</strong></div>
        ${plan ? (shared ? '' : contexts[index]) : `<div class="subtle">${h(p?.name)} · ${h(skip)}</div>`}
      </div>`;
    };
    return `<p data-review-ready>${ready.length} 项将验收${skipped.length ? '，跳过 ' + skipped.length + ' 项' : ''}</p>
      ${ready.length ? '<p class="subtle">每项验收会使用模型额度，在独立只读会话中仅核对原要求和交付证据。</p>' : ''}
      ${ready.length > 1 && !A.info.reviewConcurrency ? '<p class="dirty small">当前服务逐项验收，重启看板服务后可选择并行上限。</p>' : ''}
      ${shared ? `<div class="batch-review-item split">${contexts[0]}</div>` : ''}
      ${ready.map(detail).join('')}
      ${dirty ? `<label class="inline-check"><input name="allowDirty" type="checkbox" required>
        ${dirty} 项任务的工作树有未提交改动，仍要验收</label>` : ''}
      ${skipped.length ? `<h3>跳过原因</h3>${skipped.map(detail).join('')}` : ''}`;
  }
  // A new plan supersedes the last key for that task. Finish any request
  // from a dismissed dialog before asking for another key for the same task.
  const pendingReviews = new Map();
  async function reviewPlan({ t,p },agent,current) {
    while (pendingReviews.has(t.id)) await pendingReviews.get(t.id).catch(() => {});
    if (!current()) return;
    const request = A.request('run/plan',{id:t.id,version:t.version,projectVersion:p.version,mode:'acceptance',agent},125000);
    pendingReviews.set(t.id,request);
    try {
      const next = await request;
      C.ensure(next.mode === 'acceptance' && next.agent === agent,'验收方式不匹配，请更新并重启看板服务');
      return next;
    } finally { pendingReviews.delete(t.id); }
  }
  async function beginAcceptance(t) {
    return confirmAcceptance([t],false);
  }
  A.reviewSession = tasks => confirmAcceptance(tasks,true,tasks[0]?.session);
  async function confirmAcceptance(tasks,batch,session) {
    const entries = tasks.map(reviewCandidate);
    const eligible = entries.filter(row => !row.skip);
    C.ensure(eligible.length <= 100,'每批最多验收 100 项任务，请减少选择后重试');
    const ids = [...new Set(eligible.map(({t})=>t.projectId))];
    const owners = new Set(eligible.map(({t})=>t.role === 'ai' && C.agentName(t.owner)));
    const preferred = owners.size === 1 && [...owners][0] || 'Codex';
    const title = batch ? '批量 AI 验收' : 'AI 验收 ' + C.taskCode(tasks[0]);
    const limits = batch && eligible.length > 1 && A.info.reviewConcurrency;
    const reviewer = `<label>验收工具<select id="review-agent" name="agent" disabled>${A.selectFace}<option>正在识别…</option></select></label>`;
    const controls = limits ? `<div class="form-grid review-controls">${reviewer}
      <label>并行上限<select id="review-concurrency" name="concurrency" disabled>${A.selectFace}<option>核对中…</option></select></label>
      </div>` : reviewer;
    const summary = session ? '会话 · ' + session : batch ? '' : tasks[0].title;
    const answer = A.ask(title,summary,'开始验收',
      `${controls}
      <label id="review-settings" class="inline-check" hidden><input type="checkbox" name="custom">本次验收指定模型和思考等级</label>
      <div id="review-options" hidden>${aiFields('review-')}</div>
      <div id="review-plan" aria-live="polite"></div>
      <div>通过后标记已完成，确认未完成则退回。证据不足时保留待验收，可人工复核。</div>`,true);
    const tool = $('#review-agent',prompt);
    const concurrency = $('#review-concurrency',prompt);
    let preferredLimit = limits?.default;
    if (concurrency) concurrency.onchange = () => { preferredLimit = Number(concurrency.value); };
    const info = $('#review-plan',prompt);
    const start = $('button[type=submit]',prompt);
    start.disabled = true;
    const custom = $('#review-settings input',prompt);
    let bound = false;
    custom.onchange = () => {
      $('#review-options',prompt).hidden = !custom.checked;
      if (!bound && custom.checked) {
        bindAI(prompt,tool,null,()=>ids);
        bound = true;
      }
    };
    let plans = [], loading = false, generation = 0;
    async function prepare() {
      const agent = tool.value;
      const version = generation;
      const current = () => tool.isConnected && generation === version && tool.value === agent;
      loading = start.disabled = true;
      plans = [];
      info.innerHTML = '<p class="subtle">正在核对工作树…</p>';
      const rows = entries.map(row => ({...row}));
      const queue = rows.filter(row => !row.skip);
      let completed = 0;
      async function inspect() {
        while (current() && queue.length) {
          const row = queue.shift();
          try { row.plan = await reviewPlan(row,agent,current); }
          catch (error) { row.skip = error.message; }
          if (current() && batch) info.firstChild.textContent = '正在核对工作树 ' + (++completed) + '/' + eligible.length;
        }
      }
      await Promise.all(Array.from({ length:Math.min(3,queue.length) },inspect));
      loading = false;
      if (!tool.isConnected) return;
      if (!current()) return prepare();
      plans = rows.map(row => row.plan).filter(Boolean);
      if (concurrency) {
        const max = Math.min(plans.length,limits.max);
        concurrency.disabled = max < 2;
        concurrency.innerHTML = A.selectFace + (max ? Array.from({length:max},(_,i) =>
          option(i+1,i ? (i+1) + ' 项' : '1 项（串行）',Math.min(preferredLimit,max))).join('') : '<option>—</option>');
      }
      info.innerHTML = batch ? batchReviewPlan(rows) : plans.length ? runPlan(plans[0],rows[0].p.id) :
        `<p class="danger split">${h(rows[0].skip)}</p>`;
      A.paintThemes(info);
      start.disabled = !plans.length;
    }
    const detected = await installedTools(ids);
    if (!tool.isConnected) return;
    const available = C.REVIEWERS.filter(agent => detected?.includes(agent));
    // On partial outages each task still has an independent checked plan.
    tool.innerHTML = A.selectFace + optList(available.length ? available : C.REVIEWERS,preferred);
    tool.disabled = !eligible.length;
    $('#review-settings',prompt).hidden = !eligible.length;
    // Even switching back to the original tool invalidates a pass whose
    // workers may already have stopped before reaching the end of the queue.
    tool.onchange = () => {
      generation++;
      if (!loading) prepare();
    };
    prepare();
    const confirmed = await answer;
    if (!confirmed) return;
    C.ensure(plans.length && plans.every(plan => plan.agent === confirmed.agent),'请重新核对验收工具和工作树');
    if (confirmed.custom) {
      const model = confirmed['review-model'].trim();
      C.ensure(!model || C.validModel(model),'模型请填写有效的模型 ID');
      confirmed.reviewOptions = { agent:confirmed.agent, model, effort:confirmed['review-effort'] || '' };
    }
    if (!batch) return startPlan(tasks[0],plans[0],confirmed);
    const response = await A.request('run/batch',{keys:plans.map(plan => plan.key),concurrency:Number(confirmed.concurrency || 1),
      allowDirty:!!confirmed.allowDirty,reviewOptions:confirmed.reviewOptions});
    A.selection = null;
    A.runs = response.runs;
    A.render();
    A.toast('已安排 ' + plans.length + ' 项验收，结果见协作记录');
  }
  async function startPlan(t,plan,confirmed) {
    const label = $('[data-copied]',panel);
    label.textContent = '正在启动…';
    const form = $('#panel-form');
    form.inert = true;
    const response = await A.request('run/start',{key:plan.key,allowDirty:!!confirmed.allowDirty,reviewOptions:confirmed.reviewOptions})
      .finally(() => { label.textContent = ''; form.inert = false; });
    if (response.state.revision >= A.state.revision) {
      A.state = response.state;
      A.runs = response.runs;
    }
    A.render();
    A.openTask(t.id);
  }
  function stopLabel(run) {
    return run?.sessionRunId ? '停止整组' : run?.mode === 'acceptance' ? '停止验收' : '停止执行';
  }
  function remainingReviews(batchId) {
    return Object.values(A.runs).filter(r=>r.batchId === batchId && !r.stopping && !r.finishing).length;
  }
  function syncStopButtons(run) {
    const stop = $('[data-do=stop-run]',panel);
    stop.disabled = !!(run.stopping || run.finishing);
    const batch = $('[data-do=stop-batch-review]',panel);
    if (!batch) return;
    batch.hidden = remainingReviews(batch.dataset.batchId) < 2;
    stop.textContent = batch.hidden ? stopLabel(run) : '停止本项';
  }
  A.stopSession = (id,run) => stopRun(id,run.id);
  async function stopRun(id,runId) {
    const run = A.runs[id];
    C.ensure(run && run.id === runId,'本次执行已结束，请刷新');
    const review = run.mode === 'acceptance';
    const action = stopLabel(run);
    const title = run.sessionRunId ? '停止整组执行？' : action + ' ' + C.taskCode(task(id)) + '？';
    const warning = run.sessionRunId ? `将停止同一对话中的全部 ${run.sessionSize} 项任务，保留工作树中已有的改动。` :
      review ? '任务将保留在待验收。' : '保留工作树中已有的改动。';
    if (!await A.ask(title,warning,action,'',true)) return;
    await submitStop({id,runId},run);
  }
  async function stopBatchReview(batchId) {
    const run = A.runs[id()];
    const count = remainingReviews(batchId);
    C.ensure(run?.batchId === batchId && count > 1,'批次已变化，请重新核对验收进度');
    if (!await A.ask('停止整批验收？',`本批正在验收或排队的 ${count} 项任务将留在待验收。已进入写回的结论保留。`,'停止整批','',true)) return;
    await submitStop({batchId},run);
  }
  async function submitStop(target,run) {
    const response = await A.request('run/stop',target);
    A.runs = response.runs;
    if (run.sessionRunId || run.mode === 'acceptance' || A.markFilter()) A.refreshView();
    // Queued reviews disappear immediately, before the next poll.
    if (A.editor?.runId === run.id && !A.runs[id()]) A.openTask(id());
    A.markStale();
  }
  function collect() {
    addRef();
    const session = val('session');
    const checks = $$('.check-row',panel).map(row => ({
      text: $('input[type=text]',row).value.trim(), done: $('input[type=checkbox]', row).checked
    })).filter(c => c.text);
    return {
      title: val('title'), priority: val('priority'), status: val('status'), role: val('role'),
      ...(session || A.editor.original?.session !== undefined ? {session} : {}),
      owner: val('role') === 'none' ? '' : val('owner'), due: val('due'), description: val('description'),
      model: field('model').disabled ? '' : val('model'), effort: field('effort').disabled ? '' : val('effort'),
      blocked: val('blocked'), branches: A.editor.branches, checks, result: val('result'),
      artifacts: val('artifacts'), commits: split(val('commits'))
    };
  }
  function hasChange(data, old) {
    return !old || Object.entries(data).some(([k,v]) => JSON.stringify(v) !== JSON.stringify(old[k]));
  }

  function brief(t, mode) {
    const p = project(t.projectId);
    return T.details(A.state,t,{ ...A.info, repo: repo(p.id), target: A.profiles.find(c => c.name === p.host)?.target,
      remoteReply: mode === 'remote', inProject: mode === 'project' });
  }
  async function handoff(t) {
    const p = project(t.projectId);
    const mode = p.taskHead ? 'project' : p.host || A.offline ? 'remote' : 'local';
    const raw = brief(t,mode);
    const result = await A.ask('交接任务 ' + C.taskCode(t),'','复制交接',
      `<div class="inline"><label class="grow">交接方式<select name="mode" id="brief-mode">${A.selectFace}
        ${p.taskHead ? option('project','工程内更新任务',mode) : ''}
        ${option('remote','返回 JSON，人工确认回填',mode)}
        ${A.offline ? '' : option('local','本机 AI 命令行',mode)}</select></label>
        <button id="save-brief" type="button">下载 Markdown</button></div>
        <label>交接内容<textarea name="brief" id="brief-text" rows="13" readonly>${h(raw)}</textarea></label>`);
    if (result) {
      await A.copy(result.brief, '交接内容已复制');
    }
  }
  prompt.addEventListener('change', e => {
    if (e.target.id === 'brief-mode') $('#brief-text').value = brief(task(id()),e.target.value);
  });
  prompt.addEventListener('click', e => {
    if (e.target.id === 'save-brief') A.download('task-' + id() + '.md',$('#brief-text').value,'text/markdown');
  });

  async function saveTask(op) {
    const editor = A.editor;
    const old = editor.original;
    if (editor.locked) { if (op === 'handoff') return handoff(editor.original); return; }
    if (op === 'handoff' && !dirty) return handoff(old);
    if (!field('title').reportValidity()) return;
    const data = collect();
    if (data.session || old?.session) requireSessionSupport();
    const diff = hasChange(data,old);
    let note = val('note');
    let type = old ? 'task.edit' : 'task.add';
    const action = { id: editor.id, version: editor.version, projectId: editor.pid, actor: '人工' };
    if (op === 'handoff' && (diff || note) && !await A.ask('保存后生成交接内容？', '交接会包含当前填写的修改。','保存并继续')) return;
    if (op === 'post-note' && !note) { field('note').focus(); throw new Error('请填写留言'); }
    if (op === 'ai-review') {
      C.ensure(old.status === 'review' && data.status === 'review' && !old.blocked && !data.blocked,
        '只能验收未阻塞的待验收任务');
      if (!data.branches.length) { switchTab('details'); field('branch').focus(); throw new Error('请先关联开发分支'); }
      if (!dirty || (!diff && !note)) return beginAcceptance(old);
      if (!await A.ask('保存任务修改？','AI 将按保存后的任务要求和交付内容验收。','保存并继续')) return;
    } else if (op === 'start-run') {
      C.ensure(!data.blocked, '请先解除阻塞');
      C.ensure(C.canStart(old,A.state.events) && data.status === old.status && (data.status !== 'doing' || data.owner === old.owner),
        '请先核对当前认领状态，不能重复执行');
      if (!data.branches.length) { switchTab('details'); field('branch').focus(); throw new Error('请先关联开发分支'); }
      if (!diff && !note) return beginRun(old);
      if (!await A.ask('保存任务修改？','保存后核对工程和开发分支。','保存并继续')) return;
    } else if (op === 'unblock') {
      if ((diff || note) && !await A.ask('解除阻塞并保存修改？','','保存并解除')) return;
      data.blocked = '';
    } else if (op === 'assign') {
      const reassign = data.role === 'ai' || !!old.blocked;
      const role = reassign && data.role === 'human' ? 'human' : 'ai';
      const independent = old.role === 'ai' && old.status === 'doing' &&
        !['paused','returned'].includes(C.executionState(old,A.state.events));
      const answer = A.ask(reassign ? '重新指派' : '交给 AI','','确认指派',
        `${reassign ? `<label>责任方${select('assign-role',options({ai:C.ROLE.ai,human:C.ROLE.human},role))}</label>` : ''}
        <label>负责人<input name="agent" maxlength="60" list="agents" autocomplete="off" value="${h(role === data.role && data.owner || (role === 'ai' ? 'Codex' : ''))}" required></label>
        <datalist id="agents"></datalist>${aiFields('assign-',data)}
        ${independent ? '<label class="inline-check"><input type="checkbox" required>已确认原会话结束，将任务改回待处理</label>' : ''}
        ${data.blocked ? '<label class="inline-check"><input type="checkbox" name="unblock">同时解除阻塞</label>' : ''}`);
      const owner = $('[name=agent]',prompt), roleField = $('#field-assign-role',prompt);
      bindOwner(roleField,owner,$('#agents',prompt),() => [editor.pid]);
      bindAI(prompt,owner,roleField,() => [editor.pid],data);
      const reply = await answer;
      if (!reply) return;
      data.role = reply['assign-role'] || 'ai';
      data.owner = reply.agent.trim();
      C.ensure(data.owner,'请指定负责人');
      data.model = reply['assign-model']?.trim() || '';
      data.effort = reply['assign-effort'] || '';
      if (reply.unblock) data.blocked = '';
      if (independent || old.status === 'review' || (data.status === 'doing' && old.role !== data.role)) data.status = 'todo';
      note = [note,'交接给 ' + data.owner].filter(Boolean).join('\n');
    } else if (op === 'submit-review') {
      if (!data.result) { switchTab('delivery'); field('result').focus(); throw new Error('请先填写交付结果'); }
      type = 'task.submit';
    } else if (op === 'approve') {
      const missing = data.checks.filter(c => !c.done).length;
      const response = await A.ask('确认验收通过？', missing ? '仍有 ' + missing + ' 项未勾选，请确认是否按当前结果完成。' : '', '通过并完成',
        `<label>验收意见${area('review',note,3,'placeholder="可选" maxlength="20000"')}</label>`);
      if (!response) return;
      type = 'task.approve';
      note = response.review;
    } else if (op === 'return') {
      const response = await A.ask('退回修改','','退回进行中',
        `<label>退回原因${area('reason',note,4,'required maxlength="20000" autofocus')}</label>`);
      if (!response) return;
      type = 'task.return';
      note = response.reason;
    } else if (op === 'reopen') data.status = 'todo';
    else if (!diff && note) type = 'task.note';
    else if (!diff && !note) {
      if (op === 'handoff') return handoff(old);
      close();
      return;
    }
    if (data.status === 'done' && old?.status !== 'done' && data.checks.some(c=>!c.done) && type !== 'task.approve') {
      if (!await A.ask('还有未勾选的验收项', '仍将任务标为已完成？', '标为完成', '', true)) return;
    }
    const event = await A.save({ ...action, type, data, note });
    const updated = task(event.taskId);
    dirty = false;
    A.render();
    if (['start-run','ai-review','assign','unblock','handoff','post-note'].includes(op)) {
      A.openTask(updated.id,{ tab: op === 'post-note' ? 'history' : op === 'ai-review' ? 'delivery' : 'details' });
      if (op === 'ai-review') return beginAcceptance(updated);
      if (op === 'start-run') return beginRun(updated);
      if (op === 'handoff' || (op === 'assign' && A.offline)) await handoff(updated);
      return;
    }
    close();
    if (!old && !A.filtered().some(t => t.id === updated.id) && A.view === 'board') {
      A.filter = A.cleanFilter();
      if (A.expandedLane !== updated.status) A.expandedLane = '';
      if (A.pid) A.pid = updated.projectId;
      A.render();
    }
    A.toast(A.taskLabel(updated) + ' ' + (old ? '已保存' : '已创建'));
  }

  function changeValue(key, fields) {
    const value = fields[key];
    if (key === 'role') return [C.owner(fields),fields.model,fields.effort].filter(Boolean).join(' · ');
    if (key === 'status') return C.STATUS[value];
    if (key === 'checks') return value.map(c => (c.done ? '[x] ' : '[ ] ') + c.text).join('\n') || '无';
    if (Array.isArray(value)) return value.join('、') || '无';
    return String(value || '空');
  }
  async function mergeDraft() {
    const original = A.editor.original;
    const draft = collect();
    const note = val('note');
    await A.load();
    const latest = task(original.id);
    C.ensure(!project(original.projectId)?.archived,'请先恢复项目');
    const { merged, conflicts, updated, kept } = C.reconcile(original,draft,latest);
    const body = `<div class="merge-summary">
        <p>最新修改　${h(updated.join('、') || '无独立字段')}</p>
        <p>保留草稿　${h(kept.join('、') || '无独立字段')}</p></div>
        ${conflicts.map(c=>`<div class="conflict">
          <h3>${h(c.label)}</h3>
          <dl class="props">
            <dt>初始值</dt><dd class="note">${h(changeValue(c.key,c.base))}</dd>
            <dt>最新值</dt><dd class="note">${h(changeValue(c.key,c.current))}</dd>
            <dt>我的草稿</dt><dd class="note">${h(changeValue(c.key,c.local))}</dd>
          </dl><label><select name="${c.key}" aria-label="${h(c.label)}保留版本" required>${A.selectFace}
            <option value="">选择要保留的版本</option><option value="current">使用最新值</option>
            <option value="local">保留我的草稿</option></select></label></div>`).join('')}`;
    const answer = await A.ask('核对修改 ' + C.taskCode(original),'合并后可以继续编辑，保存时才会写入看板。','合并到草稿',body);
    if (!answer) return;
    C.ensure(task(original.id)?.version === latest.version,'核对期间任务又有更新，请重新核对',409);
    for (const conflict of conflicts) Object.assign(merged,conflict[answer[conflict.key]]);
    A.openTask(original.id,{draft:merged,note,tab:'details'});
    $('[data-copied]',panel).textContent = '已合并到草稿';
    A.refreshView();
  }
  async function fillReply() {
    const t = A.editor.original;
    if (hasChange(collect(),t) || val('note')) throw new Error('请先保存当前修改，再导入 AI 结果');
    const reply = await A.ask('粘贴 AI 回填', '', '预览',
      `<label>JSON<textarea rows="12" name="json" class="mono" placeholder="${h(JSON.stringify(T.replyTemplate(t),null,2))}" required autofocus></textarea></label>`);
    if (!reply) return;
    const data = T.parseReply(t,reply.json);
    const summary = `<dl class="props"><dt>阶段</dt><dd>${C.STATUS[data.status]}</dd>
      <dt>交付</dt><dd class="note">${h(data.result)}</dd>
      <dt>验收项</dt><dd>${data.checks.filter(c=>c.done).length} / ${data.checks.length}</dd>
      <dt>提交</dt><dd class="mono">${h(data.commits.join(' ') || '—')}</dd>
      <dt>产物</dt><dd class="note">${h(data.artifacts || '—')}</dd>
      <dt>阻塞</dt><dd class="note">${h(data.blocked || '无')}</dd></dl>`;
    if (!await A.ask('确认回填 ' + C.taskCode(t), '', '确认写入',summary)) return;
    await A.save({ type: data.blocked ? 'task.edit' : 'task.submit', id: t.id, version: t.version,
      data, actor: '人工 · AI 回填', note: data.result });
    close();
    A.render();
    A.toast('已回填 ' + A.taskLabel(t));
  }
  async function archiveTask() {
    const t = A.editor.original;
    if (!await A.ask((t.archived ? '恢复' : '归档') + '任务 ' + C.taskCode(t) + '？',
      dirty ? '当前未保存的编辑将丢失。' : t.title, t.archived ? '恢复' : '归档', '', true)) return;
    await A.save({ type: 'task.archive', version: t.version, id: t.id });
    close();
    A.render();
    A.toast(t.archived ? '任务已恢复' : '任务已归档，可在“已归档”中恢复');
  }

  function confirmDelete(title, detail, linked, clear = false, names = '') {
    const git = linked ? (clear ? '将清空对应仓库 board/tasks 分支中的 tasks.jsonl。' : '将从 board/tasks 中移除所选任务。') : '';
    const keep = clear ? '保留工程目录、源代码和既有 Git 历史。' : linked ? '保留既有 Git 历史。' : '';
    return A.ask(title, detail + '\n相关协作记录和自动备份中的对应内容也将清除，无法撤销。' + git + keep,
      '永久删除', names ? `<p class="question-text">${h(names)}</p>` : '', true);
  }
  async function deleteTask() {
    const t = A.editor.original;
    if (!await confirmDelete('永久删除任务 ' + C.taskCode(t) + '？', t.title, project(t.projectId).taskHead)) return;
    await A.save({ type: 'task.delete', id: t.id, version: t.version });
    close();
    panel.replaceChildren();
    A.render();
    A.toast('任务已删除');
  }

  function batchFields(tasks) {
    const keep = option('', '不修改');
    const pid = tasks.every(t => t.projectId === tasks[0].projectId) ? tasks[0].projectId : null;
    const fields = `<div class="form-grid two batch-fields">
      <label>阶段${select('batch-status', keep + options(C.STATUS))}</label>
      <label>优先级${select('batch-priority', keep + optList(C.PRIORITY))}</label>
      <label>责任方${select('batch-role', keep + options(C.ROLE))}</label>
      <label>负责人${input('batch-owner', '', 'maxlength="60" placeholder="可选" list="batch-people" autocomplete="off" disabled')}</label>
      <datalist id="batch-people"></datalist>
      ${aiFields('batch-')}
      <label>截止日${input('batch-due', '', 'type="date"')}</label>
      <label class="inline-check check"><input type="checkbox" name="clear-due">清除截止日</label>
      ${sessionField(pid,'',true)}
      <label class="inline-check check"><input type="checkbox" name="clear-session">移出会话</label>
    </div>`;
    const reply = A.ask('批量修改 ' + tasks.length + ' 项任务', pid ? '' : '同名会话按项目分别分组。', '应用修改', fields);
    const form = $('#confirm-form');
    const value = name => form.elements.namedItem(name);
    bindOwner(value('batch-role'), value('batch-owner'), $('#batch-people'), () => tasks.map(t => t.projectId));
    bindAI(form,value('batch-owner'),value('batch-role'),() => tasks.map(t => t.projectId));
    const update = () => {
      const role = value('batch-role').value;
      value('batch-owner').placeholder = !role ? '不修改' : role === 'none' ? '清除负责人' : '留空则清除姓名';
      value('batch-due').disabled = value('clear-due').checked;
      value('batch-session').disabled = value('clear-session').checked;
      $('button[type=submit]', form).disabled = !role && !value('batch-status').value &&
        !value('batch-priority').value && !value('batch-due').value && !value('clear-due').checked &&
        !value('batch-session').value.trim() && !value('clear-session').checked;
    };
    form.oninput = update;
    update();
    return reply;
  }
  function selectedRows() {
    const rows = A.selectable().filter(row => A.selection.has(row.id));
    C.ensure(rows.length && rows.length === A.selection.size && rows.every(row => A.selection.get(row.id) === row.version),
      '所选内容已变更，请重新选择', 409);
    return rows;
  }
  A.manageTasks = async op => {
    const tasks = selectedRows();
    if (op === 'ai-review') return confirmAcceptance(tasks,true);
    const count = tasks.length;
    const label = { edit:'修改', archive:'归档', restore:'恢复', delete:'删除' }[op];
    const data = {};
    if (op === 'edit') {
      const answer = await batchFields(tasks);
      if (!answer) return;
      for (const name of ['status','priority','role','due']) {
        if (answer['batch-' + name]) data[name] = answer['batch-' + name];
      }
      if (data.role) data.owner = answer['batch-owner']?.trim() || '';
      if (data.role === 'ai') {
        data.model = answer['batch-model']?.trim() || '';
        data.effort = answer['batch-effort'] || '';
      }
      if (answer['clear-due']) data.due = '';
      const session = answer['batch-session']?.trim();
      if (session || answer['clear-session']) {
        requireSessionSupport();
        data.session = answer['clear-session'] ? '' : session;
      }
      const pending = tasks.filter(t => t.status !== 'done' && t.checks.some(c => !c.done)).length;
      if (data.status === 'done' && pending && !await A.ask('验收项尚未全部勾选',
        pending + ' 项任务仍有未勾选的验收项，仍要标为已完成？', '标为完成', '', true)) return;
    } else {
      const list = tasks.slice(0, 5).map(t => A.taskLabel(t) + '  ' + t.title).join('\n') + (count > 5 ? '\n…' : '');
      const title = label + '所选 ' + count + ' 项任务？';
      const confirmed = op === 'delete' ? await confirmDelete('永久' + title, list, tasks.some(t => project(t.projectId).taskHead))
        : await A.ask(title, list, label, '', true);
      if (!confirmed) return;
    }
    return saveBatch({ type: 'task.batch', op, data }, tasks, label);
  };

  async function saveBatch(action, rows, label) {
    const projects = action.type === 'project.batch';
    const unit = projects ? ' 个项目' : ' 项任务';
    const count = rows.length;
    const groups = new Map();
    for (const row of rows) {
      const p = projects ? row : project(row.projectId);
      C.ensure(p, '所属项目已变更，请重新选择', 409);
      // Archiving or restoring projects changes only the board. Git writes
      // require one guarded transaction per independent task branch.
      const key = p.taskHead && (!projects || action.op === 'delete') ? p.id : 0;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ id: row.id, version: row.version });
    }
    if (groups.size === 2 && groups.has(0)) {
      const local = groups.get(0);
      groups.delete(0);
      const [pid] = groups.keys();
      groups.set(pid, groups.get(pid).concat(local));
    }
    let completed = 0;
    $('#main').inert = true;
    try {
      if (groups.size > 1) await A.load();
      const proposed = C.apply(A.state, { ...action, items: [...groups.values()].flat() });
      if (proposed === A.state) return A.toast('所选任务无需修改');
      for (const [pid, items] of groups) {
        try {
          const progress = $('#selection-count');
          C.ensure(progress && A.selection, '列表已更新，请重新选择', 409);
          progress.textContent = '正在处理 ' + completed + '/' + count + unit;
          await A.save({ ...action, items });
          // Each purge advances the revision once. Do not silently include any
          // unrelated changes that arrived after the deletion was confirmed.
          if (projects && action.op === 'delete') action.revision++;
          completed += items.length;
          for (const item of items) A.selection?.delete(item.id);
        } catch (error) {
          A.render();
          const part = groups.size > 1 ? '已处理 ' + completed + '/' + count + unit + '，' +
            (project(pid)?.name || (projects ? '桌面项目' : '桌面任务')) + '处理失败。' : '';
          throw new C.BoardError(part + error.message, error.status);
        }
      }
    } finally {
      $('#main').inert = false;
    }
    A.selection = null;
    if (action.op === 'delete') panel.replaceChildren();
    A.render();
    A.toast('已' + label + ' ' + count + unit);
    if (projects) A.refreshGit(true);
  }
  function colorField() {
    return `<div class="color-field" id="color-field">
      <div class="field-label"><label for="field-color">主题色</label>${gap}
        <button type="button" class="link small" hidden>恢复自动</button></div>
      <label class="color-picker">
        ${input('color','#000000','type="color" aria-label="项目主题色"')}
        <span></span>
      </label>
    </div>`;
  }
  // The native picker requires sRGB hex. Sample the same CSS as the board
  // so opening it in automatic mode starts at the displayed shade.
  function pickerHex(el) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = getComputedStyle(el).color;
    ctx.fillRect(0,0,1,1);
    return '#' + Array.from(ctx.getImageData(0,0,1,1).data.slice(0,3),v => v.toString(16).padStart(2,'0')).join('');
  }
  function bindColor(p) {
    const picker = field('color');
    const label = picker.nextElementSibling;
    const reset = $('button',picker.closest('.color-field'));
    let selected;
    function set(color) {
      selected = color || '';
      reset.hidden = !color;
      if (color) {
        picker.value = color;
        label.textContent = color.toUpperCase();
      } else {
        label.innerHTML = `<span ${A.defaultTheme(p?.id || A.state.nextProject)}>自动</span>`;
        picker.value = pickerHex(label.firstElementChild);
      }
    }
    picker.oninput = () => set(picker.value);
    reset.onclick = () => {
      set('');
      dirty = true;
      picker.focus();
    };
    set(p?.color);
    return { get value() { return selected; }};
  }

  function overrideFields() {
    return `<section id="project-override" hidden>
      <div id="scope-empty" class="empty" hidden></div>
      <div id="scope-controls">
        <div class="field-label"><label for="field-scope-target" id="scope-label"></label>${gap}
          <button type="button" class="link small" id="scope-reset" hidden>恢复继承</button></div>
        ${select('scope-target','','class="mono" data-skip="true"')}
        <div id="scope-context" class="mono subtle split"></div>
        <div class="form-grid two">
          <label>比较基线${select('scope-base','','class="mono"')}</label>
          <label>约定方式${select('scope-mode',options({append:'补充上级约定',replace:'替换上级约定'}))}</label>
        </div>
        <label>协作约定${area('scope-guide','',4,'maxlength="5000" placeholder="留空继承，可填写目录、环境要求和开发规范"')}</label>
        <label>验证命令${area('scope-verify','',2,'class="mono" maxlength="2000" placeholder="留空继承，每行一条"')}</label>
        <div id="scope-preview"></div>
      </div>
    </section>`;
  }

  // Keep edits for every target in this dialog until the single project save.
  function bindProjectSettings(p, overrides) {
    const picker = field('scope-target');
    const picked = {};
    let scope, target, branch, worktree;
    const configured = row => row?.base || row?.guide || row?.verify;
    const key = value => scope === 'worktree' ? C.treeKey(value) : value;
    const find = value => overrides.find(row => row.scope === scope && key(row.target) === key(value));
    const defaults = () => ({ base:val('base'), guide:val('guide'), verify:val('verify'), overrides });
    const names = () => repo(p.id)?.branches || [];
    const trees = () => repo(p.id)?.worktrees?.filter(t => t.branch !== 'board/tasks' && !t.prunable) || [];
    function preview() {
      const box = $('#scope-preview');
      const expanded = $('details',box)?.open;
      box.innerHTML = settingsPreview(C.settingsFor(defaults(),branch,repo(p.id),worktree),p.id);
      A.paintThemes(box);
      if (expanded) $('details',box).open = true;
      $('#scope-reset').hidden = !configured(find(target));
    }
    function showTarget() {
      target = picked[scope] = picker.value;
      picker.title = target;
      const byBranch = scope === 'branch';
      const tree = trees().find(t => byBranch ? t.branch === target : key(t.path) === key(target));
      branch = byBranch ? target : tree?.branch;
      worktree = byBranch ? '' : target;
      const row = find(target);
      const parent = C.settingsFor(defaults(),byBranch ? '' : branch,repo(p.id),'');
      const bases = [...new Set([...names().filter(b => b.hash).map(b => b.name),row?.base].filter(Boolean))];
      field('scope-base').innerHTML = A.selectFace + option('','继承 · ' + (parent.base || '自动'),row?.base || '') + optList(bases,row?.base);
      field('scope-mode').value = row?.mode || 'append';
      field('scope-guide').value = row?.guide || '';
      field('scope-verify').value = row?.verify || '';
      $('#scope-context').textContent = byBranch ? tree?.path || '未检出工作树'
        : !tree ? '未找到此工作树' : branch ? '当前分支 · ' + branch : '分离 HEAD';
      preview();
    }
    function label(value) {
      return value + (configured(find(value)) ? '　· 已配置' : '');
    }
    function switchScope(next) {
      scope = next;
      for (const tab of $$('[data-scope]',panel)) tab.setAttribute('aria-pressed',String(tab.dataset.scope === scope));
      $('#project-default').hidden = scope !== 'project';
      $('#project-override').hidden = scope === 'project';
      $('.dialog-body',panel).scrollTop = 0;
      if (scope === 'project') return;
      const byBranch = scope === 'branch';
      const saved = overrides.filter(row => row.scope === scope && configured(row)).map(row => row.target);
      const choices = byBranch ? A.branchNames(p.id).filter(name => name !== 'board/tasks' && !A.branch(p.id,name)?.remote)
        : trees().map(t => t.path);
      const targets = new Map([...saved,...choices].map(value => [key(value),value]));
      $('#scope-empty').hidden = !!targets.size;
      $('#scope-empty').textContent = '暂无可配置的' + scopeNames[scope];
      $('#scope-controls').hidden = !targets.size;
      if (!targets.size) return;
      $('#scope-label').textContent = byBranch ? '开发分支' : '工作树目录';
      const selected = picked[scope] && targets.get(key(picked[scope]));
      picker.innerHTML = A.selectFace + [...targets.values()].map(value => option(value,label(value),selected)).join('');
      showTarget();
    }
    function saveDraft() {
      const old = find(target);
      const row = {scope, target, base:val('scope-base'), mode:val('scope-mode'), guide:val('scope-guide'), verify:val('scope-verify')};
      // Retain legacy swatches when editing a branch, even after clearing its settings.
      if (old?.color || configured(row)) {
        if (old) Object.assign(old,row);
        else overrides.push(row);
      } else if (old) overrides.splice(overrides.indexOf(old),1);
      const selected = picker.selectedOptions[0];
      if (selected.textContent !== label(target)) selected.textContent = label(target);
      preview();
    }
    for (const tab of $$('[data-scope]',panel)) tab.onclick = () => switchScope(tab.dataset.scope);
    picker.onchange = showTarget;
    for (const name of ['scope-base','scope-mode','scope-guide','scope-verify']) field(name).oninput = saveDraft;
    $('#scope-reset').onclick = () => {
      const row = find(target);
      if (row?.color) overrides[overrides.indexOf(row)] = {scope, target, color:row.color};
      else if (row) overrides.splice(overrides.indexOf(row),1);
      picker.selectedOptions[0].textContent = label(target);
      dirty = true;
      showTarget();
    };
    $('#project-default').addEventListener('invalid', () => switchScope('project'), true);
  }

  A.openProject = (pid, hostName) => {
    const p = project(pid);
    const host = p?.host ?? hostName ?? '';
    const overrides = (p?.overrides || []).map(row => ({...row}));
    const names = [...new Set([...(host ? [host] : []),...A.profiles.map(c=>c.name)])];
    const token = open({ title: p ? '项目设置' : '添加项目', type: p ? 'narrow project-settings' : 'narrow',
      tabs: p ? `<div class="subtabs" role="group" aria-label="配置范围">${Object.entries(scopeNames).map(([scope,name]) =>
          `<button type="button" data-scope="${scope}" aria-pressed="${scope === 'project'}">${name}</button>`).join('')}</div>` : '',
      body: `<section id="project-default">
        <div class="form-grid two">
          <label>项目名称${input('name',p?.name,'maxlength="80" required autofocus')}</label>
          <label>项目位置${select('host',option('','本机',host) + names.map(n=>option(n,n + ' · SSH',host)).join(''))}</label>
        </div>
        <div class="field-label">仓库或目录${gap}${!A.offline ? button('discover','选择仓库','link') : ''}</div>
        ${input('path',p?.path,'class="mono" aria-label="仓库或目录" maxlength="2048"')}
        <div id="folder-list" hidden></div>
        <div class="color-row">
          <label>比较基线${input('base',p?.base,'class="mono" list="project-refs" placeholder="自动选择 main、master 或当前分支"')}
            <datalist id="project-refs">${optList(A.branchNames(pid))}</datalist></label>
          ${colorField()}
        </div>
        <label>项目协作约定${area('guide',p?.guide,3,'maxlength="5000" placeholder="工程入口、环境要求和开发规范"')}</label>
        <label>验证命令${area('verify',p?.verify,2,'class="mono" maxlength="2000" placeholder="可选，每行一条"')}</label>
        <div id="connection-tip" class="muted small"></div>
        </section>${p ? overrideFields() : ''}`,
      footer: gap + cancel + submit(p ? '保存' : '添加项目'),
      onSubmit: async () => {
        const data = { name: val('name'), host: val('host'), path: val('path'), base: val('base'), guide: val('guide'),
          verify: val('verify'), color:projectColor.value, overrides };
        const event = await A.save({ type: p ? 'project.edit' : 'project.add', id: p?.id, version: p?.version, data });
        close();
        if (A.view === 'board' && !p) A.pid = event.projectId;
        if (p && (p.host !== data.host || p.path !== data.path)) delete A.repos[p.id];
        A.render();
        A.refreshGit(true);
        A.toast('项目已保存');
      } });
    const projectColor = bindColor(p);
    if (p) bindProjectSettings(p,overrides);
    function updatePath() {
      const remote = !!val('host');
      field('path').required = remote;
      field('path').placeholder = remote ? '/home/user/work/project' : '本机绝对路径或相对看板目录的路径，可留空';
      $('#connection-tip').textContent = p?.taskHead ? '任务直接提交到' + (remote ? '服务器' : '本机') + '仓库的 board/tasks 分支。变更位置后需重新接入。'
        : '任务默认保存在桌面。可在项目管理中接入工程任务。';
    }
    updatePath();
    field('host').onchange = () => {
      field('path').value = '';
      field('base').value = '';
      $('#folder-list').hidden = true;
      updatePath();
    };
    A.discover = async () => {
      const host = val('host');
      const list = $('#folder-list');
      list.hidden = false;
      list.textContent = '正在读取…';
      const params = new URLSearchParams({ host });
      if (host && val('path') && val('path') !== p?.path) params.set('path', val('path'));
      const { folders } = await A.request('siblings?' + params);
      if (modalNumber !== token || host !== val('host')) return;
      list.innerHTML = folders.length ? `<div class="select-list">${folders.map(f => button('choose-folder',
        h(f.name) + (f.linked ? '　工作树' : ''), 'link', 'data-path="' + h(f.path) + '" data-name="' + h(f.name) + '"')).join('')}</div>` : '未找到同级仓库';
    };
  };

  A.linkProject = async pid => {
    const p = project(pid);
    const hasTasks = A.state.tasks.some(t => t.projectId === pid);
    const form = await A.ask('接入 ' + p.name,
      '允许读写本地 board/tasks 分支的 tasks.jsonl，并同步维护规范到 refs/board/guide。不推送。', '接入',
      `<p class="mono split">${h(p.host ? p.host + ' · ' : '')}${h(p.path)}</p>` +
      (p.taskHead ? '' : `<label>任务来源<select name="mode">${A.selectFace}
        ${hasTasks ? '' : '<option value="existing">读取已有任务分支</option>'}
        <option value="init">新建任务分支${hasTasks ? '并写入桌面任务' : ''}</option></select></label>`));
    if (!form) return;
    await A.save({ id: p.id, version: p.version, init: form.mode === 'init' }, 'link');
    A.render();
    A.refreshGit(true);
    A.toast('已接入工程任务');
  };

  A.archiveProject = async pid => {
    const p = project(pid);
    const msg = p.archived ? '恢复项目及其任务。' : '任务和记录一同保留，停止读取该项目。原仓库不受影响。';
    if (!await A.ask((p.archived ? '恢复' : '归档') + '项目 ' + p.name + '？',msg,p.archived ? '恢复' : '归档', '', true)) return;
    await A.save({ type: 'project.archive', id: p.id, version: p.version });
    A.render();
    A.refreshGit(true);
  };

  function confirmProjects(projects, batch) {
    const ids = new Set(projects.map(p => p.id));
    const tasks = A.state.tasks.filter(t => ids.has(t.projectId));
    const archived = tasks.filter(t => t.archived).length;
    const title = batch ? '永久删除所选 ' + ids.size + ' 个项目？' : '永久删除项目“' + projects[0].name + '”？';
    const detail = '将一并删除全部 ' + tasks.length + ' 项任务' + (archived ? '（含 ' + archived + ' 项已归档任务）' : '') + '。';
    return confirmDelete(title, detail, projects.some(p => p.taskHead), true, batch ? projects.map(p => p.name).join('、') : '');
  }
  A.manageProjects = async op => {
    const projects = selectedRows();
    const action = { type: 'project.batch', op };
    const label = { archive: '归档', restore: '恢复', delete: '删除' }[op];
    if (op === 'delete') {
      action.revision = A.state.revision;
      if (!await confirmProjects(projects, true)) return;
    } else {
      const title = label + '所选 ' + projects.length + ' 个项目？';
      const names = projects.map(p => p.name).join('、');
      if (!await A.ask(title, names, label, '', true)) return;
    }
    return saveBatch(action, projects, label);
  };
  A.deleteProject = async pid => {
    const p = project(pid);
    const revision = A.state.revision;
    if (!await confirmProjects([p], false)) return;
    await A.save({ type: 'project.delete', id: pid, version: p.version, revision });
    panel.replaceChildren();
    A.render();
    A.toast('项目已删除');
    A.refreshGit(true);
  };

  A.openConnection = host => {
    const c = A.profiles.find(row => row.name === host);
    open({ type: 'narrow', title: c ? 'SSH 连接设置' : '添加 SSH 连接',
      body: `<label>连接名称${input('name', c?.name,'placeholder="例如 lab" maxlength="80" required ' + (c ? 'readonly' : 'autofocus'))}</label>
        <label>SSH 目标${input('target',c?.target,'placeholder="SSH 别名或 user@host" required')}</label>
        <label>备用目标${input('fallback',c?.fallback,'placeholder="同一台服务器的备用别名，可选"')}</label>
        <p class="muted">使用本机 OpenSSH 配置和已信任的主机密钥。服务器需要 Node.js 20 或更高版本。无需上传密钥。</p>`,
      footer: (c ? button('remove-connection','移除连接','link') : '') + gap + cancel + submit('验证并保存'),
      onSubmit: async () => {
        const data = { name: val('name'), target: val('target'), fallback: val('fallback') };
        $('[data-copied]',panel).textContent = '验证中…';
        const response = await A.request('connection',data);
        A.profiles = response.profiles;
        close();
        A.render();
        A.refreshGit(true);
        A.toast('已连接 ' + response.info.machine);
      } });
    A.removeConnection = async () => {
      if (!await A.ask('移除 SSH 连接？', '保留任务和仓库，相关项目将只能查看缓存。','移除', '', true)) return;
      const response = await A.request('connection',{ ...c, remove: true });
      A.profiles = response.profiles;
      close();
      A.render();
      A.refreshGit(true);
    };
  };

  A.report = () => {
    const rows = A.view === 'board' ? A.filtered() : A.state.tasks.filter(t => !t.archived && !project(t.projectId).archived && (!A.pid || t.projectId === A.pid));
    const label = (project(A.pid)?.name || '全部项目') + ' · 任务报告';
    A.download('tasks-' + todayString() + '.md', T.report(A.state,rows,label),'text/markdown');
  };
  function todayString() { return A.today().replaceAll('-',''); }
  function backupCounts({projects,tasks,events}) {
    return `<span class="counts"><span>${projects.length} 个项目</span> <span>${tasks.length} 项任务</span> <span>${events.length} 条记录</span></span>`;
  }
  A.openBackup = () => {
    const s = A.state;
    const source = A.offline ? '当前浏览器' : A.info.dataDir;
    open({ type: 'narrow', title: '备份与迁移', watch: false,
      body: `<dl class="props"><dt>数据位置</dt><dd class="mono">${h(source)}</dd>
        <dt>全部数据</dt><dd>${backupCounts(s)}</dd></dl>
        <h3>导出</h3>
        <div class="row">${button('export-json','完整备份 JSON','primary')}${button('report','当前任务 Markdown')}</div>
        <p class="muted">JSON 包含项目路径、任务及协作记录。SSH 连接设置、密钥和仓库文件不随备份导出。</p>
        <h3>恢复</h3>
        <label>选择看板 JSON 备份<input type="file" id="import-file" accept=".json,application/json"></label>
        <div id="preview" class="muted"></div>
        ${A.offline ? '' : `<h3>迁移到另一台电脑</h3>
          <div class="row">${button('pack','下载迁移包 ZIP')}
            <label class="check inline-check"><input id="include-connections" type="checkbox">包含 SSH 目标地址</label></div>
          <p class="muted">包含程序和当前看板数据。保留 Git 历史及自动备份时，请停止服务后复制整个看板文件夹。</p>`}`,
      footer: gap + cancel + '<button type="submit" disabled id="restore">恢复备份</button>',
      onSubmit: async () => {
        if (!backup) return;
        const missing = backup.projects.filter(p => p.host && !A.profiles.some(c => c.name === p.host));
        const msg = '将替换当前全部项目、任务和记录。请只导入可信文件。' +
          (missing.length ? '\n有 ' + missing.length + ' 个项目需要重新绑定 SSH。' : '') +
          (A.offline ? '\n建议先导出当前浏览器数据。' : '\n恢复前会自动备份现有数据。');
        if (!await A.ask('确认恢复备份？',msg,'替换并恢复','',true)) return;
        await A.save({ type: 'restore', revision: s.revision, data: backup });
        close();
        A.repos = {};
        A.pid = 0;
        A.selection = null;
        A.expandedLane = '';
        A.filter = A.cleanFilter();
        A.view = 'board';
        A.render();
        A.refreshGit(true);
        A.toast('已恢复备份');
      } });
    let backup;
    $('#import-file').onchange = async e => {
      const file = e.target.files[0];
      $('#restore').disabled = true;
      $('#preview').textContent = '';
      backup = null;
      if (!file) return;
      try {
        C.ensure(file.size <= C.MAX_BYTES,'文件超过 32 MiB');
        const text = await file.text();
        backup = C.validate(JSON.parse(text.replace(/^\uFEFF/,'')));
        $('#preview').innerHTML = backupCounts(backup);
        $('#restore').disabled = false;
        $('[data-error]',panel).hidden = true;
      } catch (error) {
        A.error(error instanceof SyntaxError ? new Error('JSON 无法解析，请检查备份文件') : error);
      }
    };
  };

  function projectTasks(p, activeOnly = false) {
    return A.state.tasks.filter(t => t.projectId === p.id && !t.archived && (!activeOnly || t.status !== 'done'));
  }
  function taskOption(t,selected) { return option(t.id,C.taskCode(t) + '  ' + t.title, selected); }
  A.openTrees = (pid, branch) => {
    const p = project(pid);
    const r = repo(pid);
    const trees = r.worktrees.slice();
    if (branch) trees.sort((a,b) => Number(b.branch === branch) - Number(a.branch === branch));
    const body = trees.map(w => {
      const current = w.primary ? ' · 主工作树' : '';
      const state = w.prunable ? ' · 路径已失效' : w.locked ? ' · 锁定' : '';
      return `<section class="tree">
        <div class="section-head"><h3 class="mono split" ${A.theme(pid,w.branch || '')}>${h(w.branch || 'HEAD 已分离')}</h3>
        <span class="subtle small">${h(w.oid.slice(0,8))}${current}${state}</span>${gap}
        ${button('copy-value','复制路径','link','data-value="' + h(w.path) + '"')}</div>
        <div class="mono split pathline">${h(w.path)}</div>
        ${w.warning ? `<p class="danger">${h(w.warning)}</p>` : w.prunable ? '' : `<div class="row small muted">已暂存 ${w.staged}　未暂存 ${w.unstaged}　未跟踪 ${w.untracked}　冲突 ${w.conflicts}</div>`}
        ${w.changes?.length ? `<div class="scroll"><table class="files"><tbody>${w.changes.map(c => `<tr><td class="mono">${h(c.status)}</td><td class="mono split">${h((c.from ? c.from + ' → ' : '') + c.path)}</td></tr>`).join('')}</tbody></table></div>
        ${w.dirty > w.changes.length ? '<p class="subtle">仅显示前 150 项</p>' : ''}` : ''}
      </section>`;
    }).join('');
    open({ type: 'wide', title: h(p.name) + '　工作树', body: (r.stale ? '<p class="notice">缓存于 ' + date(r.synced,'full') + '</p>' : '') + body, watch: false });
  };
  function treeDetails(pid, name) {
    const r = repo(pid);
    const b = A.branch(pid,name);
    if (!b) return '未找到该分支，可能尚未创建或已删除。';
    const tree = r.worktrees.find(t => !b.remote && t.branch === name);
    if (!tree) return b.remote ? '远端跟踪分支，无本地工作树。' : '此分支没有已检出的工作树。';
    const state = tree.warning || (tree.dirty ? tree.dirty + ' 项变更' : '工作区干净');
    return `<div class="row"><span class="mono split">${h(tree.path)}</span>${gap}
      <span class="small ${tree.dirty || tree.warning ? 'dirty' : 'muted'}">${h(state)}</span>
      ${button('copy-value','复制路径','link small','data-value="' + h(tree.path) + '"')}</div>`;
  }
  function commitButton(sha, embedded) {
    const linked = embedded && split(val('commits')).some(c => sha.startsWith(c.toLowerCase()));
    if (embedded && A.editor?.locked) return linked ? '<span class="subtle">已关联</span>' : '';
    return button(embedded ? 'toggle-sha' : 'bind-commit',
      embedded ? linked ? '取消关联' : '关联提交' : '关联任务', 'link nowrap', 'data-sha="' + h(sha) + '"');
  }
  function compareForm(r,name,targets) {
    const choices = r.branches.filter(b=>b.hash).map(b=>b.name);
    const settings = C.settingsFor(project(r.id), name, r);
    return `<div class="form-grid two">
      <label>目标分支${select('target',optList(targets || choices,name),'class="mono" data-skip="true"')}</label>
      <label>比较基线${select('base',optList(choices,settings.base),'class="mono" data-skip="true"')}</label>
    </div>
    <div id="target-tree" class="target-tree"></div>
    <div id="comparison" aria-live="polite"></div>`;
  }
  function taskGit() {
    const {pid,branches} = A.editor;
    const r = repo(pid);
    const pane = $('[data-pane=git]');
    const names = branches.filter(name=>A.branch(pid,name)?.hash);
    if (!names.length) {
      pane.innerHTML = '<p class="muted">请在任务详情中关联已有提交的分支。</p>';
      return;
    }
    if (r?.stale) {
      pane.innerHTML = '<p class="notice">当前仅有缓存，恢复连接后可比较提交。</p>' +
        names.map(n=>treeDetails(pid,n)).join('');
      return;
    }
    pane.innerHTML = compareForm(r,names[0],names);
    wireCompare(pid,modalNumber,true).catch(A.error);
  }
  async function wireCompare(pid,token,embedded) {
    let generation = 0;
    async function refresh() {
      const n = ++generation;
      const params = new URLSearchParams({ p: pid, target: val('target'), base: val('base') });
      const node = $('#comparison');
      const info = $('#target-tree');
      if (info) info.innerHTML = treeDetails(pid, val('target'));
      node.innerHTML = '<div class="empty">正在读取提交…</div>';
      let result;
      try { result = await A.request('compare?' + params); }
      catch (error) { if (n === generation) node.textContent = error.message; return; }
      if (n !== generation || token !== modalNumber) return;
      const { target, base, commits, files, ahead, behind, total, added, deleted, unrelated } = result;
      const history = base.name === target.name;
      const recent = commits.length === 40 ? '最近 40 条' : '';
      const summary = history ? `<h3 class="compare-summary">${recent || '最近'}提交</h3>` :
        `<div class="compare-summary"><span>领先 <b>${ahead}</b></span><span>落后 <b>${behind}</b></span>
          ${unrelated ? '无共同祖先' : `<span>变更 <b>${total}</b> 个文件</span><span class="mono">+${added}　−${deleted}</span>`}</div>
          <h3>目标分支独有提交${recent ? '（' + recent + '）' : ''}</h3>`;
      node.innerHTML = `${summary}
        ${commits.length ? `<table class="commit-list"><tbody>${commits.map(c =>
          `<tr><td>${button('copy-value',h(c.hash.slice(0,8)),'link mono','title="复制完整提交号" data-value="' + h(c.hash) + '"')}</td>
          <td class="split">${h(c.subject)}<div class="subtle commit-meta"><span>${h(c.author)}</span> <span class="nowrap">${date(c.date,'day')}</span></div></td>
          <td>${commitButton(c.hash,embedded)}</td></tr>`).join('')}</tbody></table>` : `<p class="muted">${history ? '暂无提交' : '无独有提交'}</p>`}
        ${files.length ? `<h3>相对共同祖先的变更${total > files.length ? '（前 150 项）' : ''}</h3>
        <table class="files"><tbody>${files.map(f=>`<tr><td class="mono nowrap">+${h(f.plus)}　−${h(f.minus)}</td>
          <td class="mono split">${h(f.path)}</td></tr>`).join('')}</tbody></table>` : ''}`;
    }
    field('target').onchange = () => {
      field('base').value = C.settingsFor(project(pid),val('target'),repo(pid)).base;
      refresh();
    };
    field('base').onchange = refresh;
    await refresh();
  }

  A.openHistory = (pid, branch) => {
    C.ensure(A.historyPanel, '请重启看板服务并刷新页面，以启用提交历史');
    A.historyPanel(pid, branch, open);
  };

  A.openCompare = async (pid, name) => {
    const p = project(pid);
    const r = repo(pid);
    const token = open({ type: 'wide', title: h(p.name) + '　分支比较', watch: false,
      body: compareForm(r,name),
      footer: gap + button('compare-tasks','查看分支任务','primary') });
    A.compareAction = async (op, sha) => {
      const target = val('target');
      if (op === 'compare-tasks') { close(); A.branchTasks(pid,target); return; }
      const tasks = projectTasks(p).sort((a,b) => Number(b.branches.includes(target))-Number(a.branches.includes(target)));
      if (!tasks.length) {
        close();
        A.branchTasks(pid,target);
        A.toast('项目暂无任务，请先点击“新建任务”');
        return;
      }
      const choice = await A.ask('关联提交 ' + sha.slice(0,8), '', '关联',
        `<label>任务${select('match',tasks.map(t=>taskOption(t)).join(''))}</label>`);
      if (!choice) return;
      const t = task(choice.match);
      const commits = t.commits.some(c => sha.startsWith(c)) ? t.commits : [...t.commits,sha.slice(0,12)];
      const branches = [...new Set([...t.branches,target])];
      await A.save({ type: 'task.edit', id: t.id, version:t.version, data:{ commits, branches }, note: '关联 ' + target + ' 的提交 ' + sha.slice(0,12) });
      close();
      A.render();
      A.toast('已关联到 ' + A.taskLabel(t));
    };
    await wireCompare(pid,token,false);
  };

  A.openBranch = pid => {
    const p = project(pid);
    const r = repo(pid);
    const names = r.branches.filter(b=>b.hash).map(b=>b.name);
    if (!names.length) throw new Error('仓库尚无提交，无法创建分支');
    const remote = !!p.host;
    const source = r.head || r.base;
    const tasks = projectTasks(p,true);
    open({ type:'narrow', title:h(p.name) + (remote ? '　生成分支命令' : '　新建本地分支'),
      body: `${r.stale ? '<p class="notice">当前起点来自缓存，执行命令前请核对服务器提交。</p>' : ''}
        <label>从分支${select('source',optList(names,source),'class="mono"')}</label>
        <label>新分支名${input('name','','placeholder="feat/..." class="mono" maxlength="512" required autofocus')}</label>
        <label>关联任务${select('task',option('', '不关联') + tasks.map(t => taskOption(t)).join(''))}</label>
        ${remote ? `<label>独立工作树路径（可选）${input('worktree','','placeholder="/home/user/work/project-feature" class="mono"')}</label>
          <label>在服务器终端执行${area('command','',4,'readonly class="mono" data-skip="true"')}</label>
          <p class="muted">仅生成命令。关联任务会记入计划分支，执行后可刷新 Git 核对。</p>` :
          '<p class="muted">创建分支，不切换当前工作树。未提交的改动留在原处。</p>'}`,
      footer: remote ? button('plan-branch','关联计划分支','link') + gap + cancel + submit('复制命令') :
        gap + cancel + submit('创建分支'),
      onSubmit: async () => {
        const { b, name, t } = validateBranch();
        if (remote) {
          const command = formatCommand(b,name);
          await A.copy(command,'分支命令已复制');
          dirty = false;
          return;
        }
        if (!await A.ask('确认创建本地分支？', p.name + '　' + b.name + ' @ ' + b.hash.slice(0, 8) + ' → ' + name,'创建')) return;
        await A.save({ projectId: p.id, version: p.version, name, source:b.name, hash:b.hash,
          taskId:t?.id, taskVersion:t?.version },'branch');
        close();
        A.render();
        A.refreshGit(true);
        A.toast('分支已创建，当前工作树未切换');
      } });
    function validateBranch() {
      const name = C.ref(val('name'));
      C.ensure(!name.startsWith('refs/'), '请输入短分支名');
      C.ensure(!r.branches.some(b=>b.name === name),'该分支已存在');
      const b = r.branches.find(b=>b.name === val('source'));
      C.ensure(b?.hash && /^[a-f0-9]{40,64}$/.test(b.hash), '起点分支无有效提交');
      return { b, name, t:task(val('task')) };
    }
    function formatCommand(b,name) {
      return T.branchCommand(p.path,b.hash,name,val('worktree'));
    }
    if (remote) {
      const update = () => {
        try {
          const { b, name } = validateBranch();
          field('command').value = formatCommand(b,name);
        } catch { field('command').value = ''; }
      };
      for (const n of ['source','name','worktree']) field(n).addEventListener('input',update);
      A.planBranch = async () => {
        const { name, t } = validateBranch();
        C.ensure(t,'请选择关联任务');
        await A.save({ type:'task.edit', id:t.id, version:t.version,
          data:{ branches:[...new Set([name,...t.branches])] }, note:'计划分支 ' + name + '，待服务器创建' });
        dirty = false;
        A.render();
        $('[data-copied]',panel).textContent = '已关联 ' + A.taskLabel(t);
      };
    }
  };
  A.panelAction = async (op, el) => {
    const d = el.dataset;
    const i = Number(d.index);
    switch (op) {
      case 'close': return A.tryClose();
      case 'start-run': case 'ai-review': return saveTask(op);
      case 'stop-run': return stopRun(A.editor.id,A.editor.runId);
      case 'stop-batch-review': return stopBatchReview(d.batchId);
      case 'task-tab': return switchTab(d.tab);
      case 'new-check': switchTab('delivery'); $('#checks input[type=text]').focus(); break;
      case 'add-ref': addRef(); field('branch').focus(); break;
      case 'remove-ref': A.editor.branches.splice(i,1); dirty = true; chosen(); break;
      case 'main-ref': A.editor.branches.unshift(...A.editor.branches.splice(i,1)); dirty = true; chosen(); break;
      case 'add-check': addCheck(); break;
      case 'remove-check': el.closest('.check-row').remove(); dirty = true; break;
      case 'merge-draft': return mergeDraft();
      case 'draft-copy':
        A.download('draft-' + id() + '.json',JSON.stringify({ task:id(),version:A.editor.version,
          data:collect(),note:val('note') },null,2),'application/json');
        break;
      case 'reload-task':
        if (!dirty || await A.ask('加载最新版本？','将丢弃当前草稿。','加载', '', true)) A.openTask(id());
        break;
      case 'assign': case 'unblock': case 'post-note': case 'approve': case 'return': case 'reopen':
      case 'submit-review': case 'handoff': return saveTask(op);
      case 'archive-task': return archiveTask();
      case 'delete-task': return deleteTask();
      case 'reply': return fillReply();
      case 'discover': return A.discover();
      case 'choose-folder':
        field('path').value = d.path;
        if (!val('name')) field('name').value = d.name;
        $('#folder-list').hidden = true;
        dirty = true;
        break;
      case 'remove-connection': return A.removeConnection();
      case 'export-json':
        A.download('engineering-board-' + todayString() + '-r' + A.state.revision + '.json',JSON.stringify(A.state,null,2) + '\n','application/json');
        break;
      case 'pack': {
        const address = $('#include-connections').checked;
        const archive = await A.request('portable' + (address ? '?connections=yes' : ''));
        A.download('engineering-board-' + todayString() + '-r' + A.state.revision + '.zip',archive,'application/zip');
        break;
      }
      case 'report': return A.report();
      case 'copy-value': return A.copy(d.value);
      case 'toggle-sha': {
        const commits = split(val('commits'));
        const exists = commits.some(c => d.sha.startsWith(c.toLowerCase()));
        field('commits').value = (exists ? commits.filter(c => !d.sha.startsWith(c.toLowerCase())) :
          [...commits,d.sha.slice(0,12)]).join(' ');
        el.textContent = exists ? '关联提交' : '取消关联';
        dirty = true;
        break;
      }
      case 'compare-tasks': case 'bind-commit': return A.compareAction(op,d.sha);
      case 'plan-branch': return A.planBranch();
    }
  };
})(window.Board);
