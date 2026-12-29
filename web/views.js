(function (A) {
  'use strict';
  const { C, $, $$, h, date, today, option, options, optList, project, repo, scoped } = A;
  const marked = on => on ? ' checked' : '';
  const pressed = on => on ? 'true' : 'false';
  const PAGES = { board: '任务看板', git: 'Git 分支', log: '协作记录', projects: '项目管理' };
  const lower = value => String(value).toLocaleLowerCase();
  const includes = (values, q) => !q || lower(values.join(' ')).includes(lower(q.trim()));
  const active = p => A.state.tasks.filter(t => t.projectId === p.id && !t.archived);
  const inBranch = (p, branch) => active(p).filter(t => t.branches.includes(branch));
  const statusLabels = Object.entries(C.STATUS);
  const keyOf = (p, name) => p.id + ':' + name;
  function branchSelect(selected) {
    return scoped().map(p => {
      const names = A.branchNames(p.id);
      if (!names.length) return '';
      return `<optgroup label="${h(p.name)}">${names.map(b => option(keyOf(p,b), b, selected)).join('')}</optgroup>`;
    }).join('');
  }
  A.filtered = () => {
    const f = A.filter;
    const valid = new Map(scoped().map(p => [p.id, p]));
    const hits = new Set(f.q ? A.state.events.filter(e => e.taskId && includes([e.note], f.q)).map(e => e.taskId) : []);
    const rows = A.state.tasks.filter(t => {
      const p = valid.get(t.projectId);
      if (!p || t.archived !== f.archived || (f.status && t.status !== f.status)) return false;
      if (f.role && (f.role.includes(':') ? f.role !== t.role + ':' + t.owner : f.role !== t.role)) return false;
      if (f.priority && f.priority !== t.priority || (f.blocked && !t.blocked)) return false;
      if (f.branch === 'none' ? t.branches.length > 0 : f.branch && !t.branches.some(b => keyOf(p,b) === f.branch)) return false;
      return hits.has(t.id) || includes([C.code(t.id), t.title, t.owner, C.ROLE[t.role], p.name, t.description,
        ...t.branches, ...t.commits, t.result, t.artifacts, t.blocked, ...t.checks.map(c => c.text)], f.q);
    });
    return rows.sort((a, b) => {
      if (A.sort === 'due') return (a.due || '9999').localeCompare(b.due || '9999') || b.id - a.id;
      if (A.sort === 'updated' || (a.status === 'done' && b.status === 'done' && A.mode === 'status')) return b.updated.localeCompare(a.updated) || b.id - a.id;
      if (A.sort === 'id') return b.id - a.id;
      return a.priority.localeCompare(b.priority) || (a.due || '9999').localeCompare(b.due || '9999') || b.id - a.id;
    });
  };

  function projectPicker() {
    const p = project(A.pid);
    const title = p?.name || '全部项目';
    return `<label class="picker">
      <span aria-hidden="true">${h(title)}</span>
      <select id="project-select" aria-label="当前项目">${option(0,'全部项目',A.pid)}
        ${A.activeProjects().map(p => option(p.id, p.name, A.pid)).join('')}
      </select>
    </label>`;
  }
  function heading(action) {
    return `<div class="pagehead">
      ${projectPicker()}
      <div class="actions">${action}</div></div>`;
  }
  function batchBar(archived) {
    if (!A.selection) return '';
    const projects = A.view === 'projects';
    return `<div class="batch-bar row" role="group" aria-label="批量管理">
      <label class="check"><input type="checkbox" id="select-all">全选</label>
      <span id="selection-count" role="status"></span>
      ${projects || archived ? '' : '<button class="link" data-do="batch" data-op="edit">批量修改</button>'}
      <button class="link" data-do="batch" data-op="${archived ? 'restore' : 'archive'}">${archived ? '恢复' : '归档'}</button>
      <button class="link danger" data-do="batch" data-op="delete">${projects ? '永久删除' : '删除'}</button>
      <span class="spacer"></span><button class="link" data-do="batch-end">退出多选</button>
    </div>`;
  }
  function board() {
    const f = A.filter;
    const rows = A.filtered();
    const modes = { status: '按状态', branches: '按分支', list: '列表' };
    const owners = [...new Set(A.state.tasks.filter(t => t.owner && (!A.pid || t.projectId === A.pid))
      .map(t => t.role + ':' + t.owner))].sort();
    const controls = `<div class="segments" role="group" aria-label="任务视图">
      ${Object.entries(modes).map(([v, name]) => `<button data-do="mode" data-mode="${v}" aria-pressed="${pressed(A.mode === v)}">${name}</button>`).join('')}
      </div>
      <button class="primary" data-do="add-task"${A.activeProjects().length ? '' : ' disabled'}>新建任务</button>`;
    return `${heading(controls)}
      <div class="filters task-filters">
        <input id="task-q" class="search" type="search" placeholder="搜索任务、编号或提交" aria-label="搜索任务" value="${h(f.q)}">
        <select id="branch-filter" data-filter="branch" aria-label="分支筛选" class="branch-filter">
          <option value="">全部分支</option>${option('none','未关联分支',f.branch)}${branchSelect(f.branch)}</select>
        <select id="role-filter" data-filter="role" aria-label="负责人筛选"><option value="">全部负责人</option>
          ${options(C.ROLE, f.role)}
          ${owners.map(key => option(key,C.ROLE[key.split(':')[0]] + ' · ' + key.slice(key.indexOf(':')+1),f.role)).join('')}</select>
        <select id="priority-filter" data-filter="priority" aria-label="优先级筛选"><option value="">全部优先级</option>${optList(C.PRIORITY, f.priority)}</select>
        ${A.mode === 'list' ? `<select id="status-filter" aria-label="状态筛选" data-filter="status"><option value="">全部状态</option>${options(C.STATUS,f.status)}</select>` : ''}
        <div class="filter-tools">
          <label class="check"><input type="checkbox" data-filter="blocked"${marked(f.blocked)}>仅阻塞</label>
          <button data-do="clear" class="link" id="clear"${Object.values(f).some(Boolean) ? '' : ' hidden'}>清除筛选</button>
          <div class="filter-actions">
            ${!A.selection && scoped().length ? '<button class="link" data-do="batch-start">批量管理</button>' : ''}
            <button class="link archive-filter" aria-pressed="${pressed(f.archived)}" data-do="archive-filter">${f.archived ? '返回当前任务' : '已归档'}</button>
          </div>
        </div>
      </div>
      ${batchBar(f.archived)}
      <div id="results">${boardBody(rows)}</div>`;
  }

  A.selectable = () => A.view === 'projects' ? A.state.projects.filter(p => p.archived === A.showArchivedProjects)
    : A.filtered().filter(t => !A.offline || !project(t.projectId).taskHead);
  A.syncSelection = () => {
    if (!A.selection || !$('#select-all')) return;
    const visible = new Map(A.selectable().map(t => [t.id, t.version]));
    for (const [id, version] of A.selection) {
      if (visible.get(id) !== version) A.selection.delete(id);
    }
    const n = A.selection.size;
    const all = $('#select-all');
    all.disabled = !visible.size;
    all.checked = !!n && n === visible.size;
    all.indeterminate = !!n && n < visible.size;
    $('#selection-count').textContent = '已选 ' + n + (A.view === 'projects' ? ' 个项目' : ' 项');
    for (const el of $$('[data-do=batch]')) el.disabled = !n;
    if (A.view === 'projects') {
      for (const box of $$('[data-select-project]')) {
        box.checked = A.selection.has(Number(box.dataset.selectProject));
        box.closest('tr').classList.toggle('selected', box.checked);
      }
      const readOnly = A.offline && A.state.projects.some(p => p.taskHead && A.selection.has(p.id));
      const del = $('[data-do=batch][data-op=delete]');
      del.disabled = !n || readOnly;
      del.title = readOnly ? '请启动本机服务后删除已接入工程任务的项目' : '';
      return;
    }
    for (const el of $$('#results button[data-do=task]')) {
      const id = Number(el.dataset.id);
      const selected = A.selection.has(id);
      el.disabled = !visible.has(id);
      el.setAttribute('aria-pressed', pressed(selected));
      el.closest('tr[data-do=task]')?.classList.toggle('selected', selected);
    }
  };

  const priority = t => `<span class="priority p${t.priority.slice(1)}">${t.priority}</span>`;
  function due(t) {
    if (!t.due || t.status === 'done') return '';
    const late = t.due < today();
    return `<span class="${late ? 'danger' : 'subtle'}" title="截止 ${t.due}">${late ? '逾期 ' : ''}${t.due.slice(5)}</span>`;
  }
  function branchLabel(t, view) {
    const [first, ...others] = t.branches;
    if (!first) return view === 'list' ? '<span class="subtle">未关联分支</span>' : '';
    if (view === 'preview') {
      return `<span class="branch-name mono">${h(t.branches.join('\n'))}</span>`;
    }
    const title = view === 'list' ? ` title="${h(t.branches.join(' · '))}"` : '';
    const more = others.length ? `<span class="more">+${others.length}</span>` : '';
    return `<span class="branch-name mono"${title}><bdi>${h(first)}</bdi>${more}</span>`;
  }
  function cardSummary(t, view = 'card') {
    return `<span class="card-head">
        <span class="id">${C.code(t.id)}</span>
        <span class="card-project">${h(project(t.projectId).name)}</span>
        ${priority(t)}
      </span>
      <span class="card-title">${h(t.title)}</span>
      ${branchLabel(t, view)}`;
  }
  function card(t, compact = false) {
    return `<button class="task-card${compact ? ' compact' : ''}" type="button" data-do="task" data-id="${t.id}"
      draggable="${!A.selection && !t.archived}">${cardSummary(t)}</button>`;
  }

  A.taskPreview = t => {
    const late = t.status !== 'done' && t.due && t.due < today();
    const passed = t.checks.filter(c => c.done).length;
    return `<div class="preview-summary">${cardSummary(t,'preview')}</div>
      <dl class="preview-meta">
        <dt>状态</dt><dd>${C.STATUS[t.status]}${t.archived ? ' · 已归档' : ''}</dd>
        <dt>负责人</dt><dd>${h(C.owner(t))}</dd>
        ${t.due ? `<dt>截止日</dt><dd class="${late ? 'danger' : ''}">${h(t.due)}${late ? ' · 已逾期' : ''}</dd>` : ''}
        ${t.blocked ? `<dt>阻塞原因</dt><dd class="danger note">${h(t.blocked)}</dd>` : ''}
      </dl>
      ${t.description ? `<p class="note">${h(t.description)}</p>` : ''}
      ${t.checks.length ? `<section><h3>验收 ${passed}/${t.checks.length}</h3>
        <ul>${t.checks.map(c => `<li><span class="muted">${c.done ? '已通过' : '待验收'}</span>${h(c.text)}</li>`).join('')}</ul></section>` : ''}
      ${t.result ? `<section><h3>交付结果</h3><p class="note">${h(t.result)}</p></section>` : ''}
      ${t.commits.length ? `<div class="mono">提交　${t.commits.map(hash => h(hash.slice(0,12))).join('　')}</div>` : ''}
      <div class="subtle">更新于 ${date(t.updated,'full')}</div>`;
  };

  function columns(rows) {
    return `<div class="kanban">
      ${statusLabels.map(([value, name]) => {
        const tasks = rows.filter(t => t.status === value);
        return `<section class="lane ${value}" data-drop="${value}" aria-label="${name}">
          <header><h2>${name}</h2>
            ${!A.selection && !A.filter.archived ? `<button class="link lane-add" data-do="add-task" data-status="${value}" aria-label="新建${name}任务">新建</button>` : ''}
          </header>
          <div class="stack">${tasks.map(t => card(t)).join('')}</div>
        </section>`;
      }).join('')}
    </div>`;
  }

  function matrix(rows) {
    const groups = [];
    for (const p of scoped()) {
      const list = rows.filter(t => t.projectId === p.id);
      if (A.filter.branch && !list.length && !A.filter.branch.startsWith(p.id + ':')) continue;
      const refs = repo(p.id)?.branches || [];
      const names = new Set([...list.flatMap(t => t.branches), ...refs.filter(b => !b.remote && (b.active || b.worktree || A.showEmptyRefs)).map(b => b.name)]);
      if (!names.size || list.some(t => !t.branches.length) || A.showEmptyRefs) names.add('');
      for (const name of names) {
        const group = list.filter(t => name ? t.branches.includes(name) : !t.branches.length);
        if (!group.length && !A.showEmptyRefs && !A.branch(p.id,name)?.active) continue;
        if (A.filter.branch && (name ? keyOf(p,name) : 'none') !== A.filter.branch) continue;
        groups.push({ p, name, group });
      }
    }
    return `<label class="check matrix-tools"><input type="checkbox" id="show-empty"${marked(A.showEmptyRefs)}>显示空分支</label>
      <div class="scroll"><table class="matrix"><thead><tr><th>项目 / 分支</th>
      ${statusLabels.map(([,text]) => `<th>${text}</th>`).join('')}</tr></thead><tbody>
      ${groups.map(({p,name,group}) => `<tr><th scope="row"><span class="muted">${h(p.name)}</span>
        ${name && A.branch(p.id,name)?.hash ?
          `<button class="link mono split" data-do="compare" data-p="${p.id}" data-branch="${h(name)}">${h(name)}</button>` :
          `<span class="mono split">${h(name || '未关联分支')}</span>`}
        ${A.selection ? '' : `<button class="link small" data-do="add-task" data-p="${p.id}" data-branch="${h(name)}">新建任务</button>`}</th>
        ${statusLabels.map(([status]) => `<td data-drop="${status}" data-p="${p.id}" data-branch="${h(name)}">${group.filter(t => t.status === status).map(t => card(t,true)).join('')}</td>`).join('')}
      </tr>`).join('')}</tbody></table></div>`;
  }
  function table(rows) {
    return `<div class="scroll"><table class="task-table"><thead><tr>
      <th><button data-do="sort" data-by="id" class="link">编号${A.sort === 'id' ? ' ↓' : ''}</button></th>
      <th>项目</th><th>任务</th><th>分支</th>
      <th><button data-do="sort" data-by="priority" class="link">优先级${A.sort === 'priority' ? ' ↑' : ''}</button></th>
      <th>负责人</th><th>状态</th>
      <th><button data-do="sort" data-by="due" class="link">截止${A.sort === 'due' ? ' ↑' : ''}</button></th>
      <th><button data-do="sort" data-by="updated" class="link">更新${A.sort === 'updated' ? ' ↓' : ''}</button></th></tr></thead>
      <tbody>${rows.map(t => `<tr${A.selection ? ` data-do="task" data-id="${t.id}"` : ''}>
      <td><button class="link mono" data-do="task" data-id="${t.id}">${C.code(t.id)}</button></td>
      <td>${h(project(t.projectId).name)}</td>
      <td class="task-name">${A.selection ? `<strong>${h(t.title)}</strong>` : `<button class="link plain" data-do="task" data-id="${t.id}">${h(t.title)}</button>`}
      ${t.blocked ? `<span class="card-blocked">阻塞 · ${h(t.blocked)}</span>` : ''}</td>
      <td>${branchLabel(t,'list')}</td><td>${priority(t)}</td><td>${h(C.owner(t))}</td>
      <td>${t.archived || A.selection ? C.STATUS[t.status] : `<select class="table-status" aria-label="${C.code(t.id)} 状态" data-change-status="${t.id}">${options(C.STATUS,t.status)}</select>`}</td>
      <td>${due(t) || '—'}</td><td class="nowrap subtle" title="${date(t.updated,'full')}">${date(t.updated)}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }
  function boardBody(rows) {
    if (!A.activeProjects().length) return `<div class="empty"><p>${A.state.projects.length ? '项目已全部归档' : '尚未添加项目'}</p><button class="primary" data-do="new-project">添加项目</button>
      <button data-do="backup">导入备份</button></div>`;
    if (!rows.length && !(A.mode === 'branches' && !A.filter.archived)) {
      if (Object.values(A.filter).some(Boolean)) return `<div class="empty">${A.filter.archived ? '暂无归档任务' : '没有符合条件的任务'}　<button class="link" data-do="clear">清除筛选</button></div>`;
    }
    return A.mode === 'list' ? table(rows) : A.mode === 'branches' ? matrix(rows) : columns(rows);
  }

  function gitPage() {
    return `${heading(`<button data-do="navigate" data-view="projects">管理项目</button>
      <button class="primary" data-do="add-task"${A.activeProjects().length ? '' : ' disabled'}>新建任务</button>`)}
      <div class="filters"><input id="git-q" type="search" class="search" aria-label="搜索分支" placeholder="搜索分支、提交或工作树" value="${h(A.gitQuery)}">
      <label class="check"><input type="checkbox" id="remote-refs"${marked(A.remoteRefs)}>显示全部远端跟踪分支</label>
      </div>
      <div id="results">${gitBody()}</div>`;
  }
  function repoStatus(r) {
    if (A.offline) return '离线副本';
    if (!r) return A.syncing ? '读取中…' : '尚未同步';
    if (r.kind !== 'repo') return h(r.message);
    const count = r.worktrees.reduce((sum,w) => sum + (w.dirty || 0), 0);
    return `${r.stale ? `<span class="danger">缓存 ${date(r.synced,'full')}</span>　` : ''}${r.branches.length} 个分支　${r.worktrees.length} 个工作树　${count ? `<span class="dirty">${count} 项变更</span>` : '干净'}`;
  }
  function gitBody() {
    const sections = [];
    for (const p of scoped()) {
      const r = repo(p.id);
      const isRepo = r?.kind === 'repo';
      const rows = r?.branches?.filter(b => (A.remoteRefs || A.gitQuery || !b.remote ||
        b.name === r.base || inBranch(p,b.name).length) && includes([p.name,b.name,b.hash,b.subject,b.worktree,b.tracking],A.gitQuery)) || [];
      if (A.gitQuery && !rows.length) continue;
      const title = `<header class="section-head"><h2>${h(p.name)}</h2>
        <span class="muted small">${h(p.host ? p.host + ' · 代码只读' : '本机')}</span>
        <span class="muted small">${repoStatus(r)}</span>
        <div class="section-actions">
          ${isRepo ? `<button class="link" data-do="history" data-p="${p.id}"${r.stale ? ' disabled title="恢复连接后可查看提交历史"' : ''}>提交历史</button>
            <button class="link" data-do="trees" data-p="${p.id}">工作树</button>
            <button class="link" data-do="new-branch" data-p="${p.id}">${p.host ? '分支命令' : '新建分支'}</button>` : ''}
          <button class="link" data-do="edit-project" data-p="${p.id}">设置</button>
        </div></header>`;
      if (!isRepo) {
        sections.push(`<section class="group">${title}<div class="pathline mono">${h(p.path || '未绑定目录')}</div></section>`);
        continue;
      }
      sections.push(`<section class="group">${title}
        ${r.error ? `<p class="notice">${h(r.error)}</p>` : ''}
        ${r.missingBase ? `<p class="notice">基线 ${h(p.base)} 不存在，暂用 ${h(r.base)}。</p>` : ''}
        ${!r.head && r.oid ? `<p class="notice">主工作树 HEAD 已分离　${h(r.oid.slice(0,8))}</p>` : ''}
        <div class="scroll git-scroll"><table class="git-table"><thead><tr>
        <th>分支</th><th>工作区</th><th>最新提交</th><th>提交日期</th><th>任务</th><th>操作</th>
        </tr></thead><tbody>
        ${rows.map(b => {
          const tasks = inBranch(p,b.name);
          const tree = r.worktrees.find(t => !b.remote && t.branch === b.name);
          const attrs = `data-p="${p.id}" data-branch="${h(b.name)}"${!b.hash || r.stale ? ' disabled' : ''}`;
          return `<tr><td class="ref-cell">
            <button type="button" class="link mono split" data-do="branch-tasks" data-p="${p.id}" data-branch="${h(b.name)}"><bdi>${h(b.name).replaceAll('/','/<wbr>')}</bdi></button>
            <div class="ref-info">${[b.active ? '当前' : '', b.name === r.base ? '基线' : '', b.remote ? '远端跟踪' : '',
              b.tracking ? h(b.tracking) : '', b.active && (r.ahead || r.behind) ? '领先 ' + r.ahead + ' / 落后 ' + r.behind : ''].filter(Boolean).join(' · ')}</div></td>
            <td>${tree ? `<button class="link nowrap${tree.dirty ? ' dirty' : ''}" data-do="trees" data-p="${p.id}" data-branch="${h(b.name)}">${tree.warning || tree.prunable ? '不可用' : tree.dirty ? tree.dirty + ' 项变更' : '干净'}</button>` : '—'}</td>
            <td class="commit-cell" title="${h(b.subject)}"><span class="mono">${h(b.hash.slice(0,8))}</span> ${h(b.subject || '尚无提交')}</td>
            <td class="nowrap subtle">${date(b.date,'day')}</td>
            <td><button class="link branch-count" data-do="branch-tasks" data-p="${p.id}" data-branch="${h(b.name)}"
              aria-label="查看 ${h(p.name)} 的 ${h(b.name)} 分支任务，共 ${tasks.length} 项">${tasks.length}</button></td>
            <td class="nowrap"><button class="link" data-do="history" ${attrs}>历史</button>
              <button class="link" data-do="compare" ${attrs}>比较</button>
              <button class="link" data-do="add-task" data-p="${p.id}" data-branch="${h(b.name)}">建任务</button></td></tr>`;
        }).join('')}
        </tbody></table></div></section>`);
    }
    return sections.join('') || '<div class="empty">没有匹配的分支</div>';
  }

  A.events = (events, detail = false) => events.map(e => `<div class="event">
    <time datetime="${h(e.time)}">${date(e.time, 'full')}</time>
    <div><div class="event-meta"><strong>${h(e.actor)}</strong> ${!detail && e.taskId ?
      `<button class="link" data-do="task" data-id="${e.taskId}">${C.code(e.taskId)}　${h(e.title)}</button>` : ''}
      ${!detail && e.projectId ? `<span class="subtle">${h(project(e.projectId)?.name)}</span>` : ''}</div>
      <div class="event-text">${h(e.summary)}</div>${e.note ? `<div class="note">${h(e.note)}</div>` : ''}</div>
  </div>`).join('');
  function logPage() {
    return `${heading(`<button data-do="report">导出任务报告</button>`)}
      <div class="filters"><input type="search" id="log-q" class="search" placeholder="搜索任务、操作者或内容" aria-label="搜索记录" value="${h(A.logQuery)}">
      <select id="log-kind" aria-label="记录类型">${options({ '': '全部记录', review: '交接与验收', note: '留言', task: '任务变更', project: '项目与分支' }, A.logKind)}</select>
      </div><div id="results">${logBody()}</div>`;
  }
  function logBody() {
    const events = A.state.events.filter(e => (!A.pid || e.projectId === A.pid) &&
      (!A.logKind || (A.logKind === 'review' && ['task.claim','task.submit','task.return','task.approve'].includes(e.kind))
      || (A.logKind === 'project' && !e.taskId) || (A.logKind === 'note' && e.kind === 'task.note')
      || (A.logKind === 'task' && e.taskId && e.kind !== 'task.note')) &&
      includes([e.actor,e.summary,e.note,e.title,project(e.projectId)?.name,C.code(e.taskId)], A.logQuery)).reverse();
    const limit = A.logLimit || 60;
    if (!events.length) return '<div class="empty">暂无匹配记录</div>';
    return `<div class="log-list">${A.events(events.slice(0,limit))}${events.length > limit ? '<button data-do="more-log">查看更多</button>' : ''}</div>`;
  }

  function projectPage() {
    const archived = A.state.projects.filter(p => p.archived);
    if (A.showArchivedProjects && !archived.length) {
      A.showArchivedProjects = false;
      A.selection = null;
    }
    const inArchive = A.showArchivedProjects;
    const rows = inArchive ? archived : A.activeProjects();
    if (!rows.length) A.selection = null;
    const header = `<div class="pagehead"><h2 class="title">${inArchive ? '已归档项目' : '项目管理'}</h2>
        <div class="actions">
          ${!A.selection && rows.length ? '<button class="link" data-do="batch-start">批量管理</button>' : ''}
          ${archived.length ? `<button class="link" data-do="project-archive-filter">${inArchive ? '返回项目列表' : '已归档项目'}</button>` : ''}
          ${inArchive || A.selection ? '' : '<button class="primary" data-do="new-project">添加项目</button>'}
        </div></div>${batchBar(inArchive)}`;
    const table = rows.length ? `<div class="scroll"><table class="project-table"><thead><tr>
        <th>项目</th><th>位置</th><th>比较基线</th>${inArchive ? '' : '<th>Git 状态</th>'}<th>未完成 / 全部</th>${A.selection ? '' : '<th>操作</th>'}</tr></thead><tbody>
        ${rows.map(p => {
          const tasks = active(p);
          const r = inArchive ? null : repo(p.id);
          const name = A.selection ? `<label class="project-choice"><input type="checkbox" data-select-project="${p.id}">${h(p.name)}</label>`
            : p.archived ? h(p.name) : `<button class="link plain" data-do="goto-project" data-p="${p.id}">${h(p.name)}</button>`;
          return `<tr${A.selection ? ' data-project-row' : ''}><td>${name}</td>
          <td class="repo-path"><div>${h(p.host || '本机')} · ${p.taskHead ?
            `<span class="mono" title="${h(p.taskHead)}">board/tasks · ${h(p.taskHead.slice(0,8))}</span>` : '桌面任务'}</div>
            <span class="muted mono">${h(p.path || '—')}</span>
            ${!inArchive && p.taskHead && A.sources[p.id]?.error ? `<div class="danger small">任务缓存 · ${h(A.sources[p.id].error)}</div>` : ''}</td>
          <td class="mono split">${h(p.base || r?.base || '自动')}</td>
          ${inArchive ? '' : `<td>${repoStatus(r)}${r?.error ? `<div class="danger small">${h(r.error)}</div>` : ''}</td>`}
          <td>${tasks.filter(t => t.status !== 'done').length} / ${tasks.length}</td>
          ${A.selection ? '' : `<td class="nowrap"><button class="link" data-do="edit-project" data-p="${p.id}">设置</button>
          ${p.path && !A.offline && !p.archived && (!p.taskHead || A.sources[p.id]?.error) ?
            `<button class="link" data-do="link-project" data-p="${p.id}">${p.taskHead ? '重新接入' : '接入任务'}</button>` : ''}
          <button class="link" data-do="archive-project" data-p="${p.id}">${p.archived ? '恢复' : '归档'}</button>
          ${A.offline && p.taskHead ? '' : `<button class="link danger" data-do="delete-project" data-p="${p.id}">删除</button>`}</td>`}</tr>`;
        }).join('')}</tbody></table></div>` :
      `<div class="empty">${archived.length ? '项目已全部归档' : '尚未添加项目'}</div>`;
    if (inArchive || A.selection) return header + table;
    const conns = A.profiles;
    return header + table + (A.offline ? '<div class="notice">运行“启动看板.cmd”可读取服务器和本机的 Git 信息。</div>' :
          `<section class="group connections"><header class="section-head"><h2>SSH 连接</h2><span class="spacer"></span>
          <button class="link" data-do="connection">添加连接</button></header>
          ${conns.length ? `<div class="scroll"><table><thead><tr><th>名称</th><th>SSH 目标</th><th>备用目标</th><th>服务器</th><th>操作</th></tr></thead>
          <tbody>${conns.map(c => `<tr><td>${h(c.name)}</td><td class="mono">${h(c.target)}</td><td class="mono">${h(c.fallback || '—')}</td><td>${h(c.machine)}</td>
            <td><button class="link" data-do="connection" data-host="${h(c.name)}">设置</button>
            <button class="link" data-do="new-project" data-host="${h(c.name)}">添加项目</button></td></tr>`).join('')}</tbody></table></div>` : ''}</section>`);
  }

  A.syncLabel = () => {
    const el = $('#sync');
    const remote = A.activeProjects().filter(p => p.host);
    const stale = remote.filter(p => repo(p.id)?.stale || repo(p.id)?.kind === 'error');
    const errors = A.activeProjects().filter(p => p.taskHead && A.sources[p.id]?.error);
    const first = repo(stale[0]?.id);
    const warning = !A.online || (stale.length || errors.length) && !A.syncing || A.gitError;
    el.className = warning ? 'danger' : 'subtle';
    el.textContent = A.offline ? '离线副本' : !A.online ? '服务未连接' :
      A.syncing ? '同步中…' : errors.length ? errors.length + ' 个项目使用任务缓存' : stale.length || A.gitError ?
        (first?.synced ? '缓存 ' + date(first.synced) : '同步失败') : '';
    el.hidden = !el.textContent;
    el.title = A.offline ? '数据仅保存在当前浏览器' : A.gitError || errors.map(p => p.name + ' · ' + A.sources[p.id].error).join('\n')
      || stale.map(p => p.name + ' · ' + (repo(p.id).error || repo(p.id).message)).join('\n')
      || (A.connected ? 'Git 同步于 ' + date(A.connected,'full') : '');
    const refresh = $('#refresh');
    refresh.title = el.title;
    refresh.disabled = A.syncing;
  };
  A.results = () => {
    const area = $('#results');
    if (!area) return;
    A.hideTaskPreview();
    if (A.view === 'board') {
      const rows = A.filtered();
      area.innerHTML = boardBody(rows);
      A.syncSelection();
      $('#clear').hidden = !Object.values(A.filter).some(Boolean);
    } else if (A.view === 'git') area.innerHTML = gitBody();
    else if (A.view === 'log') area.innerHTML = logBody();
  };
  A.render = () => {
    A.hideTaskPreview();
    if (A.pid && !A.activeProjects().some(p => p.id === A.pid)) A.pid = 0;
    for (const el of $$('nav [data-view]')) {
      if (el.dataset.view === A.view) el.setAttribute('aria-current','page');
      else el.removeAttribute('aria-current');
    }
    document.title = (A.view === 'projects' ? '' : (project(A.pid)?.name || '全部项目') + ' · ') + PAGES[A.view];
    $('#main').innerHTML = ({ board, git: gitPage, log: logPage, projects: projectPage })[A.view]();
    A.syncSelection();
    A.syncLabel();
  };
  A.refreshView = () => {
    if (A.drag) return;
    const active = document.activeElement;
    if (!$('#main').contains(active)) { A.render(); return; }
    const position = active.selectionStart;
    const id = active.id;
    if (active.tagName === 'SELECT' && active.matches(':focus')) {
      A.results();
      return;
    }
    A.render();
    if (id) {
      const el = document.getElementById(id);
      el?.focus({ preventScroll: true });
      if (el && position != null) el.setSelectionRange(position,position);
    }
  };
})(window.Board);
