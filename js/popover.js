/* 浮层：数据弹层 / 常驻菜单（列显示）/ 列筛选面板。 */

(function (JT) {
  'use strict';

  const { esc, isObj, uniqueValues, columnLabel, resolvePath, cellText } = JT.core;
  const state = JT.store.state;
  const { effectiveRows, filteredRowIdxs, activeColFilters, activeSubFilters, subFilterStore, resetFilters,
               subItemsWrapped, matchingSubIndexes, subFilterBaseItems } = JT.store;
  const { $, toast } = JT.ui;
  const { refresh, updateFooters, renderCellSub, subFunnelHTML, virtualColumns, TW_MIN,
          twRegister, twActivate, twDeactivate, twRefresh, twSchedule } = JT.table;

  /* 浮层栈：每个浮层一条记录，后打开的排在后面（嵌套时叠在上一层之上）。
     el          浮层根元素
     root        它所展示的数据
     anchor      触发它的元素
     keep        常驻菜单：重绘表格时保持打开，再点一次自己的按钮关闭
     filterKey   筛选面板对应的路径与列
     rebuildBody 数据变了之后重建内容（保持打开、不丢焦点） */
  const popovers = [];

  /* ── 按列筛选（Excel 风格：文本包含 + 值勾选；主表列与子表列通用） ── */
  const FILTER_MAX_ITEMS = 500;

  function ensureFilter(store, key) {
    if (!store[key]) store[key] = { contains: '', off: new Set() };
    return store[key];
  }

  function cleanFilter(store, key) {
    const f = store[key];
    if (f && !f.contains && !f.off.size) delete store[key];
  }

  /* 子表筛选变化后的刷新：分组展开模式的子表在主表 DOM 内 → 整表重渲染（筛选面板保持打开）；
     平铺 / 紧凑模式的子表在数据弹层内 → 只重建弹层主体（保持打开、不丢焦点），不碰主表 */
  function refreshAfterSubFilter() {
    if (state.mode === 'layered') { refresh(); return; }
    updateFooters();
    for (const p of popovers) if (p.rebuildBody) p.rebuildBody();
  }

  function openFilterPopover(anchor, col, subPath) {
    const store = subPath ? subFilterStore(subPath) : state.colFilters;
    const key = col;
    const filterKey = JSON.stringify([subPath, col]);
    const inPopover = !!anchor.closest('.popover');
    const same = popovers.find(p => p.keep && p.filterKey === filterKey);
    if (same) { closePopover(same); return; }
    if (!inPopover) closeAllPopovers(false);   // 从表格打开：关旧开新；从数据弹层内打开：嵌套叠加
    if (!state.hasData || state.rows.length === 0) { toast('暂无数据，先在左侧粘贴 JSON'); return; }
    // 值列表基于其余已生效条件（搜索+其他列筛选+上级子表条件）收窄后的数据，排除本列自身条件
    const items = subPath
      ? subFilterBaseItems(subPath, col)
      : filteredRowIdxs(col).map(i => effectiveRows()[i]);
    const uniques = uniqueValues(items, col);
    const applyChange = () => subPath ? refreshAfterSubFilter() : refresh();
    const pathLabel = subPath?.map(part => part ?? '[]').join('.');
    const rec = openPopover(anchor, subPath ? `${pathLabel} · ${columnLabel(col)}` : col, null, body => {
      body.innerHTML =
        `<div class="filter-box">` +
          `<input type="text" class="filter-contains" placeholder="文本包含…">` +
          `<input type="text" class="filter-q" placeholder="在值列表中搜索…">` +
          `<div class="filter-list"></div>` +
        `</div>` +
        `<div class="menu-actions"><button data-act="all">全选</button><button data-act="none">取消全选</button><button data-act="clear">清除筛选</button><span class="filter-count"></span></div>` +
        `<div class="filter-tip">只列出在其他条件筛选后仍可见的值；本列自己的条件不影响这份列表</div>`;
      const containsEl = body.querySelector('.filter-contains');
      const qEl = body.querySelector('.filter-q');
      const listEl = body.querySelector('.filter-list');
      const countEl = body.querySelector('.filter-count');
      let matched = [], shown = [];   // 完整搜索结果，以及实际渲染的复选框

      const renderList = () => {
        const f = store[key];
        const q = qEl.value.trim().toLowerCase();
        matched = q ? uniques.filter(u => u.label.toLowerCase().includes(q)) : uniques;
        shown = matched.slice(0, FILTER_MAX_ITEMS);
        // data-vi 只传索引，原始筛选 key 保留在内存中。
        const hint = !uniques.length
          ? `<div class="menu-item missing">其余筛选条件下暂无匹配值</div>`
          : (matched.length > shown.length
            ? `<div class="menu-item missing">值过多，仅显示前 ${FILTER_MAX_ITEMS} 项，可用上方搜索缩小范围</div>` : '');
        listEl.innerHTML = shown.map((u, i) =>
          `<label class="menu-item"><input type="checkbox" data-vi="${i}"${(!f || !f.off.has(u.key)) ? ' checked' : ''}><span class="mono">${esc(u.label)}</span><span class="vcount">${u.count}</span></label>`
        ).join('') + hint;
        countEl.textContent = `${uniques.length} 个值`;
      };

      containsEl.value = (store[key] || {}).contains || '';
      renderList();

      containsEl.addEventListener('input', () => {
        const v = containsEl.value.trim();
        if (v) ensureFilter(store, key).contains = v;
        else if (store[key]) store[key].contains = '';
        cleanFilter(store, key);
        applyChange();
      });
      qEl.addEventListener('input', renderList);

      listEl.addEventListener('change', e => {
        const cb = e.target.closest('input[data-vi]');
        if (!cb) return;
        const f = ensureFilter(store, key);
        if (cb.checked) f.off.delete(shown[+cb.dataset.vi].key); else f.off.add(shown[+cb.dataset.vi].key);
        cleanFilter(store, key);
        applyChange();
      });

      body.addEventListener('click', e => {
        const btn = e.target.closest('button[data-act]');
        if (!btn) return;
        if (btn.dataset.act === 'all') {
          if (store[key]) store[key].off.clear();
        } else if (btn.dataset.act === 'none') {
          // 包含被显示上限截掉的结果，保留搜索范围外的勾选状态。
          const f = ensureFilter(store, key);
          matched.forEach(u => f.off.add(u.key));
        } else {
          delete store[key];
          containsEl.value = '';
        }
        cleanFilter(store, key);
        renderList();
        applyChange();
      });
    }, true);
    rec.filterKey = filterKey;
  }

  /* ── 浮层的开与关 ── */
  function openPopover(anchor, title, root, buildBody, keep) {
    const depth = popovers.length;
    const el = document.createElement('div');
    el.className = 'popover';
    el.innerHTML = `<div class="popover-head"><span class="ptitle"></span><button class="pclose" title="关闭" aria-label="关闭">✕</button></div><div class="popover-body"></div>`;
    el.querySelector('.ptitle').textContent = title;
    const rec = { el, root, anchor, keep: !!keep };
    const body = el.querySelector('.popover-body');
    buildBody(body, root);
    document.body.appendChild(el);
    twActivate(body, body);

    const r = anchor.getBoundingClientRect();
    const pw = el.offsetWidth, ph = el.offsetHeight;
    const offset = depth * 16;
    let x = r.left + offset, y = r.bottom + 6 + offset;
    if (x + pw > window.innerWidth - 8) x = Math.max(8, window.innerWidth - pw - 8);
    if (y + ph > window.innerHeight - 8) y = Math.max(8, r.top - ph - 6);
    el.style.left = x + 'px';
    el.style.top = y + 'px';

    // 阻止冒泡到 document：否则"点击浮层外部关闭"的监听会把刚点中的浮层关掉。
    // 框选的监听同样挂在 document 上，所以要在这里单独再挂一次
    el.addEventListener('mousedown', e => e.stopPropagation());
    el.addEventListener('mousedown', JT.selection.selDown);
    el.querySelector('.pclose').addEventListener('click', () => closePopover(rec));
    el.addEventListener('click', e => {
      // 弹层内子表的漏斗：嵌套打开筛选面板，不影响父弹层
      const fbtn = e.target.closest('.th-filter[data-filter-col]');
      if (fbtn) {
        openFilterPopover(fbtn, fbtn.dataset.filterCol, JSON.parse(fbtn.dataset.subPath));
        return;
      }
      const badge = e.target.closest('.badge[data-path]') || (e.target.querySelector && e.target.querySelector('.badge[data-path]'));
      if (badge) {
        const last = path => path[path.length - 1];
        openBadge(badge, path => resolvePath(rec.root, path),
          path => typeof last(path) === 'number' ? `${title} · 第 ${last(path) + 1} 项` : String(last(path)));
      }
    });
    popovers.push(rec);
    return rec;
  }

  /* 徽标 → 数据弹层。主表与弹层内的徽标共用：resolve(path) 取徽标对应的值，labelOf(path) 生成标题。
     徽标的 data-sub 是该值所在数组的字段路径（点号字符串），作为其内嵌子表的筛选作用域 */
  function openBadge(badge, resolve, labelOf) {
    const path = JSON.parse(badge.dataset.path);
    const v = resolve(path);
    const arrPath = JSON.parse(badge.dataset.sub);
    const rec = openPopover(badge, labelOf(path), v, (body, val) => { body.innerHTML = valueTableHTML(val, arrPath); });
    const body = rec.el.querySelector('.popover-body');
    body.addEventListener('scroll', twSchedule);
    rec.rebuildBody = () => {
      const top = body.scrollTop, left = body.scrollLeft;
      releaseTables(body);
      body.innerHTML = valueTableHTML(v, arrPath);
      twActivate(body, body);
      body.scrollTop = top;
      body.scrollLeft = left;
      if (body.scrollTop > 0) twRefresh(body);
    };
  }

  /* 常驻菜单（列显示、导出）：再点一次自己的按钮 = 关闭 */
  function toggleMenu(anchor, title, build) {
    if (popovers.some(p => p.keep && p.anchor === anchor)) { closeAllPopovers(false); return; }
    closeAllPopovers(false);
    openPopover(anchor, title, null, build, true);
  }

  /* 关闭一个浮层；它上面叠着的浮层一并关掉 */
  function releaseTables(root) {
    if (root.contains(JT.selection.selState.table)) JT.selection.clearSelection();
    twDeactivate(root);
  }

  function removePopover(rec) {
    releaseTables(rec.el);
    rec.el.remove();
  }

  function closePopover(rec) {
    const i = popovers.indexOf(rec);
    if (i === -1) { removePopover(rec); return; }
    for (let j = i; j < popovers.length; j++) removePopover(popovers[j]);
    popovers.length = i;
  }

  function closeAllPopovers(keepMenu) {
    for (let j = popovers.length - 1; j >= 0; j--) {
      if (keepMenu && popovers[j].keep) continue;
      removePopover(popovers[j]);
      popovers.splice(j, 1);
    }
  }

  function closeTopPopover() {
    if (popovers.length) closePopover(popovers[popovers.length - 1]);
  }

  /* 把一个对象 / 数组渲染为子表格 HTML。path 为该值相对行根的点号路径，作为列筛选作用域；
     对象键值表不参与筛选；数组表过滤后 # 序号重排，但徽标路径保留原始下标（取值不错位） */
  function valueTableHTML(v, path) {
    if (isObj(v)) {
      const entries = Object.entries(v);
      if (entries.length === 0) return '<div class="menu-item missing">空对象</div>';
      let html = '<table class="grid"><thead><tr><th>字段</th><th>值</th></tr></thead><tbody>';
      for (const [k, val] of entries) {
        html += `<tr><td class="mono kv-key">${esc(k)}</td>${renderCellSub(val, [k], path.concat(k))}</tr>`;
      }
      return html + '</tbody></table>';
    }
    if (Array.isArray(v)) {
      if (v.length === 0) return '<div class="menu-item missing">空数组</div>';
      const hasObj = v.some(isObj);
      const items = subItemsWrapped(v);
      const indexes = matchingSubIndexes(items, path);
      const cols = new Set();
      if (hasObj) {
        // 混合数组的非对象项有单独一列，null 与实际字段名区分。
        if (v.some(item => !isObj(item))) cols.add(null);
        for (const item of v) if (isObj(item)) for (const c of Object.keys(item)) cols.add(c);
      } else {
        cols.add('值');
      }
      const fields = [...cols];
      const colSpan = fields.length + 1;
      let head = '<thead><tr><th class="idx">#</th>';
      for (const c of fields) head += c === null ? '<th>(值)</th>' : `<th>${esc(c)}${subFunnelHTML(path, c)}</th>`;
      head += '</tr></thead>';
      const value = (item, c) => {
        if (!hasObj) return v[item];
        if (c === null) return isObj(v[item]) ? undefined : v[item];
        return Object.hasOwn(items[item], c) ? items[item][c] : undefined;
      };
      const rowsHTML = (from, to) => {
        let html = '';
        for (let row = from; row < to; row++) {
          const i = indexes[row];
          html += `<tr data-row="${row}"><td class="idx">${row + 1}</td>`;
          for (const c of fields) {
            const wholeItem = !hasObj || c === null;
            html += renderCellSub(value(i, c), wholeItem ? [i] : [i, c], path.concat(wholeItem ? null : c));
          }
          html += '</tr>';
        }
        return html;
      };
      if (indexes.length > TW_MIN) {
        const valueAt = (row, col) => value(indexes[row], fields[col]);
        const columns = virtualColumns(fields.map(c => c ?? '(值)'), indexes.length, valueAt);
        const id = twRegister({ count: indexes.length, colSpan, rowsHTML, copyCell: (row, col) => cellText(valueAt(row, col - 1)) });
        return `<table class="grid" data-tw="${id}">${columns}${head}<tbody></tbody></table>`;
      }
      const body = indexes.length ? rowsHTML(0, indexes.length)
        : `<tr><td colspan="${colSpan}" class="sub-empty">已按筛选条件排除全部 ${v.length} 项</td></tr>`;
      return `<table class="grid">${head}<tbody>${body}</tbody></table>`;
    }
    return `<div class="menu-item mono">${esc(String(v))}</div>`;
  }

  function init() {
    // 点击浮层外部：关闭浮层（浮层自身的 mousedown 已 stopPropagation，能到这里说明点在外面）
    document.addEventListener('mousedown', e => {
      for (let j = popovers.length - 1; j >= 0; j--) {
        const p = popovers[j];
        // 按在常驻菜单自己的按钮上：不在这里关，留给按钮的 click 做"再点一次 = 关闭"
        if (p.keep && p.anchor && p.anchor.contains(e.target)) continue;
        closePopover(p);
      }
    });

    // 列显示：隐藏 / 显示指定列。常驻菜单，可以连续勾选
    $('btnCols').addEventListener('click', e => {
      if (!state.hasData || state.columns.length === 0) {
        closeAllPopovers(false);
        toast('暂无数据，先在左侧粘贴 JSON');
        return;
      }
      toggleMenu(e.currentTarget, `列显示（${state.columns.length}）`, body => {
        body.innerHTML =
          `<div class="menu-actions"><button data-act="all">全选</button><button data-act="none">全不选</button></div>` +
          state.columns.map((c, i) =>
            `<label class="menu-item"><input type="checkbox" data-ci="${i}" ${state.hiddenCols.has(c) ? '' : 'checked'}><span class="mono">${esc(c)}</span></label>`
          ).join('');
        body.addEventListener('change', ev => {
          const cb = ev.target.closest('input[data-ci]');
          if (!cb) return;
          const col = state.columns[+cb.dataset.ci];
          if (cb.checked) state.hiddenCols.delete(col); else state.hiddenCols.add(col);
          refresh();
        });
        body.addEventListener('click', ev => {
          const btn = ev.target.closest('button[data-act]');
          if (!btn) return;
          if (btn.dataset.act === 'all') state.hiddenCols.clear();
          else state.columns.forEach(c => state.hiddenCols.add(c));
          body.querySelectorAll('input[data-ci]').forEach(cb => {
            cb.checked = btn.dataset.act === 'all';
          });
          refresh();
        });
      });
    });

    // 清除全部列的筛选（含子表）
    $('btnClearFilter').addEventListener('click', () => {
      if (!activeColFilters().length && !activeSubFilters().length) return;
      resetFilters();
      closeAllPopovers(false);
      refresh();
    });
  }

  JT.popover = {
    init, popovers, openBadge, toggleMenu, closeAllPopovers, closeTopPopover, openFilterPopover,
  };

})(window.JT = window.JT || {});
