(function (A) {
  'use strict';
  const { C, $, $$, h, task, project } = A;
  const panel = $('#panel');
  const prompt = $('#question');
  const preview = $('#task-preview');
  let previewCard, showTimer;

  // Appearance is a browser preference, independent of board data and backups.
  function setupAppearance() {
    const key = 'engineering-board:appearance';
    const system = matchMedia('(prefers-color-scheme: dark)');
    const button = $('#appearance');
    function apply() {
      const auto = button.dataset.mode === 'system';
      const dark = auto ? system.matches : button.dataset.mode === 'dark';
      document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
      const label = dark ? '切换到浅色' : '切换到深色';
      button.setAttribute('aria-label', label);
      button.title = label + (auto ? '（当前跟随系统）' : '（Shift + 点击恢复跟随系统）');
    }
    function setPreference(value) {
      button.dataset.mode = value === 'light' || value === 'dark' ? value : 'system';
      apply();
    }
    let saved;
    try { saved = localStorage.getItem(key); } catch { /* Storage may be disabled. */ }
    setPreference(saved);
    button.addEventListener('click', e => {
      const next = document.documentElement.dataset.appearance === 'dark' ? 'light' : 'dark';
      setPreference(e.shiftKey ? 'system' : next);
      try {
        if (e.shiftKey) localStorage.removeItem(key);
        else localStorage.setItem(key, next);
      } catch {
        A.toast('浏览器无法保存外观设置，本页仍可切换');
      }
    });
    system.addEventListener('change', apply);
    window.addEventListener('storage', e => {
      if (e.key === key || e.key === null) setPreference(e.newValue);
    });
  }
  setupAppearance();

  // Use the same names as the status filter and screen readers. A fixed
  // tooltip stays visible at the edges of independently scrolling lanes.
  const markTip = $('#mark-tip');
  const markTarget = '.task-mark, .session-count';
  let markTimer;
  function hideMarkTip() {
    clearTimeout(markTimer);
    markTip.hidden = true;
  }
  function showMarkTip() {
    const target = $('.task-mark:hover, .session-count:hover');
    if (!target || A.drag || panel.open || prompt.open) return hideMarkTip();
    const box = target.getBoundingClientRect();
    markTip.textContent = target.getAttribute('aria-label');
    markTip.hidden = false;
    const {width,height} = markTip.getBoundingClientRect();
    const count = target.matches('.session-count');
    const left = count ? box.left : box.left + (box.width - width) / 2;
    const below = box.top < height + 12 || (count && box.bottom + height + 12 <= window.innerHeight);
    markTip.style.left = Math.max(8,Math.min(left,document.documentElement.clientWidth-width-8)) + 'px';
    markTip.style.top = (below ? box.bottom+6 : box.top-height-6) + 'px';
  }
  A.syncMarkTip = () => { if (!markTip.hidden) showMarkTip(); };
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || e.buttons || !e.target.matches(markTarget)) return;
    clearTimeout(markTimer);
    markTimer = setTimeout(showMarkTip,160);
  });
  document.addEventListener('pointerout', e => {
    if (e.target.matches(markTarget)) hideMarkTip();
  });
  for (const event of ['pointerdown','keydown','blur','resize']) {
    window.addEventListener(event, hideMarkTip, true);
  }
  window.addEventListener('scroll', () => {
    if (!markTip.hidden) hideMarkTip();
  }, true);

  A.hideTaskPreview = () => {
    clearTimeout(showTimer);
    previewCard?.removeAttribute('aria-describedby');
    previewCard = null;
    preview.hidden = true;
    preview.replaceChildren();
  };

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

  function fillPreview(card) {
    previewCard = card;
    preview.innerHTML = A.taskPreview(task(card.dataset.id));
    A.paintThemes(preview);
    preview.draggable = card.draggable;
    card.setAttribute('aria-describedby', preview.id);
  }

  // Background refresh replaces the cards. Keep the floating frame anchored
  // under the pointer, even for a task shown on several branch rows.
  A.syncTaskPreview = () => {
    A.syncMarkTip();
    if (!previewCard) return;
    if (A.selection || (!preview.hidden && !preview.matches(':hover'))) return A.hideTaskPreview();
    const branch = previewCard.closest('[data-branch]')?.dataset.branch;
    const card = $$(`.task-card[data-id="${previewCard.dataset.id}"]`).find(el =>
      el.closest('[data-branch]')?.dataset.branch === branch);
    if (!card) return A.hideTaskPreview();
    if (preview.hidden) {
      previewCard = card;
      return;
    }
    const top = preview.scrollTop;
    fillPreview(card);
    preview.scrollTop = top;
  };

  function showPreview(card, delay = 0) {
    A.hideTaskPreview();
    if (A.selection) return;
    previewCard = card;
    showTimer = setTimeout(() => {
      const source = previewCard;
      if (!source?.isConnected || !task(source.dataset.id) || A.drag || panel.open || prompt.open ||
          (delay && !source.querySelector('.card-head > .id:hover'))) return A.hideTaskPreview();
      fillPreview(source);
      preview.hidden = false;
      preview.scrollTop = 0;
      positionPreview(source);
    }, delay);
  }
  preview.addEventListener('pointerleave', A.hideTaskPreview);
  preview.addEventListener('click', () => previewCard?.click());
  // Closing the overlay or scrolling a card under a stationary cursor fires
  // pointerover too. Only an actual pointer move should start the hover delay.
  $('#main').addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || e.buttons || A.drag || A.selection || !e.target.matches('.task-card .card-head > .id')) return;
    const card = e.target.closest('.task-card');
    if (card !== previewCard) showPreview(card, 160);
  });
  $('#main').addEventListener('pointerout', e => {
    if (preview.hidden && previewCard?.contains(e.target)) A.hideTaskPreview();
  });
  $('#main').addEventListener('pointerdown', () => {
    if (preview.hidden && previewCard) A.hideTaskPreview();
  });
  $('#main').addEventListener('focusin', e => {
    if (e.target.matches('.task-card:focus-visible')) showPreview(e.target);
  });
  $('#main').addEventListener('focusout', e => {
    if (e.target === previewCard && !preview.matches(':hover')) A.hideTaskPreview();
  });
  document.addEventListener('scroll', e => {
    if (!preview.hidden && e.target !== preview && !preview.matches(':hover')) A.hideTaskPreview();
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
  function showFilters(open) {
    A.filtersOpen[A.view] = open;
    $('.filters').hidden = !open;
    $('#filter-toggle').setAttribute('aria-expanded', String(open));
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
      case 'filter-toggle':
        showFilters(!A.filtersOpen[A.view]);
        if (A.filtersOpen[A.view] && el.matches(':focus-visible')) $('.search').focus();
        return;
      case 'clear':
        if (A.view === 'git') {
          A.gitQuery = '';
          A.remoteRefs = false;
        } else if (A.view === 'log') {
          A.logQuery = A.logKind = '';
        } else {
          A.expandedLane = '';
          A.filter = A.cleanFilter();
        }
        return redraw(el, A.filtersOpen[A.view] ? '.search' : '#filter-toggle');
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
    const card = e.target === preview ? previewCard : e.target.closest('.task-card');
    if (!card?.draggable) return;
    if (e.target === preview) {
      e.dataTransfer.setDragImage(card, 20, 20);
      requestAnimationFrame(A.hideTaskPreview);
    } else A.hideTaskPreview();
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
      if (previewCard) return A.hideTaskPreview();
      if (A.selection) endSelection(e.target);
      else if (A.expandedLane && !A.drag) toggleLane(A.expandedLane);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.target === previewCard && preview.scrollHeight > preview.clientHeight && ['ArrowDown','ArrowUp'].includes(e.key)) {
      e.preventDefault();
      preview.scrollTop += e.key === 'ArrowDown' ? 48 : -48;
    } else if (e.key === '/' && $('#filter-toggle')) {
      e.preventDefault();
      showFilters(true);
      $('.search').focus();
    } else if (e.key.toLowerCase() === 'n' && A.view === 'board') { e.preventDefault(); $('[data-do=add-task]')?.click(); }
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
