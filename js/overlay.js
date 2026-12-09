/* 浮层：嵌套数据弹层、级联列筛选面板、列显示菜单与导出菜单。 */
(function (JT) {
  'use strict';

  const FILTER_MAX = 500, popovers = [];
  const EXPORTS = [['tsv', '复制 TSV', '粘贴进 Excel / 飞书表格'], ['md', '复制 Markdown', '用于文档'], ['csv', '导出 CSV', 'Excel 打开不乱码']];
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
    el.addEventListener('click', e => {
      const fbtn = e.target.closest('.th-filter[data-filter-col]');
      if (fbtn) return openFilterPopover(fbtn, fbtn.dataset.filterCol, JSON.parse(fbtn.dataset.subPath));
      const badge = e.target.closest('.badge[data-path]') || e.target.querySelector?.('.badge[data-path]');
      if (badge) openBadge(badge, p => E().resolvePath(rec.root, p), p => typeof p.at(-1) === 'number' ? `${title} · 第 ${p.at(-1) + 1} 项` : String(p.at(-1)));
    });
    popovers.push(rec); return rec;
  }

  function openBadge(badge, valOrResolve, titleOrLabel, subPath) {
    const path = badge.dataset.path ? JSON.parse(badge.dataset.path) : null;
    const v = typeof valOrResolve === 'function' ? valOrResolve(path) : valOrResolve;
    const title = typeof titleOrLabel === 'function' ? titleOrLabel(path) : (titleOrLabel || String(path?.at(-1) ?? ''));
    const arrPath = subPath || (badge.dataset.sub ? JSON.parse(badge.dataset.sub) : []);
    const rec = openPopover(badge, title, v, (body, val) => { body.innerHTML = valueTableHTML(val, arrPath); });
    const body = rec.el.querySelector('.popover-body');
    body.addEventListener('scroll', T().twSchedule);
    rec.rebuildBody = () => { const { scrollTop: top, scrollLeft: left } = body; release(body); body.innerHTML = valueTableHTML(v, arrPath); T().twActivate(body, body); body.scrollTop = top; body.scrollLeft = left; if (top > 0) T().twRefresh(body); };
  }

  function valueTableHTML(v, path) {
    const { esc, isObj, subItemsWrapped, matchingSubIndexes, cellText } = E();
    if (isObj(v)) return Object.keys(v).length ? `<table class="grid"><thead><tr><th>字段</th><th>值</th></tr></thead><tbody>${Object.entries(v).map(([k, val]) => `<tr><td class="mono kv-key">${esc(k)}</td>${T().renderCellSub(val, [k], path.concat(k))}</tr>`).join('')}</tbody></table>` : '<div class="menu-item missing">空对象</div>';
    if (!Array.isArray(v)) return `<div class="menu-item mono">${esc(String(v))}</div>`;
    if (!v.length) return '<div class="menu-item missing">空数组</div>';
    const hasObj = v.some(isObj), items = subItemsWrapped(v), indexes = matchingSubIndexes(items, path);
    const fields = hasObj ? [...(v.some(x => !isObj(x)) ? [null] : []), ...new Set(v.flatMap(x => isObj(x) ? Object.keys(x) : []))] : ['值'];
    const colSpan = fields.length + 1, head = `<thead><tr><th class="idx">#</th>${fields.map(c => c === null ? '<th>(值)</th>' : `<th>${esc(c)}${T().subFunnelHTML(path, c)}</th>`).join('')}</tr></thead>`;
    const valOf = (i, c) => !hasObj ? v[i] : c === null ? (isObj(v[i]) ? undefined : v[i]) : (Object.hasOwn(items[i], c) ? items[i][c] : undefined);
    const rowsHTML = (from, to) => indexes.slice(from, to).map((i, k) => `<tr data-row="${from + k}"><td class="idx">${from + k + 1}</td>${fields.map(c => T().renderCellSub(valOf(i, c), !hasObj || c === null ? [i] : [i, c], path.concat(!hasObj || c === null ? null : c))).join('')}</tr>`).join('');
    if (indexes.length > T().TW_MIN) {
      const valueAt = (r, c) => valOf(indexes[r], fields[c]);
      const id = T().twRegister({ count: indexes.length, colSpan, rowsHTML, copyCell: (r, c) => cellText(valueAt(r, c - 1)) });
      return `<table class="grid" data-tw="${id}">${T().virtualColumns(fields.map(c => c ?? '(值)'), indexes.length, valueAt)}${head}<tbody></tbody></table>`;
    }
    return `<table class="grid">${head}<tbody>${indexes.length ? rowsHTML(0, indexes.length) : `<tr><td colspan="${colSpan}" class="sub-empty">已按筛选条件排除全部 ${v.length} 项</td></tr>`}</tbody></table>`;
  }

  function openFilterPopover(anchor, col, subPath) {
    const eng = E(), state = eng.state, store = subPath ? eng.subFilterStore(subPath) : state.colFilters;
    const filterKey = JSON.stringify([subPath || null, col]), same = popovers.find(p => p.keep && p.filterKey === filterKey);
    if (same) return closePopover(same);
    if (!anchor.closest('.popover')) closeAllPopovers(false);
    if (!state.hasData || !state.rows.length) return JT.ui.toast('暂无数据，先在左侧粘贴 JSON');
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
      const commit = rerender => { cleanFilter(store, col); if (rerender) renderList(); if (!subPath || state.mode === 'layered') T().refresh(); else { T().updateFooters(); popovers.forEach(p => p.rebuildBody?.()); } };
      containsEl.value = store[col]?.contains || ''; renderList();
      body.addEventListener('input', e => { if (e.target === qEl) return renderList(); if (e.target !== containsEl) return; const v = containsEl.value.trim(); if (v) ensureFilter(store, col).contains = v; else if (store[col]) store[col].contains = ''; commit(false); });
      listEl.addEventListener('change', e => { const cb = e.target.closest('input[data-vi]'); if (!cb) return; ensureFilter(store, col).off[cb.checked ? 'delete' : 'add'](lastRes.items[+cb.dataset.vi].key); commit(false); });
      body.addEventListener('click', e => { const btn = e.target.closest('button[data-act]'); if (!btn) return; if (btn.dataset.act === 'all') store[col]?.off.clear(); else if (btn.dataset.act === 'none') { const f = ensureFilter(store, col); for (const k of lastRes.allKeys()) f.off.add(k); } else { delete store[col]; containsEl.value = ''; } commit(true); });
    }, true);
    rec.filterKey = filterKey;
  }

  function exportView(kind) {
    const eng = E(), view = eng.currentView(), n = view.idxs.length;
    if (kind === 'tsv') return JT.ui.copyText(eng.buildTsv(view), `已复制 TSV（${n} 行），可直接粘贴进 Excel / 飞书表格`);
    if (kind === 'md') return JT.ui.copyText(eng.buildMarkdown(view), `已复制 Markdown 表格（${n} 行）`);
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['\uFEFF' + eng.buildCsv(view)], { type: 'text/csv;charset=utf-8' })), download: `json-table-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.csv` });
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    JT.ui.toast(`已导出 CSV（${n} 行）`);
  }

  function toggleMenu(anchor, kind, customBuild) {
    if (popovers.some(p => p.keep && p.anchor === anchor)) return closeAllPopovers(false);
    closeAllPopovers(false);
    if (typeof customBuild === 'function') return openPopover(anchor, kind, null, customBuild, true);
    const eng = E(), state = eng.state;
    if (kind === 'cols') {
      if (!state.hasData || !state.columns.length) return JT.ui.toast('暂无数据，先在左侧粘贴 JSON');
      openPopover(anchor, `列显示（${state.columns.length}）`, null, body => {
        body.innerHTML = `<div class="menu-actions"><button data-act="all">全选</button><button data-act="none">全不选</button></div>` + state.columns.map((c, i) => `<label class="menu-item"><input type="checkbox" data-ci="${i}"${state.hiddenCols.has(c) ? '' : ' checked'}><span class="mono">${eng.esc(c)}</span></label>`).join('');
        body.addEventListener('change', e => { const cb = e.target.closest('input[data-ci]'); if (cb) { state.hiddenCols[cb.checked ? 'delete' : 'add'](state.columns[+cb.dataset.ci]); T().refresh(); } });
        body.addEventListener('click', e => { const btn = e.target.closest('button[data-act]'); if (!btn) return; const all = btn.dataset.act === 'all'; if (all) state.hiddenCols.clear(); else state.columns.forEach(c => state.hiddenCols.add(c)); body.querySelectorAll('input[data-ci]').forEach(cb => { cb.checked = all; }); T().refresh(); });
      }, true);
    } else if (kind === 'export') {
      if (!state.hasData || !state.rows.length) return JT.ui.toast('暂无数据可导出');
      openPopover(anchor, '导出当前视图', null, body => {
        body.innerHTML = EXPORTS.map(([k, name, hint]) => `<button class="menu-item" data-export="${k}"><span>${name}</span><span class="menu-hint">${hint}</span></button>`).join('');
        body.addEventListener('click', e => { const b = e.target.closest('[data-export]'); if (b) { closeAllPopovers(false); exportView(b.dataset.export); } });
      }, true);
    }
  }

  const init = () => document.addEventListener('mousedown', e => { for (let j = popovers.length - 1; j >= 0; j--) if (!popovers[j].keep || !popovers[j].anchor?.contains(e.target)) closePopover(popovers[j]); });
  JT.popover = { init, popovers, openPopover, openBadge, openFilterPopover, toggleMenu, closeAllPopovers, closeTopPopover };
})(window.JT = window.JT || {});
