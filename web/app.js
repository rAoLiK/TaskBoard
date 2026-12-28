(function (A) {
  'use strict';
  const { C, $, $$, h, task, project } = A;
  const panel = $('#panel');
  const prompt = $('#question');
  function navigate(view) {
    A.view = view;
    A.render();
    window.scrollTo(0,0);
  }
  function selectProject(pid) {
    A.pid = Number(pid);
    A.filter = A.cleanFilter();
    A.gitQuery = A.logQuery = '';
    A.logKind = '';
    A.render();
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
      if (!await A.ask('验收项尚未全部勾选', '仍将 ' + C.code(t.id) + ' 标为已完成？','标为完成','',true)) { A.render(); return; }
    }
    if (data.branches && !data.branches.length && t.branches.length > 1) {
      if (!await A.ask('移除所有关联分支？','任务将保留在原项目内。','移除关联','',true)) return;
    }
    await A.save({ type: 'task.edit', id:t.id, version:t.version, data });
    A.render();
    A.toast(C.code(t.id) + '　' + C.STATUS[status] + (data.branches ? '　' + (dest.branch || '未关联分支') : ''));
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
      case 'clear': A.filter = A.cleanFilter(); A.render(); break;
      case 'archive-filter':
        A.filter = { ...A.cleanFilter(), archived:!A.filter.archived };
        A.render();
        break;
      case 'mode': A.mode = d.mode; A.filter.status = ''; A.render(); break;
      case 'sort': A.sort = d.by; A.results(); break;
      case 'task': return A.openTask(Number(d.id));
      case 'add-task': {
        let p = pid || A.pid;
        let branch = d.branch;
        if (!pid && A.filter.branch && A.filter.branch !== 'none') {
          const pos = A.filter.branch.indexOf(':');
          p = Number(A.filter.branch.slice(0,pos));
          branch = A.filter.branch.slice(pos+1);
        } else if (A.filter.branch === 'none') branch = '';
        return A.openTask(0,{ p, branch, status:d.status });
      }
      case 'new-project': return A.openProject(0,d.host);
      case 'edit-project': return A.openProject(pid);
      case 'link-project': return A.linkProject(pid);
      case 'archive-project': return A.archiveProject(pid);
      case 'connection': return A.openConnection(d.host);
      case 'goto-project': selectProject(pid); return navigate('board');
      case 'goto-git': selectProject(pid); return navigate('git');
      case 'branch-tasks': return A.branchTasks(pid,d.branch);
      case 'trees': return A.openTrees(pid,d.branch);
      case 'compare': A.openCompare(pid,d.branch).catch(A.error); return;
      case 'new-branch': return A.openBranch(pid);
      case 'report': return A.report();
      case 'more-log': A.logLimit = (A.logLimit || 60) + 60; A.results(); break;
    }
  }

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-do]');
    if (!el || el.disabled || prompt.open || A.drag) return;
    e.preventDefault();
    A.guard(() => action(el));
  });
  $('#main').addEventListener('change', e => {
    const el = e.target;
    if (el.id === 'project-select') return selectProject(el.value);
    if (el.dataset.changeStatus) {
      const t = task(el.dataset.changeStatus);
      const target = el.value;
      el.value = t.status;
      A.guard(() => move(t,target));
      return;
    }
    if (el.dataset.filter) A.filter[el.dataset.filter] = el.type === 'checkbox' ? el.checked : el.value;
    else if (el.id === 'remote-refs') A.remoteRefs = el.checked;
    else if (el.id === 'show-empty') A.showEmptyRefs = el.checked;
    else if (el.id === 'log-kind') A.logKind = el.value;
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
    const t = task(card.dataset.id);
    A.drag = { t, from:card.closest('[data-drop]')?.dataset.branch };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain',C.code(t.id));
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
    if (e.isComposing || prompt.open) return;
    if (panel.open) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#panel-form').requestSubmit(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.key === '/') { e.preventDefault(); $('.search')?.focus(); }
    else if (e.key.toLowerCase() === 'n' && A.view === 'board') { e.preventDefault(); A.openTask(); }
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
        setInterval(A.poll, 4500);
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
