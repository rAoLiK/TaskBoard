(function (A) {
  'use strict';
  const { C, $, $$, h, date, option, options, optList, project, repo, task } = A;
  const T = window.BoardText;
  const panel = $('#panel');
  const prompt = $('#question');
  const input = (name, value, attrs = '') => `<input name="${name}" id="field-${name}" value="${h(value)}" ${attrs}>`;
  const area = (name,value,rows,attrs='') => `<textarea name="${name}" id="field-${name}" rows="${rows}" ${attrs}>${h(value)}</textarea>`;
  const select = (name,items,attrs='') => `<select id="field-${name}" name="${name}" ${attrs}>${items}</select>`;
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

  A.ask = (title, message, yes = '确认', extra = '', alert = false) => new Promise(resolve => {
    prompt.innerHTML = `<form id="confirm-form">
      <div class="dialog-head"><h2 id="question-title">${h(title)}</h2></div>
      <div class="dialog-body">${message ? `<p class="question-text">${h(message)}</p>` : ''}${extra}</div>
      <div class="dialog-foot">${gap}<button type="button" id="no">取消</button>
      <button type="submit" class="primary"${alert ? '' : ' autofocus'}>${h(yes)}</button></div></form>`;
    const finish = value => {
      prompt.oncancel = null;
      prompt.close();
      prompt.replaceChildren();
      resolve(value);
    };
    $('#no',prompt).onclick = () => finish(null);
    prompt.oncancel = e => { e.preventDefault(); finish(null); };
    $('form',prompt).onsubmit = e => { e.preventDefault(); finish(Object.fromEntries(new FormData(e.target))); };
    prompt.showModal();
  });

  function open({ title, body, footer, onSubmit, type = '', tools = '', watch = true }) {
    modalNumber++;
    const token = modalNumber;
    submitHandler = onSubmit;
    A.editor = null;
    dirty = false;
    panel.className = type;
    panel.innerHTML = `<form id="panel-form" autocomplete="off">
      <div class="dialog-head"><h2 id="dialog-title">${title}</h2>${gap}<span class="subtle small" data-copied role="status"></span>${tools}${button('close','关闭','link')}</div>
      ${err}
      <div class="dialog-body">${body}</div>
      ${footer ? `<div class="dialog-foot">${footer}</div>` : ''}
      </form>`;
    const form = $('#panel-form');
    if (watch) form.addEventListener('input', e => { if (!e.target.dataset.skip) dirty = true; });
    form.onsubmit = e => { e.preventDefault(); A.guard(() => submitHandler?.(form)); };
    if (!panel.open) panel.showModal();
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
    if (location.hash.startsWith('#task-')) history.replaceState(null, '', location.pathname + location.search);
  }
  A.close = close;
  A.tryClose = async () => {
    if (dirty && !await A.ask('放弃未保存的修改？', '', '放弃修改', '', true)) return;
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
      return `<div class="chosen"><span class="mono split">${h(name)}</span>
        <span class="small subtle">${row ? row.worktree ? '已检出' : row.remote ? '远端跟踪' : '本地' :
          repo(A.editor.pid)?.kind === 'repo' ? '引用不存在' : ''}</span>${gap}
        ${i ? button('main-ref','设为开发分支','link small','data-index="' + i + '"') : ''}
        ${button('remove-ref','移除','link small','data-index="' + i + '"')}</div>`;
    }).join('');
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
    const status = t?.status || defaults.status || 'todo';
    const branches = t ? [...t.branches] : defaults.branch !== undefined ? [defaults.branch].filter(Boolean) :
      A.pid && r?.head ? [r.head] : [];
    const role = t?.role || 'none';
    const locked = t?.archived || p.archived || (A.offline && !!p.taskHead);
    const heading = t ? `<span class="id">${C.code(t.id)}</span>　${h(p.name)}${p.taskHead ? '　工程任务 ' + t.repoId : ''}${t.archived || p.archived ? '　已归档' : ''}` : '新建任务';
    const checks = t?.checks || [];
    const body = `<div id="stale" class="notice row" hidden>此任务有新版本。${button('merge-draft','核对并合并','link')}
      ${button('draft-copy','下载草稿','link')}${button('reload-task','加载最新版本','link')}</div>
      ${p.taskHead && A.sources[p.id]?.error ? `<div class="notice">任务缓存 · ${h(A.sources[p.id].error)}</div>` : ''}
      <fieldset${check(locked,'disabled')}>
      <div class="edit-title">
        ${t ? '' : `<label>项目${select('project',editable.map(row => option(row.id,row.name,pid)).join(''))}</label>`}
        <label class="grow">任务标题${input('title',t?.title,'maxlength="160" required placeholder="要完成的工程任务"' + (t ? '' : ' autofocus'))}</label>
      </div>
      </fieldset>
      <div class="subtabs">
        ${button('task-tab','任务详情','','data-tab="details"')}
        ${button('task-tab','交付与验收' + (checks.length ? ` <span class="tab-count">${checks.filter(c=>c.done).length}/${checks.length}</span>` : ''),'','data-tab="delivery"')}
        ${t && p.path && !A.offline && !p.archived ? button('task-tab','Git 变更','','data-tab="git"') : ''}
        ${t ? button('task-tab',`协作记录 <span class="tab-count">${events.length}</span>`,'','data-tab="history"') : ''}
      </div>
      <fieldset data-pane="details"${check(locked,'disabled')}>
        <div class="form-grid task-meta">
          <label>状态${select('status',options(C.STATUS,status))}</label>
          <label>优先级${select('priority',optList(C.PRIORITY,t?.priority || 'P2'))}</label>
          <label>责任方${select('role',options(C.ROLE,role))}</label>
          <label>负责人${input('owner',t?.owner,'maxlength="60" placeholder="可选" list="people"' + check(role === 'none','disabled'))}</label>
          <label>截止日${input('due',t?.due,'type="date"')}</label>
          <datalist id="people">${optList([...new Set(['Codex','Claude', ...A.state.tasks.map(t => t.owner).filter(Boolean)])])}</datalist>
        </div>
        ${branchEditor(p,branches)}
        <label>任务说明${area('description',t?.description,4,'maxlength="16000" placeholder="范围、约束或复现步骤"')}</label>
        <label>阻塞原因${area('blocked',t?.blocked,1,'maxlength="1000" placeholder="留空表示未阻塞"')}</label>
      </fieldset>
      <fieldset data-pane="delivery" hidden${check(locked,'disabled')}>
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
    if (A.offline && p.taskHead) footer = '<span class="subtle">工程任务 · 离线只读</span>' + gap + cancel;
    else if (locked) footer = p.archived ? '<span class="subtle">请先在项目管理中恢复项目</span>' :
      button('delete-task','删除','link danger') + gap + button('archive-task','恢复任务','primary');
    else if (!t) footer = cancel + gap + button('new-check','添加验收项','link') + submit('创建任务');
    else {
      const review = status === 'review', done = status === 'done';
      footer = button('archive-task','归档','link') + button('delete-task','删除','link danger') +
        `<div class="task-actions">${review ? button('return','退回修改') + button('approve','验收通过') :
          done ? button('reopen','重新打开') : button('assign','交给 AI') + button('submit-review','提交验收')}${submit('保存')}</div>`;
    }
    open({ type: 'task-dialog', title: heading, body, footer, tools: t ? button('handoff','复制交接','link') : '',
      onSubmit: () => saveTask('save') });
    A.editor = { id: t?.id, pid, version: t?.version, branches, original: stored, locked, status };
    if (defaults.draft) {
      dirty = true;
      if (field('note')) field('note').value = defaults.note || '';
    }
    chosen();
    switchTab(defaults.tab || (t && (status === 'review' || status === 'done') ? 'delivery' : 'details'));
    field('role').onchange = () => {
      field('owner').disabled = val('role') === 'none';
      if (val('role') === 'none') field('owner').value = '';
    };
    field('branch').onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); A.guard(addRef); }
    };
    if (!t) field('project').onchange = () => {
      A.editor.pid = Number(val('project'));
      A.editor.branches = [repo(A.editor.pid)?.head].filter(Boolean);
      $('#branch-data').innerHTML = optList(A.branchNames(A.editor.pid));
      field('branch').value = '';
      chosen();
    };
    if (t) history.replaceState(null, '', '#task-' + t.id);
  };

  A.markStale = () => {
    const editor = A.editor;
    if (!editor?.id || !$('#stale')) return;
    if (!task(editor.id) && !dirty && !prompt.open) {
      close();
      panel.replaceChildren();
      A.toast('该任务已被移除');
      return;
    }
    $('#stale').hidden = task(editor.id)?.version === editor.version;
  };
  function collect() {
    addRef();
    const checks = $$('.check-row',panel).map(row => ({
      text: $('input[type=text]',row).value.trim(), done: $('input[type=checkbox]', row).checked
    })).filter(c => c.text);
    return {
      title: val('title'), priority: val('priority'), status: val('status'), role: val('role'),
      owner: val('role') === 'none' ? '' : val('owner'), due: val('due'), description: val('description'),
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
    const result = await A.ask('交接任务 ' + C.code(t.id),'','复制交接',
      `<div class="inline"><label class="grow">交接方式<select name="mode" id="brief-mode">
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
    const diff = hasChange(data,old);
    let note = val('note');
    let type = old ? 'task.edit' : 'task.add';
    const action = { id: editor.id, version: editor.version, projectId: editor.pid, actor: '人工' };
    if (op === 'handoff' && (diff || note) && !await A.ask('保存后生成交接内容？', '交接会包含当前填写的修改。','保存并继续')) return;
    if (op === 'post-note' && !note) { field('note').focus(); throw new Error('请填写留言'); }
    if (op === 'assign') {
      const reply = await A.ask('交给 AI','保存当前任务并生成可复制的交接内容。','指派并生成',
        `<label>AI 名称<input name="agent" maxlength="60" list="agents" value="${h(data.role === 'ai' && data.owner || 'Codex')}" required></label>
        <datalist id="agents"><option>Codex</option><option>Claude</option></datalist>`);
      if (!reply) return;
      data.role = 'ai';
      data.owner = reply.agent.trim();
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
    if (op === 'assign' || op === 'handoff' || op === 'post-note') {
      A.openTask(updated.id,{ tab: op === 'post-note' ? 'history' : 'details' });
      if (op !== 'post-note') await handoff(updated);
      return;
    }
    close();
    if (!old && !A.filtered().some(t => t.id === updated.id) && A.view === 'board') {
      A.filter = A.cleanFilter();
      if (A.pid) A.pid = updated.projectId;
      A.render();
    }
    A.toast(C.code(updated.id) + ' ' + (old ? '已保存' : '已创建'));
  }

  function changeValue(key, fields) {
    const value = fields[key];
    if (key === 'role') return C.owner(fields);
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
          </dl><label><select name="${c.key}" aria-label="${h(c.label)}保留版本" required>
            <option value="">选择要保留的版本</option><option value="current">使用最新值</option>
            <option value="local">保留我的草稿</option></select></label></div>`).join('')}`;
    const answer = await A.ask('核对修改 ' + C.code(original.id),'合并后可以继续编辑，保存时才会写入看板。','合并到草稿',body);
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
    const summary = `<dl class="props"><dt>状态</dt><dd>${C.STATUS[data.status]}</dd>
      <dt>交付</dt><dd class="note">${h(data.result)}</dd>
      <dt>验收项</dt><dd>${data.checks.filter(c=>c.done).length} / ${data.checks.length}</dd>
      <dt>提交</dt><dd class="mono">${h(data.commits.join(' ') || '—')}</dd>
      <dt>产物</dt><dd class="note">${h(data.artifacts || '—')}</dd>
      <dt>阻塞</dt><dd class="note">${h(data.blocked || '无')}</dd></dl>`;
    if (!await A.ask('确认回填 ' + C.code(t.id), '', '确认写入',summary)) return;
    await A.save({ type: data.blocked ? 'task.edit' : 'task.submit', id: t.id, version: t.version,
      data, actor: '人工 · AI 回填', note: data.result });
    close();
    A.render();
    A.toast('已回填 ' + C.code(t.id));
  }
  async function archiveTask() {
    const t = A.editor.original;
    if (!await A.ask((t.archived ? '恢复' : '归档') + '任务 ' + C.code(t.id) + '？',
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
    if (!await confirmDelete('永久删除任务 ' + C.code(t.id) + '？', t.title, project(t.projectId).taskHead)) return;
    await A.save({ type: 'task.delete', id: t.id, version: t.version });
    close();
    panel.replaceChildren();
    A.render();
    A.toast('任务已删除');
  }

  function batchFields(count) {
    const keep = option('', '不修改');
    const fields = `<div class="form-grid two batch-fields">
      <label>状态${select('batch-status', keep + options(C.STATUS))}</label>
      <label>优先级${select('batch-priority', keep + optList(C.PRIORITY))}</label>
      <label>责任方${select('batch-role', keep + options(C.ROLE))}</label>
      <label>负责人${input('batch-owner', '', 'maxlength="60" placeholder="可选" disabled')}</label>
      <label>截止日${input('batch-due', '', 'type="date"')}</label>
      <label class="inline-check check"><input type="checkbox" name="clear-due">清除截止日</label>
    </div>`;
    const reply = A.ask('批量修改 ' + count + ' 项任务', '', '应用修改', fields);
    const form = $('#confirm-form');
    const value = name => form.elements.namedItem(name);
    const update = () => {
      const role = value('batch-role').value;
      value('batch-owner').disabled = !role || role === 'none';
      value('batch-owner').placeholder = !role ? '不修改' : role === 'none' ? '清除负责人' : '留空则清除姓名';
      if (value('batch-owner').disabled) value('batch-owner').value = '';
      value('batch-due').disabled = value('clear-due').checked;
      $('button[type=submit]', form).disabled = !role && !value('batch-status').value &&
        !value('batch-priority').value && !value('batch-due').value && !value('clear-due').checked;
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
    const count = tasks.length;
    const label = { edit:'修改', archive:'归档', restore:'恢复', delete:'删除' }[op];
    const data = {};
    if (op === 'edit') {
      const answer = await batchFields(count);
      if (!answer) return;
      for (const name of ['status','priority','role','due']) {
        if (answer['batch-' + name]) data[name] = answer['batch-' + name];
      }
      if (data.role) data.owner = answer['batch-owner']?.trim() || '';
      if (answer['clear-due']) data.due = '';
      const pending = tasks.filter(t => t.status !== 'done' && t.checks.some(c => !c.done)).length;
      if (data.status === 'done' && pending && !await A.ask('验收项尚未全部勾选',
        pending + ' 项任务仍有未勾选的验收项，仍要标为已完成？', '标为完成', '', true)) return;
    } else {
      const list = tasks.slice(0, 5).map(t => C.code(t.id) + '  ' + t.title).join('\n') + (count > 5 ? '\n…' : '');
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
  A.openProject = (pid, hostName) => {
    const p = project(pid);
    const host = p?.host ?? hostName ?? '';
    const names = [...new Set([...(host ? [host] : []),...A.profiles.map(c=>c.name)])];
    const token = open({ title: p ? '项目设置' : '添加项目', type: 'narrow',
      body: `<label>项目名称${input('name',p?.name,'maxlength="80" required autofocus')}</label>
        <label>项目位置${select('host',option('','本机',host) + names.map(n=>option(n,n + ' · SSH',host)).join(''))}</label>
        <div class="field-label">仓库或目录${gap}${!A.offline ? button('discover','选择仓库','link') : ''}</div>
        ${input('path',p?.path,'class="mono" aria-label="仓库或目录" maxlength="2048"')}
        <div id="folder-list" hidden></div>
        <label>比较基线${input('base',p?.base,'class="mono" list="project-refs" placeholder="自动选择 main、master 或当前分支"')}
        <datalist id="project-refs">${optList(A.branchNames(pid))}</datalist></label>
        <label>项目协作约定${area('guide',p?.guide,3,'maxlength="5000" placeholder="随每次交接附带的项目入口、约束或验收命令"')}</label>
        <div id="connection-tip" class="muted small"></div>`,
      footer: gap + cancel + submit(p ? '保存' : '添加项目'),
      onSubmit: async () => {
        const data = { name: val('name'), host: val('host'), path: val('path'), base: val('base'), guide: val('guide') };
        const event = await A.save({ type: p ? 'project.edit' : 'project.add', id: p?.id, version: p?.version, data });
        close();
        if (A.view === 'board' && !p) A.pid = event.projectId;
        if (p) delete A.repos[p.id];
        A.render();
        A.refreshGit(true);
        A.toast('项目已保存');
      } });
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
      '允许读写此仓库的本地 board/tasks 分支。仅提交 tasks.jsonl，不推送。', '接入',
      `<p class="mono split">${h(p.host ? p.host + ' · ' : '')}${h(p.path)}</p>` +
      (p.taskHead ? '' : `<label>任务来源<select name="mode">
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
  A.openBackup = () => {
    const s = A.state;
    const source = A.offline ? '当前浏览器' : A.info.dataDir;
    open({ type: 'narrow', title: '备份与迁移', watch: false,
      body: `<dl class="props"><dt>数据位置</dt><dd class="mono">${h(source)}</dd>
        <dt>全部数据</dt><dd>${s.projects.length} 个项目　${s.tasks.length} 项任务　${s.events.length} 条记录</dd></dl>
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
        $('#preview').textContent = backup.projects.length + ' 个项目　' + backup.tasks.length + ' 项任务　' + backup.events.length + ' 条记录';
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
  function taskOption(t,selected) { return option(t.id,C.code(t.id) + '  ' + t.title, selected); }
  A.openTrees = (pid, branch) => {
    const p = project(pid);
    const r = repo(pid);
    const trees = r.worktrees.slice();
    if (branch) trees.sort((a,b) => Number(b.branch === branch) - Number(a.branch === branch));
    const body = trees.map(w => {
      const current = w.primary ? ' · 主工作树' : '';
      const state = w.prunable ? ' · 路径已失效' : w.locked ? ' · 锁定' : '';
      return `<section class="tree">
        <div class="section-head"><h3 class="mono split">${h(w.branch || 'HEAD 已分离')}</h3>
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
    return `<div class="form-grid two">
      <label>目标分支${select('target',optList(targets || choices,name),'class="mono" data-skip="true"')}</label>
      <label>比较基线${select('base',optList(choices,r.base),'class="mono" data-skip="true"')}</label>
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
      node.innerHTML = `<div class="compare-summary">${history ? '最近提交' :
        `领先 <b>${ahead}</b>　落后 <b>${behind}</b>　${unrelated ? '无共同祖先' : `变更 <b>${total}</b> 个文件　<span class="mono">+${added}　−${deleted}</span>`}`}</div>
        <h3>${history ? '提交记录' : '目标分支独有提交'}${commits.length === 40 ? '（最近 40 条）' : ''}</h3>
        ${commits.length ? `<table class="commit-list"><tbody>${commits.map(c =>
          `<tr><td>${button('copy-value',h(c.hash.slice(0,8)),'link mono','title="复制完整提交号" data-value="' + h(c.hash) + '"')}</td>
          <td class="split">${h(c.subject)}<div class="subtle small">${h(c.author)}　${date(c.date,'day')}</div></td>
          <td>${commitButton(c.hash,embedded)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">无独有提交</p>'}
        ${files.length ? `<h3>相对共同祖先的变更${total > files.length ? '（前 150 项）' : ''}</h3>
        <table class="files"><tbody>${files.map(f=>`<tr><td class="mono nowrap">+${h(f.plus)}　−${h(f.minus)}</td>
          <td class="mono split">${h(f.path)}</td></tr>`).join('')}</tbody></table>` : ''}`;
    }
    field('target').onchange = refresh;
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
      footer: button('compare-tasks','查看分支任务','link') + gap + button('compare-add','新建任务','primary') });
    A.compareAction = async (op, sha) => {
      const target = val('target');
      if (op === 'compare-add') { close(); A.openTask(0,{ p: pid, branch: target }); return; }
      if (op === 'compare-tasks') { close(); A.branchTasks(pid,target); return; }
      const tasks = projectTasks(p).sort((a,b) => Number(b.branches.includes(target))-Number(a.branches.includes(target)));
      if (!tasks.length) { close(); A.openTask(0,{ p: pid, branch: target }); field('commits').value = sha.slice(0,12); dirty = true; return; }
      const choice = await A.ask('关联提交 ' + sha.slice(0,8), '', '关联',
        `<label>任务${select('match',tasks.map(t=>taskOption(t)).join(''))}</label>`);
      if (!choice) return;
      const t = task(choice.match);
      const commits = t.commits.some(c => sha.startsWith(c)) ? t.commits : [...t.commits,sha.slice(0,12)];
      const branches = [...new Set([...t.branches,target])];
      await A.save({ type: 'task.edit', id: t.id, version:t.version, data:{ commits, branches }, note: '关联 ' + target + ' 的提交 ' + sha.slice(0,12) });
      close();
      A.render();
      A.toast('已关联到 ' + C.code(t.id));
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
        $('[data-copied]',panel).textContent = '已关联 ' + C.code(t.id);
      };
    }
  };
  A.panelAction = async (op, el) => {
    const d = el.dataset;
    const i = Number(d.index);
    switch (op) {
      case 'close': return A.tryClose();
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
      case 'assign': case 'post-note': case 'approve': case 'return': case 'reopen':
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
      case 'compare-add': case 'compare-tasks': case 'bind-commit': return A.compareAction(op,d.sha);
      case 'plan-branch': return A.planBranch();
    }
  };
})(window.Board);
