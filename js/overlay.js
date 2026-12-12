/* 浮层：级联列筛选面板、列显示菜单与导出菜单。 */
(function (JT) {
  'use strict';

  const FILTER_MAX = 500, popovers = [];
  const EXPORTS = [['xlsx', '导出 Excel', '工作簿 · .xlsx'], ['settings', 'Excel 设置', '范围、格式和工作表'], ['tsv', '复制 TSV', '粘贴进 Excel / 飞书表格'], ['md', '复制 Markdown', '用于文档'], ['csv', '导出 CSV', 'UTF-8 · .csv'], ['json', '复制 JSON', '当前视图']];
  const E = () => JT.engine, T = () => JT.table;
  const ensureFilter = (s, k) => (s[k] || (s[k] = { contains: '', off: new Set() }));
  const cleanFilter = (s, k) => { if (s[k] && !s[k].contains && !s[k].off.size) delete s[k]; };
  const release = root => { if (JT.selection?.selState?.table && root.contains(JT.selection.selState.table)) JT.selection.clearSelection(); T().twDeactivate(root); };
  const drop = rec => { release(rec.el); rec.el.remove(); };

  function closePopover(rec, restore) {
    const i = popovers.indexOf(rec);
    if (i === -1) return drop(rec);
    for (let j = i; j < popovers.length; j++) drop(popovers[j]);
    popovers.length = i;
    if (restore && rec.prevFocus?.isConnected) rec.prevFocus.focus({ preventScroll: true });
  }
  const closeAllPopovers = keepMenu => { for (let j = popovers.length - 1; j >= 0; j--) if (!keepMenu || !popovers[j].keep) { drop(popovers[j]); popovers.splice(j, 1); } };
  const closeTopPopover = () => popovers.length && closePopover(popovers[popovers.length - 1], true);

  function openPopover(anchor, title, root, buildBody, keep) {
    const depth = popovers.length, esc = E().esc, parts = String(title).split(' · ');
    const head = parts.length > 1 ? `<span class="pcrumb">${esc(parts.slice(0, -1).join(' · '))} · </span>${esc(parts.at(-1))}` : esc(title);
    const el = Object.assign(document.createElement('div'), { className: 'popover', innerHTML: `<div class="popover-head phead"><span class="ptitle">${head}</span><button class="pclose" type="button" title="关闭" aria-label="关闭">✕</button></div><div class="popover-body"></div>` });
    const rec = { el, root, anchor, keep: !!keep, prevFocus: document.activeElement }, body = el.querySelector('.popover-body');
    buildBody(body, root);
    document.body.appendChild(el);
    T().twActivate(body, body);
    const r = anchor.getBoundingClientRect(), off = depth * 16;
    el.style.left = Math.min(r.left + off, Math.max(8, innerWidth - el.offsetWidth - 8)) + 'px';
    el.style.top = (r.bottom + 6 + off + el.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - el.offsetHeight - 6) : r.bottom + 6 + off) + 'px';
    el.addEventListener('mousedown', e => { e.stopPropagation(); JT.selection.selDown(e); });
    el.querySelector('.pclose').addEventListener('click', () => closePopover(rec, true));
    popovers.push(rec); return rec;
  }

  function openFilterPopover(anchor, col, subPath) {
    const eng = E(), state = eng.state, store = subPath ? eng.subFilterStore(subPath) : state.colFilters;
    const filterKey = JSON.stringify([subPath || null, col]), same = popovers.find(p => p.keep && p.filterKey === filterKey);
    if (same) return closePopover(same);
    if (!anchor.closest('.popover')) closeAllPopovers(false);
    if (!state.hasData || !state.rows.length) return JT.ui.toast('暂无数据，先输入 JSON');
    const subUniq = subPath ? eng.uniqueValues(eng.subFilterBaseItems(subPath, col), col) : null;
    const query = q => !subUniq ? eng.columnFacets(col, { query: q, limit: FILTER_MAX }) : (() => { const m = q ? subUniq.filter(u => u.label.toLowerCase().includes(q.toLowerCase())) : subUniq; return { items: m.slice(0, FILTER_MAX), total: subUniq.length, matched: m.length, allKeys: () => m.map(u => u.key) }; })();
    const rec = openPopover(anchor, subPath ? `${subPath.map(p => p ?? '[]').join('.')} · ${eng.columnLabel(col)}` : col, null, body => {
      body.innerHTML = `<div class="filter-box"><input type="text" class="filter-contains" placeholder="文本包含…"><input type="text" class="filter-q" placeholder="在值列表中搜索…"><div class="filter-list"></div></div><div class="menu-actions"><button data-act="all">全选</button><button data-act="none">取消全选</button><button data-act="clear">清除筛选</button><span class="filter-count"></span></div><div class="filter-tip">只列出在其他条件筛选后仍可见的值；本列自己的条件不影响这份列表</div>`;
      const [containsEl, qEl, listEl, countEl] = ['.filter-contains', '.filter-q', '.filter-list', '.filter-count'].map(s => body.querySelector(s));
      let lastRes = null;
      const renderList = () => {
        const f = store[col], res = (lastRes = query(qEl.value.trim()));
        const hint = !res.total ? '<div class="menu-item missing">其余筛选条件下暂无匹配值</div>' : (res.matched > res.items.length ? `<div class="menu-item missing">值过多，仅显示前 ${FILTER_MAX} 项，可用上方搜索缩小范围</div>` : '');
        listEl.innerHTML = res.items.map((u, i) => `<label class="menu-item"><input type="checkbox" data-vi="${i}"${!f?.off.has(u.key) ? ' checked' : ''}><span class="mono">${eng.esc(u.label)}</span><span class="vcount">${u.count}</span></label>`).join('') + hint;
        countEl.textContent = `${res.total} 个值`;
      };
      const commit = rerender => { cleanFilter(store, col); if (rerender) renderList(); T().refresh(); };
      containsEl.value = store[col]?.contains || ''; renderList();
      body.addEventListener('input', e => { if (e.target === qEl) return renderList(); if (e.target !== containsEl) return; const v = containsEl.value.trim(); if (v) ensureFilter(store, col).contains = v; else if (store[col]) store[col].contains = ''; commit(false); });
      listEl.addEventListener('change', e => { const cb = e.target.closest('input[data-vi]'); if (!cb) return; ensureFilter(store, col).off[cb.checked ? 'delete' : 'add'](lastRes.items[+cb.dataset.vi].key); commit(false); });
      body.addEventListener('click', e => { const btn = e.target.closest('button[data-act]'); if (!btn) return; if (btn.dataset.act === 'all') store[col]?.off.clear(); else if (btn.dataset.act === 'none') { const f = ensureFilter(store, col); for (const k of lastRes.allKeys()) f.off.add(k); } else { delete store[col]; containsEl.value = ''; } commit(true); });
    }, true);
    rec.filterKey = filterKey;
  }

  function toggleMenu(anchor, kind, customBuild) {
    if (popovers.some(p => p.keep && p.anchor === anchor)) return closeAllPopovers(false);
    closeAllPopovers(false);
    if (typeof customBuild === 'function') return openPopover(anchor, kind, null, customBuild, true);
    const eng = E(), state = eng.state;
    if (kind === 'filters') {
      const columns = state.columns.filter(c => !state.hiddenCols.has(c));
      if (!columns.length) return JT.ui.toast('暂无可筛选的列');
      openPopover(anchor, '选择筛选列', null, body => {
        body.innerHTML = columns.map((col, i) => `<button class="menu-item" data-filter-index="${i}"><span>${eng.esc(col || '值')}</span>${eng.isActiveFilter(state.colFilters[col]) ? '<span class="menu-hint">筛选中</span>' : ''}</button>`).join('');
        body.addEventListener('click', e => {
          const button = e.target.closest('[data-filter-index]');
          if (button) openFilterPopover(anchor, columns[+button.dataset.filterIndex], null);
        });
      }, true);
    } else if (kind === 'cols') {
      if (!state.hasData || !state.columns.length) return JT.ui.toast('暂无数据，先输入 JSON');
      openPopover(anchor, `列显示（${state.columns.length}）`, null, body => {
        body.innerHTML = `<div class="menu-actions"><button data-act="all">全选</button><button data-act="none">全不选</button></div>` + state.columns.map((c, i) => `<label class="menu-item"><input type="checkbox" data-ci="${i}"${state.hiddenCols.has(c) ? '' : ' checked'}><span class="mono">${eng.esc(c)}</span></label>`).join('');
        body.addEventListener('change', e => { const cb = e.target.closest('input[data-ci]'); if (cb) { state.hiddenCols[cb.checked ? 'delete' : 'add'](state.columns[+cb.dataset.ci]); T().refresh(); } });
        body.addEventListener('click', e => { const btn = e.target.closest('button[data-act]'); if (!btn) return; const all = btn.dataset.act === 'all'; if (all) state.hiddenCols.clear(); else state.columns.forEach(c => state.hiddenCols.add(c)); body.querySelectorAll('input[data-ci]').forEach(cb => { cb.checked = all; }); T().refresh(); });
      }, true);
    } else if (kind === 'export') {
      if (!state.hasData || !state.rows.length) return JT.ui.toast('暂无数据可导出');
      openPopover(anchor, '导出当前视图', null, body => {
        body.innerHTML = EXPORTS.map(([k, name, hint]) => `<button class="menu-item" data-export="${k}"><span>${name}</span><span class="menu-hint">${hint}</span></button>`).join('');
        body.addEventListener('click', e => { const b = e.target.closest('[data-export]'); if (b) { closeAllPopovers(false); JT.exporter.run(b.dataset.export); } });
      }, true);
    }
  }

  const init = () => document.addEventListener('mousedown', e => { for (let j = popovers.length - 1; j >= 0; j--) if (!popovers[j].keep || !popovers[j].anchor?.contains(e.target)) closePopover(popovers[j]); });
  JT.popover = { init, popovers, openPopover, openFilterPopover, toggleMenu, closeAllPopovers, closeTopPopover };
})(window.JT = window.JT || {});
