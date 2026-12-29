(function (A) {
  'use strict';
  const { C, $, $$, h, task, project } = A;
  const panel = $('#panel');
  const prompt = $('#question');
  const preview = $('#task-preview');
  let previewCard, previewNumber, showTimer;

  // Appearance is a browser preference, independent of board data and backups.
  function setupAppearance() {
    const key = 'engineering-board:appearance';
    const system = matchMedia('(prefers-color-scheme: dark)');
    const choice = $('#appearance');
    function apply() {
      const auto = choice.value === 'system';
      const mode = auto ? (system.matches ? 'dark' : 'light') : choice.value;
      document.documentElement.dataset.appearance = mode;
      const name = mode === 'dark' ? '深色' : '浅色';
      choice.title = auto ? '外观 · 跟随系统（' + name + '）' : '外观 · ' + name;
    }
    function restore(value) {
      choice.value = value === 'light' || value === 'dark' ? value : 'system';
      apply();
    }
    let saved;
    try { saved = localStorage.getItem(key); } catch { /* Storage may be disabled. */ }
    restore(saved);
    choice.addEventListener('change', () => {
      apply();
      try {
        if (choice.value === 'system') localStorage.removeItem(key);
        else localStorage.setItem(key, choice.value);
      } catch {
        A.toast('浏览器无法保存外观设置，本页仍可切换');
      }
    });
    system.addEventListener('change', apply);
    window.addEventListener('storage', e => {
      if (e.key === key || e.key === null) restore(e.newValue);
    });
  }
  setupAppearance();

  A.hideTaskPreview = () => {
    clearTimeout(showTimer);
    previewCard?.removeAttribute('aria-describedby');
    previewNumber?.removeEventListener('wheel', scrollPreview);
    previewCard = previewNumber = null;
    preview.hidden = true;
    preview.replaceChildren();
  };

  // The floating layer lets clicks and drags reach the original card.
  function scrollPreview(e) {
    if (e.ctrlKey || e.shiftKey || !e.deltaY) return;
    const before = preview.scrollTop;
    const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? preview.clientHeight : 1;
    preview.scrollTop += e.deltaY * unit;
    if (preview.scrollTop !== before) e.preventDefault();
  }

  function positionPreview(card) {
    const box = card.getBoundingClientRect();
    const margin = 12;
    const width = Math.min(document.body.clientWidth - 2 * margin, Math.max(box.width, 264));
    preview.style.width = width + 'px';
    preview.style.padding = getComputedStyle(card).padding;
    const right = document.body.clientWidth - width - margin;
    const bottom = document.documentElement.clientHeight - preview.offsetHeight - margin;
    preview.style.left = Math.max(margin, Math.min(box.left, right)) + 'px';
    preview.style.top = Math.max(margin, Math.min(box.top, bottom)) + 'px';
  }

  function showPreview(card, number) {
    A.hideTaskPreview();
    if (A.selection) return;
    previewCard = card;
    previewNumber = number;
    showTimer = setTimeout(() => {
      const t = task(card.dataset.id);
      if (!t || !card.isConnected || A.drag || panel.open || prompt.open) return A.hideTaskPreview();
      preview.innerHTML = A.taskPreview(t);
      A.paintThemes(preview);
      preview.hidden = false;
      preview.scrollTop = 0;
      positionPreview(card);
      card.setAttribute('aria-describedby', preview.id);
      if (preview.scrollHeight > preview.clientHeight) number?.addEventListener('wheel', scrollPreview, {passive:false});
    }, number ? 160 : 0);
  }
  $('#main').addEventListener('pointerover', e => {
    const number = e.target.closest('.task-card .card-head > .id');
    if (!number || number.contains(e.relatedTarget) || e.pointerType === 'touch' || e.buttons || A.drag) return;
    showPreview(number.closest('.task-card'), number);
  });
  $('#main').addEventListener('pointerout', e => {
    const source = previewNumber || previewCard;
    if (source?.contains(e.target) && !source.contains(e.relatedTarget)) A.hideTaskPreview();
  });
  $('#main').addEventListener('focusin', e => {
    if (e.target.matches('.task-card:focus-visible')) showPreview(e.target);
  });
  $('#main').addEventListener('focusout', e => {
    if (e.target === previewCard) A.hideTaskPreview();
  });
  document.addEventListener('scroll', e => {
    if (previewCard && e.target !== preview) A.hideTaskPreview();
  }, true);
  window.addEventListener('resize', A.hideTaskPreview);
  window.addEventListener('blur', A.hideTaskPreview);

  // The keyboard target is replaced by the render. Leave pointer users alone.
  function redraw(source, target, render = A.render) {
    const refocus = source === document.body || source?.matches('#main :focus-visible');
    render();
    if (refocus) $(target)?.focus({preventScroll:true});
  }
  function endSelection(source) {
    A.selection = null;
    redraw(source, '[data-do=batch-start]');
  }
  function toggleLane(status) {
    const refocus = document.activeElement.matches('.lane :focus-visible');
    A.expandedLane = A.expandedLane === status ? '' : status;
    A.results();
    const header = $('.lane.' + status + ' header');
    header?.scrollIntoView({block:'nearest'});
    if (refocus && header) $('.lane-toggle',header).focus({preventScroll:true});
  }
  $('#main').addEventListener('dblclick', e => {
    const lane = e.target.closest('.kanban .lane');
    if (!lane || e.target.closest('button') || A.drag || e.button !== 0) return;
    e.preventDefault();
    toggleLane(lane.dataset.drop);
  });

  function navigate(view) {
    A.selection = null;
    A.expandedLane = '';
    A.view = view;
    A.showArchivedProjects = false;
    A.render();
    window.scrollTo(0,0);
  }
  function selectProject(pid) {
    A.selection = null;
    A.expandedLane = '';
    A.pid = Number(pid);
    A.filter = A.cleanFilter();
    A.gitQuery = A.logQuery = '';
    A.logKind = '';
    redraw($('#project-select'), '#project-select');
  }
  A.branchTasks = (pid, branch) => {
    A.pid = Number(pid);
    A.filter = { ...A.cleanFilter(), branch: branch ? pid + ':' + branch : 'none' };
    A.mode = 'status';
    navigate('board');
  };

  async function move(t, status, dest, origin) {
    if (!t || t.archived) return;
    const data = { status };
    if (dest) {
      C.ensure(t.projectId === dest.pid, '分支只能在同一项目内关联');
      if (dest.branch !== origin) {
        data.branches = dest.branch ? [dest.branch,...t.branches.filter(b=>b!==origin && b!==dest.branch)] : [];
      }
    }
    if (t.status === status && !data.branches) return;
    if (status === 'done' && t.status !== 'done' && t.checks.some(c=>!c.done)) {
      if (!await A.ask('验收项尚未全部勾选', '仍将 ' + A.taskLabel(t) + ' 标为已完成？','标为完成','',true)) { A.render(); return; }
    }
    if (data.branches && !data.branches.length && t.branches.length > 1) {
      if (!await A.ask('移除所有关联分支？','任务将保留在原项目内。','移除关联','',true)) return;
    }
    await A.save({ type: 'task.edit', id:t.id, version:t.version, data });
    A.render();
    A.toast(A.taskLabel(t) + '　' + C.STATUS[status] + (data.branches ? '　' + (dest.branch || '未关联分支') : ''));
  }

  async function action(el) {
    const d = el.dataset;
    const op = d.do;
    const pid = Number(d.p);
    if (panel.contains(el)) return A.panelAction(op,el);
    switch (op) {
      case 'navigate': return navigate(d.view);
      case 'refresh':
        await A.load();
        A.render();
        if (A.offline) A.toast('已刷新');
        else A.refreshGit(true).then(() => {
          if (!A.gitError && !Object.values(A.repos).some(r=>r.stale) && !Object.values(A.sources).some(s=>s.error)) A.toast('已刷新');
          else A.toast('部分仓库未同步，请在项目管理中检查连接',true);
        });
        break;
      case 'backup': return A.openBackup();
      case 'clear':
        A.expandedLane = '';
        A.filter = A.cleanFilter();
        return redraw(el, '#task-q');
      case 'archive-filter':
        A.expandedLane = '';
        A.filter = { ...A.cleanFilter(), archived:!A.filter.archived };
        return redraw(el, '[data-do=archive-filter]');
      case 'mode':
        A.mode = d.mode;
        A.expandedLane = '';
        A.filter.status = '';
        return redraw(el, '.segments [aria-pressed=true]');
      case 'toggle-lane': return toggleLane(el.closest('.lane').dataset.drop);
      case 'session-toggle': case 'session-show': case 'session-run': case 'session-review': case 'session-stop':
        return A.sessions.action(el);
      case 'sort': {
        const left = el.closest('.scroll').scrollLeft;
        A.sort = d.by;
        redraw(el, `[data-do=sort][data-by="${d.by}"]`, A.results);
        const scroller = $('#results .scroll');
        if (scroller) scroller.scrollLeft = left;
        break;
      }
      case 'batch-start': A.selection = new Map(); A.render(); $('#select-all')?.focus(); break;
      case 'batch-end': return endSelection(el);
      case 'batch': return A.view === 'projects' ? A.manageProjects(d.op) : A.manageTasks(d.op);
      case 'stop-batch-review': return A.stopBatchReview(d.batchId);
      case 'task': {
        A.hideTaskPreview();
        const id = Number(d.id);
        if (!A.selection) return A.openTask(id);
        if (A.selection.has(id)) A.selection.delete(id);
        else A.selection.set(id, task(id).version);
        A.syncSelection();
        break;
      }
      case 'add-task': {
        let p = A.pid, branch;
        if (A.filter.branch && A.filter.branch !== 'none') {
          const pos = A.filter.branch.indexOf(':');
          p = Number(A.filter.branch.slice(0,pos));
          branch = A.filter.branch.slice(pos+1);
        } else if (A.filter.branch === 'none') branch = '';
        return A.openTask(0,{ p, branch });
      }
      case 'new-project': return A.openProject(0,d.host);
      case 'project-archive-filter':
        A.selection = null;
        A.showArchivedProjects = !A.showArchivedProjects;
        return redraw(el, '[data-do=project-archive-filter]');
      case 'edit-project': return A.openProject(pid);
      case 'link-project': return A.linkProject(pid);
      case 'archive-project': return A.archiveProject(pid);
      case 'delete-project': return A.deleteProject(pid);
      case 'connection': return A.openConnection(d.host);
      case 'goto-project': selectProject(pid); return navigate('board');
      case 'branch-tasks': return A.branchTasks(pid,d.branch);
      case 'trees': return A.openTrees(pid,d.branch);
      case 'history': return A.openHistory(pid,d.branch);
      case 'compare': A.openCompare(pid,d.branch).catch(A.error); return;
      case 'new-branch': return A.openBranch(pid);
      case 'report': return A.report();
      case 'more-log': A.logLimit = (A.logLimit || 60) + 60; A.results(); break;
    }
  }

  document.addEventListener('click', e => {
    const row = e.target.closest('[data-project-row]');
    if (row && !e.target.closest('label')) return $('[data-select-project]',row).click();
    const el = e.target.closest('[data-do]');
    if (!el || el.disabled || prompt.open || A.drag) return;
    e.preventDefault();
    A.guard(() => action(el));
  });
  $('#main').addEventListener('change', e => {
    const el = e.target;
    if (el.id === 'project-select') return selectProject(el.value);
    if (el.dataset.selectSession) return A.sessions.select(el);
    if (el.dataset.selectProject) {
      const id = Number(el.dataset.selectProject);
      if (el.checked) A.selection.set(id, project(id).version);
      else A.selection.delete(id);
      return A.syncSelection();
    }
    if (el.id === 'select-all') {
      A.selection = new Map(el.checked ? A.selectable().map(t => [t.id, t.version]) : []);
      return A.syncSelection();
    }
    if (el.dataset.changeStatus) {
      const t = task(el.dataset.changeStatus);
      const target = el.value;
      el.value = t.status;
      A.guard(() => move(t,target));
      return;
    }
    if (el.dataset.filter) A.filter[el.dataset.filter] = el.value;
    else if (el.id === 'remote-refs') A.remoteRefs = el.checked;
    else if (el.id === 'show-empty') {
      A.showEmptyRefs = el.checked;
      return redraw(el, '#show-empty', A.results);
    } else if (el.id === 'log-kind') A.logKind = el.value;
    else return;
    A.results();
  });
  $('#main').addEventListener('input', e => {
    if (e.target.id === 'task-q') A.filter.q = e.target.value;
    else if (e.target.id === 'git-q') A.gitQuery = e.target.value;
    else if (e.target.id === 'log-q') A.logQuery = e.target.value;
    else return;
    A.results();
  });

  function unmark() { for (const el of $$('.drop')) el.classList.remove('drop'); }
  function endDrag() {
    unmark();
    $('.dragging')?.classList.remove('dragging');
    A.drag = null;
  }
  document.addEventListener('dragstart', e => {
    const card = e.target.closest('.task-card[draggable=true]');
    if (!card) return;
    A.hideTaskPreview();
    const t = task(card.dataset.id);
    A.drag = { t, from:card.closest('[data-drop]')?.dataset.branch };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain',A.taskLabel(t));
    card.classList.add('dragging');
  });
  document.addEventListener('dragover', e => {
    if (!A.drag) return;
    const cell = e.target.closest('[data-drop]');
    if (!cell || (cell.dataset.p && Number(cell.dataset.p) !== A.drag.t.projectId)) { unmark(); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!cell.classList.contains('drop')) { unmark(); cell.classList.add('drop'); }
  });
  document.addEventListener('drop', e => {
    const cell = e.target.closest('[data-drop]');
    if (!A.drag || !cell) return;
    e.preventDefault();
    const drag = A.drag;
    endDrag();
    const d = cell.dataset;
    A.guard(() => move(drag.t,d.drop,d.p ? { pid:Number(d.p), branch:d.branch } : null,drag.from));
  });
  document.addEventListener('dragend',endDrag);
  document.addEventListener('keydown', e => {
    if (e.isComposing || prompt.open || $('#main').inert) return;
    if (panel.open) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#panel-form').requestSubmit(); }
      return;
    }
    if (e.key === 'Escape') {
      if (A.selection) endSelection(e.target);
      else if (A.expandedLane && !A.drag) toggleLane(A.expandedLane);
      return A.hideTaskPreview();
    }
    if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.target === previewCard && preview.scrollHeight > preview.clientHeight && ['ArrowDown','ArrowUp'].includes(e.key)) {
      e.preventDefault();
      preview.scrollTop += e.key === 'ArrowDown' ? 48 : -48;
    } else if (e.key === '/') { e.preventDefault(); $('.search')?.focus(); }
    else if (e.key.toLowerCase() === 'n' && A.view === 'board') { e.preventDefault(); $('[data-do=add-task]')?.click(); }
  });

  async function start() {
    try {
      if (!await A.bootstrap()) return;
      A.render();
      const id = Number(location.hash.match(/^#task-(\d+)$/)?.[1]);
      if (id && task(id) && project(task(id).projectId)) A.openTask(id);
      if (A.offline) {
        window.addEventListener('storage',e => {
          if (e.key === A.storage) A.load().then(() => { A.refreshView(); A.markStale(); }).catch(A.error);
        });
      } else {
        A.refreshGit();
        const poll = async () => {
          await A.poll();
          setTimeout(poll, Object.keys(A.runs).length ? 1200 : 4500);
        };
        setTimeout(poll, 4500);
        setInterval(() => { if (!document.hidden && !A.drag) A.refreshGit(); }, 30000);
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) return;
          A.poll();
          if (!A.connected || Date.now() - Date.parse(A.connected) > 30000) A.refreshGit();
        });
      }
    } catch (error) {
      $('#main').innerHTML = `<div class="empty"><p>${h(error.message)}</p><button id="restart">重新加载</button></div>`;
      $('#restart').onclick = () => location.reload();
    }
  }
  start();
})(window.Board);
