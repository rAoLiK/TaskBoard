(function (A) {
  'use strict';
  const { C, $, $$, h, project } = A;
  const open = new Set();
  const keyOf = t => t.projectId + ':' + t.session;
  const groups = new Map();

  const stages = Object.keys(C.STATUS);
  // A filter changes which cards can be selected, never the folder's lane.
  function indexSessions() {
    const index = new Map();
    for (const t of A.state.tasks) {
      if (t.archived || !t.session) continue;
      const key = keyOf(t);
      if (!index.has(key)) index.set(key,{ key, id:t.id, status:t.status, all:[], visible:[] });
      const group = index.get(key);
      if (stages.indexOf(t.status) < stages.indexOf(group.status)) group.status = t.status;
      group.all.push(t);
    }
    return index;
  }

  function laneFilter(phase) {
    const index = indexSessions();
    return t => (t.session ? index.get(keyOf(t))?.status : t.status) === phase;
  }

  function collect(rows) {
    groups.clear();
    const index = indexSessions();
    const entries = [];
    for (const t of rows) {
      const group = t.session && index.get(keyOf(t));
      if (!group || group.all.length < 2) { entries.push(t); continue; }
      if (!group.visible.length) {
        groups.set(group.id,group);
        entries.push({status:group.status, group});
      }
      group.visible.push(t);
    }
    return entries;
  }

  function progress(all) {
    const counts = new Map();
    for (const t of all) {
      const state = A.taskMark(t);
      counts.set(state,(counts.get(state) || 0) + 1);
    }
    const icons = A.markOrder.filter(state=>counts.has(state)).map(state => {
      const n = counts.get(state);
      const label = A.markLabel(state) + ' ' + n + ' 项';
      return `<span class="session-count" role="img" aria-label="${label}">${A.markSymbol(state)}${n}</span>`;
    });
    const done = all.filter(t=>t.status === 'done').length;
    const delivered = done + all.filter(t=>t.status === 'review').length;
    const label = done === all.length ? '已完成' : '已交付';
    return {icons:icons.join(''), label, ratio:delivered + '/' + all.length};
  }

  function operation({all,visible}) {
    if (A.selection) return {select:true};
    if (visible.length < all.length) return {op:'session-show',label:'查看全部'};
    if (A.offline) return {};
    const running = all.find(t=>A.runs[t.id]?.sessionRunId);
    if (running) {
      const run = A.runs[running.id];
      return run.stopping || run.finishing ? {} : {op:'session-stop',label:'停止整组',running,run};
    }
    if (all.some(t=>A.runs[t.id])) return {};
    const pending = all.filter(t=>t.status === 'todo' || t.status === 'doing');
    const review = all.filter(t=>t.status === 'review');
    if (!pending.length && !review.length) return {};
    if (all.some(t=>t.blocked)) return {hint:'仍有任务受阻，请先核对阻塞原因。'};
    if (!project(all[0].projectId)?.path) return {hint:'请在项目管理中绑定工程目录后再使用 AI。'};
    if (!pending.length) return {op:'session-review',label:'批量 AI 验收',tasks:review};
    if (!pending.every(t=>C.canStart(t,A.state.events))) return {hint:'已有任务在进行中，等待当前工作完成后可继续整组执行。'};
    if (!pending[0].branches.length || pending.some(t=>t.branches[0] !== pending[0].branches[0])) {
      return {hint:'整组执行需要待执行任务关联同一开发分支。也可在任务详情中分别执行。'};
    }
    return {op:'session-run',label:'整组执行',tasks:pending};
  }

  function render(group,card) {
    const {all,visible,id,key} = group;
    const t = all[0], expanded = open.has(key);
    const {op,label,select,hint} = operation(group);
    const {icons,label:caption,ratio} = progress(all);
    return `<section class="session-group" data-session-id="${id}">
      <div class="session-head">
        ${select ? `<label class="session-choice"><input type="checkbox" data-select-session="${id}"
          aria-label="选择本组 · ${h(project(t.projectId).name)} · ${h(t.session)}"></label>` : ''}
        <button type="button" class="session-summary" data-do="session-toggle" data-id="${id}"
          aria-expanded="${expanded}" aria-controls="session-${id}">
          <span class="card-head">
            <svg class="folder" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 5a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z"/>
            </svg>
            <span class="card-project" ${A.theme(t.projectId)}>${h(project(t.projectId).name)}</span>
            <span class="session-progress"><span class="caption">${caption} </span>${ratio}</span>
          </span>
          <span class="card-title">${h(t.session)}</span>
          ${visible.length < all.length ? `<span class="small subtle">匹配 ${visible.length} 项</span>` : ''}
          <span class="session-marks">${icons}</span>
        </button>
        ${op ? `<button type="button" class="link${op === 'session-stop' ? ' danger' : ''}" data-do="${op}" data-id="${id}">${label}</button>` : ''}
      </div>
      <div id="session-${id}" class="session-body"${expanded ? '' : ' hidden'}>
        ${expanded ? `${visible.map(t=>card(t,true,'member')).join('')}
          ${hint ? `<p class="small subtle">${hint}</p>` : ''}` : ''}
      </div>
    </section>`;
  }


  function syncSelection(visible) {
    for (const box of $$('[data-select-session]')) {
      const rows = groups.get(Number(box.dataset.selectSession)).visible.filter(t=>visible.has(t.id));
      const count = rows.filter(t=>A.selection.has(t.id)).length;
      box.disabled = !rows.length;
      box.checked = count > 0 && count === rows.length;
      box.indeterminate = count > 0 && count < rows.length;
    }
  }

  function select(box) {
    const members = groups.get(Number(box.dataset.selectSession)).visible;
    const eligible = new Set(A.selectable().map(t=>t.id));
    for (const t of members) {
      if (box.checked && eligible.has(t.id)) A.selection.set(t.id,t.version);
      else A.selection.delete(t.id);
    }
    A.syncSelection();
  }

  async function action(el) {
    A.hideTaskPreview();
    const id = Number(el.dataset.id), op = el.dataset.do;
    const group = groups.get(id);
    C.ensure(group,'会话已更新，请重新选择');
    const {key} = group;
    if (op === 'session-toggle' || op === 'session-show') {
      const refocus = el.matches(':focus-visible');
      if (op === 'session-show') {
        open.add(key);
        A.filter = A.cleanFilter();
        A.render();
      } else {
        if (open.has(key)) open.delete(key); else open.add(key);
        A.results();
      }
      const header = $('.session-summary[data-id="' + id + '"]');
      if (refocus) header?.focus({preventScroll:true});
      if (op === 'session-show') header?.scrollIntoView({block:'nearest'});
      return;
    }
    const next = operation(group);
    C.ensure(op === next.op,'会话进度已变化，请重新确认');
    if (op === 'session-run') return A.executeSession(next.tasks);
    if (op === 'session-review') return A.reviewSession(next.tasks);
    if (op === 'session-stop') return A.stopSession(next.running.id,next.run);
  }
  A.sessions = {collect,laneFilter,render,select,syncSelection,action};
})(window.Board);
