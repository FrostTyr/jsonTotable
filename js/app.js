/* 应用入口：JT.ui 工具、控件事件绑定、主题、工作区宽度、文件导入与初始化。 */
(function (JT) {
  'use strict';

  const $ = id => document.getElementById(id);
  const on = (el, ev, fn) => el && el.addEventListener(ev, fn);
  const ls = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };
  let toastTimer = null, convertTimer = null, searchTimer = null, helpFocus = null;
  let originalJson = null, fileReadId = 0;

  function toast(msg) {
    const el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }
  function copyText(text, okMsg) {
    const fallback = () => {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      const onCopy = e => { if (e.clipboardData) { e.clipboardData.setData('text/plain', text); e.preventDefault(); } };
      document.addEventListener('copy', onCopy);
      let ok = false; try { ok = document.execCommand('copy'); } catch {}
      document.removeEventListener('copy', onCopy); ta.remove(); toast(ok ? okMsg : '复制失败，请手动复制');
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => toast(okMsg), fallback); else fallback();
  }
  JT.ui = { $, toast, copyText };

  const E = JT.engine, state = E.state, input = $('jsonInput'), search = $('searchInput'), help = $('helpModal'), status = $('status');
  const main = $('main'), pane = $('paneSource'), resultPane = $('paneResult'), divider = $('divider'), expandButton = $('btnExpandPane');
  const outerPopover = $('outerFields'), btnOuter = $('btnOuter'), outerCount = $('outerCount');
  const btnLayoutH = $('btnLayoutH'), btnLayoutV = $('btnLayoutV'), mobileTabs = $('mobileTabs');
  const cancelConvert = () => { const p = convertTimer !== null; clearTimeout(convertTimer); convertTimer = null; return p; };
  const setOriginal = text => {
    originalJson = text;
    $('btnFormat').textContent = text === null ? '格式化' : '还原原文';
  };
  const applyInput = (text, force = false, original = null) => {
    fileReadId++;
    setOriginal(original);
    input.value = text;
    if (force || state.autoConvert) E.requestConvert(input.value, !force);
    else { if (E.cancelPendingParse()) JT.table.updateStatus(); JT.table.updateEditorFooter(); }
  };
  function setEditorCollapsed(collapsed) {
    main.classList.toggle('table-expanded', collapsed);
    expandButton.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? '展开 JSON 输入区' : '收起 JSON 输入区';
    expandButton.setAttribute('aria-label', label);
    expandButton.title = label;
    $('expandIcon').setAttribute('href', collapsed ? '#i-chevron' : '#i-chevron-up');
    if (!collapsed) JT.editor.resize();
  }
  const SAMPLE = [
    { 名称: '张三', 年龄: 28, 在职: true, 部门: '仓储部', 地址: { 省份: '广东省', 城市: '深圳市', 邮编: '518000' }, 标签: ['FBA', '加急'], 备注: null },
    { 名称: '李四', 年龄: 35, 在职: false, 部门: '运输部', 地址: { 省份: '浙江省', 城市: '杭州市', 邮编: '310000' }, 标签: ['海运'], 备注: '周五前送达' },
    { 名称: '王五', 年龄: 42, 部门: '仓储部', 入职时间: '2021-03-15', 标签: ['FBA', '正常', '优先'] },
    { 名称: '赵六', 部门: '客服部', 地址: { 省份: '上海市', 城市: '上海市' }, 标签: [], 在职: true },
    { 名称: 'EXT01 分拨中心', 库存: { 可用: 1204, 在途: 88, 滞销: { 天数: 45, 数量: 17 } }, 站点: ['US', 'DE', 'JP'], 更新时间: '2026-09-01 08:30', 启用: true },
    { 名称: 'EXT02 分拨中心', 库存: { 可用: 376, 在途: 12 }, 站点: ['UK'], 更新时间: '2026-09-08 16:00', 启用: false },
    { 名称: 'SO-2026 批次', 日期: '2026-09-10', 订单: [{ 单号: 'SO-1001', 币种: 'USD', 明细: [{ SKU: 'A-1001', 数量: 2, 单价: 19.9 }, { SKU: 'B-2002', 数量: 1, 单价: 45 }] }, { 单号: 'SO-1002', 币种: 'USD', 明细: [{ SKU: 'C-3003', 数量: 5, 单价: 8.8 }] }] },
  ];

  JT.selection?.init?.(); JT.editor.init(); JT.table.init(); JT.popover.init();
  E.on('change', () => { syncViewTools(); JT.table.render(); });
  E.on('convertStart', () => { cancelConvert(); JT.popover.closeAllPopovers(false); });
  E.on('parsePending', n => JT.table.setStatus('正在解析 ' + n.toLocaleString() + ' 字符…'));
  E.on('convertError', toast);

  const closeHelp = () => { help.hidden = true; helpFocus?.focus(); };
  on($('btnHelp'), 'click', () => { helpFocus = document.activeElement; help.hidden = false; help.querySelector('.modal').focus(); });
  on($('btnHelpClose'), 'click', closeHelp);
  on(help, 'click', e => e.target === help && closeHelp());
  function setMobileTab(tab) {
    const next = tab === 'result' ? 'result' : 'source';
    main.dataset.mobileTab = next;
    mobileTabs?.querySelectorAll('.mobile-tab').forEach(btn => {
      const onTab = btn.dataset.mobileTab === next;
      btn.classList.toggle('active', onTab);
      btn.setAttribute('aria-selected', String(onTab));
    });
    if (next === 'source' && !main.classList.contains('table-expanded')) JT.editor.resize();
    else JT.table.twRefresh();
  }
  on(mobileTabs, 'click', e => {
    const tab = e.target.closest?.('.mobile-tab[data-mobile-tab]');
    if (tab) setMobileTab(tab.dataset.mobileTab);
  });
  on(document, 'keydown', e => {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F') && !e.shiftKey && !e.altKey) {
      if (document.activeElement !== input && help.hidden && !$('excelDialog')?.open) {
        e.preventDefault();
        if (main.dataset.mobileTab === 'source' && window.innerWidth <= 800) setMobileTab('result');
        search.focus();
        search.select();
      }
    }
    if (e.key === 'Tab' && !help.hidden) {
      const dialog = help.querySelector('.modal'), els = [...dialog.querySelectorAll('button,a[href],input,select,textarea,[tabindex]')].filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
      if (!els.includes(document.activeElement) || document.activeElement === (e.shiftKey ? els[0] : els.at(-1))) { e.preventDefault(); (e.shiftKey ? els.at(-1) || dialog : els[0] || dialog).focus(); }
    }
    if (e.key === 'Escape') {
      JT.selection.clearSelection();
      if (!help.hidden) closeHelp();
      else if (!outerPopover.hidden) {
        const restore = outerPopover.contains(document.activeElement);
        hideOuter();
        if (restore) btnOuter.focus();
      } else JT.popover.closeTopPopover();
    }
  });

  on(status, 'click', () => {
    if (!status.classList.contains('jump')) return;
    setEditorCollapsed(false);
    JT.editor.jumpToError();
  });
  on(status, 'keydown', e => { if (status.classList.contains('jump') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); status.click(); } });
  on(input, 'input', () => {
    fileReadId++;
    if (originalJson !== null) setOriginal(null);
    const epoch = E.nextEpoch(); cancelConvert(); E.cancelPendingParse();
    try { JT.table.updateEditorFooter(); } catch (err) { const m = '界面刷新出错：' + (err?.message || err); JT.table.setStatus(m, 'error'); toast(m); }
    if (!state.autoConvert) return;
    const text = input.value, big = JT.editor.usesHighlightWindow(text);
    if (big) JT.table.setStatus('正在解析 ' + text.length.toLocaleString() + ' 字符…');
    convertTimer = setTimeout(() => E.runConvert(epoch, input.value, true), big ? 500 : 300);
  });
  const syncClear = () => { if ($('btnSearchClear')) $('btnSearchClear').hidden = !search.value; };
  on(search, 'input', e => { state.search = e.target.value; syncClear(); clearTimeout(searchTimer); searchTimer = setTimeout(() => state.hasData && JT.table.refresh(), 120); });
  on($('btnSearchClear'), 'click', () => { clearTimeout(searchTimer); search.value = ''; state.search = ''; syncClear(); if (state.hasData) JT.table.refresh(); search.focus(); });
  const syncSeg = () => $('viewModeSeg').querySelectorAll('label').forEach(l => l.classList.toggle('on', l.dataset.mode === state.mode));
  on($('viewModeSeg'), 'change', e => {
    const r = e.target.closest('input[name="viewMode"]'); if (!r?.checked) return;
    state.mode = r.value; syncSeg(); JT.popover.closeAllPopovers(false);
    if (state.hasData) { E.resetSortAndCols(); E.recomputeDerived(); }
    syncViewTools(); JT.table.render();
  });
  syncSeg();

  const sourceSelect = $('sourceSelect'), flatField = $('flatField'), expandRows = $('expandRows'), expandRowsWrap = $('expandRowsWrap');
  const hideOuter = () => {
    outerPopover.hidden = true;
    btnOuter.classList.remove('active');
    btnOuter.setAttribute('aria-expanded', 'false');
  };
  const positionOuter = () => {
    if (outerPopover.hidden || !resultPane) return;
    const pr = resultPane.getBoundingClientRect();
    const br = btnOuter.getBoundingClientRect();
    const maxLeft = Math.max(8, pr.width - (outerPopover.offsetWidth || 280) - 8);
    outerPopover.style.left = Math.min(Math.max(8, Math.round(br.left - pr.left)), maxLeft) + 'px';
    outerPopover.style.top = Math.max(8, Math.round(br.bottom - pr.top + 6)) + 'px';
  };
  const outerValClass = v => (v === null ? 'is-null' : typeof v === 'number' ? 'is-num' : typeof v === 'boolean' ? 'is-bool' : typeof v === 'string' ? 'is-str' : '');
  function syncViewTools() {
    hideOuter();
    const sources = state.sources;
    sourceSelect.replaceChildren(...sources.map((s, i) => new Option(
      s.label + (Array.isArray(s.value) ? ' · ' + s.value.length.toLocaleString() + ' 条' : ''), i)));
    if (!sources.length) sourceSelect.add(new Option('$', 0));
    sourceSelect.disabled = sources.length < 2;
    sourceSelect.value = state.sourceIndex;
    sourceSelect.title = sources[state.sourceIndex]?.label || '根节点';
    $('sourceNotice').hidden = !state.ambiguous;
    btnOuter.hidden = !state.outer.length;
    if (outerCount) outerCount.textContent = String(state.outer.length);
    if (state.outer.length) {
      const head = document.createElement('div');
      head.className = 'outer-pop-head';
      head.innerHTML = '<span>外层接口字段</span>';
      const closeBtn = Object.assign(document.createElement('button'), {
        type: 'button',
        className: 'pclose',
        title: '关闭',
        innerHTML: '<svg class="icon" width="14" height="14" aria-hidden="true"><use href="#i-close"></use></svg>',
      });
      closeBtn.setAttribute('aria-label', '关闭外层字段');
      closeBtn.addEventListener('click', () => { hideOuter(); btnOuter.focus(); });
      head.appendChild(closeBtn);
      const body = document.createElement('div');
      body.className = 'outer-pop-body';
      body.replaceChildren(...state.outer.map(([key, value]) => {
        const row = document.createElement('div');
        row.className = 'outer-kv';
        const kEl = document.createElement('span');
        kEl.className = 'outer-k';
        kEl.textContent = key.startsWith('$.') ? key.slice(2) : key.slice(1);
        const eqEl = document.createElement('span');
        eqEl.className = 'outer-eq';
        eqEl.textContent = ' = ';
        const vEl = document.createElement('span');
        vEl.className = ('outer-v ' + outerValClass(value)).trim();
        vEl.textContent = E.cellText(value);
        row.append(kEl, eqEl, vEl);
        return row;
      }));
      outerPopover.replaceChildren(head, body);
    } else {
      outerPopover.replaceChildren();
    }
    $('flatTools').hidden = state.mode !== 'flatten' || !state.arrayFields.length;
    flatField.replaceChildren(new Option('选择数组列', ''), ...state.arrayFields.map((field, i) =>
      new Option(field.name + ' · 预计 ' + (field.arrayCount + (state.keepEmpty ? state.baseRows.length - (field.nonempty || 0) : 0)).toLocaleString() + ' 行', i)));
    flatField.value = state.flatField ? state.arrayFields.indexOf(state.flatField) : '';
    $('keepParent').checked = state.keepParent;
    $('keepEmpty').checked = state.keepEmpty;
    $('flatStats').textContent = state.expansion ? state.baseRows.length + ' 行 → ' + state.rows.length + ' 行' : '选择一列展开，避免交叉重复';
    const expandable = state.columns.filter(c => state.colMeta.get(c).compound);
    expandRows.hidden = !expandable.length;
    if (expandRowsWrap) expandRowsWrap.hidden = !expandable.length;
    expandRows.replaceChildren(new Option('子表', ''), new Option('全部收起', 'close'), new Option('全部展开', 'all'),
      ...expandable.map(c => new Option('展开 ' + c, 'col:' + c)));
  }
  on(sourceSelect, 'change', () => {
    JT.popover.closeAllPopovers(false);
    search.value = ''; syncClear(); clearTimeout(searchTimer);
    E.switchSource(+sourceSelect.value);
    $('tableWrap').scrollTo(0, 0);
  });
  on(btnOuter, 'click', () => {
    const willOpen = outerPopover.hidden;
    outerPopover.hidden = !willOpen;
    btnOuter.classList.toggle('active', willOpen);
    btnOuter.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) positionOuter();
  });
  on(document, 'mousedown', e => {
    if (!outerPopover.hidden && !outerPopover.contains(e.target) && !btnOuter.contains(e.target)) hideOuter();
  });
  on(window, 'resize', positionOuter);
  on(expandRows, 'change', () => {
    const value = expandRows.value;
    expandRows.value = '';
    if (value) JT.table.expandColumn(value === 'close' ? null : value === 'all' ? undefined : value.slice(4));
  });
  const refreshFlat = () => {
    state.flatField = state.arrayFields[flatField.value] || null;
    state.keepParent = $('keepParent').checked;
    state.keepEmpty = $('keepEmpty').checked;
    E.resetSortAndCols(); E.recomputeDerived(); syncViewTools(); JT.table.render();
  };
  on(flatField, 'change', refreshFlat);
  on($('keepParent'), 'change', refreshFlat);
  on($('keepEmpty'), 'change', refreshFlat);
  JT.exporter.init();
  on($('autoConvert'), 'change', e => { state.autoConvert = e.target.checked; $('btnConvert').hidden = state.autoConvert; if (state.autoConvert) E.requestConvert(input.value, true); else if (E.cancelPendingParse(true) | cancelConvert()) JT.table.updateStatus(); });
  on($('btnConvert'), 'click', () => E.requestConvert(input.value));
  const fillSample = () => {
    setEditorCollapsed(false);
    applyInput(JSON.stringify(SAMPLE, null, 2), true);
  };
  on($('btnSample'), 'click', fillSample); on($('btnSample2'), 'click', fillSample);
  function withFormattedInput(action) {
    const text = input.value;
    if (!text.trim()) return toast('请先输入 JSON');
    let formatted;
    try { formatted = originalJson === null ? JT.jsonSource.format(text) : text; }
    catch (err) { return toast('JSON 有误，无法格式化：' + E.describeError(err, text)); }
    action(formatted, text);
  }
  on($('btnFormat'), 'click', () => {
    setEditorCollapsed(false);
    if (originalJson !== null) return applyInput(originalJson);
    withFormattedInput((formatted, text) => {
      if (formatted !== text) applyInput(formatted, false, text);
    });
  });
  on($('btnCopyJson'), 'click', () => withFormattedInput(text => copyText(text, '已复制格式化 JSON')));
  on($('btnClear'), 'click', () => {
    search.value = ''; state.search = ''; syncClear();
    setEditorCollapsed(false); applyInput('', true); input.focus();
  });
  on($('btnFilters'), 'click', e => JT.popover.toggleMenu(e.currentTarget, 'filters'));
  on($('btnCols'), 'click', e => JT.popover.toggleMenu(e.currentTarget, 'cols'));
  on($('btnExport'), 'click', e => JT.popover.toggleMenu(e.currentTarget, 'export'));
  on($('btnClearFilter'), 'click', () => { if (E.activeColFilters().length || E.activeSubFilters().length) { E.resetFilters(); JT.popover.closeAllPopovers(false); JT.table.refresh(); } });

  on(expandButton, 'click', () => setEditorCollapsed(!main.classList.contains('table-expanded')));
  const applyTheme = t => { document.documentElement.dataset.theme = t; $('themeIcon').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon'); };
  on($('btnTheme'), 'click', () => {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(theme);
    ls('jt-theme-v2', theme);
  });

  const MIN = 22, MAX = 65, DEF = 32, MIN_V = 20, MAX_V = 65, DEF_V = 38;
  let layout = ls('jt-layout') === 'vertical' ? 'vertical' : 'horizontal';
  let widthPct = DEF, heightPct = DEF_V, dragStart = null, dragRaf = 0, pendingPct = null, restoreInputRaf = 0, dragScroll = null;
  function setWidth(pct, save = false) {
    const next = Number(Math.min(MAX, Math.max(MIN, pct)).toFixed(2));
    if (next !== widthPct || (layout === 'horizontal' && !pane.style.width)) {
      widthPct = next;
      if (layout === 'horizontal') {
        pane.style.width = widthPct + '%';
        pane.style.height = '';
        divider.setAttribute('aria-valuenow', Math.round(widthPct));
      }
    }
    if (save) ls('jt-editor-width', widthPct);
  }
  function setHeight(pct, save = false) {
    const next = Number(Math.min(MAX_V, Math.max(MIN_V, pct)).toFixed(2));
    if (next !== heightPct || (layout === 'vertical' && !pane.style.height)) {
      heightPct = next;
      if (layout === 'vertical') {
        pane.style.height = heightPct + '%';
        pane.style.width = '';
        divider.setAttribute('aria-valuenow', Math.round(heightPct));
      }
    }
    if (save) ls('jt-editor-height', heightPct);
  }
  function applyLayout(next, save = false) {
    layout = next === 'vertical' ? 'vertical' : 'horizontal';
    const vert = layout === 'vertical';
    main.classList.toggle('layout-vertical', vert);
    btnLayoutH?.classList.toggle('active', !vert);
    btnLayoutH?.setAttribute('aria-pressed', String(!vert));
    btnLayoutV?.classList.toggle('active', vert);
    btnLayoutV?.setAttribute('aria-pressed', String(vert));
    divider.setAttribute('aria-orientation', vert ? 'horizontal' : 'vertical');
    divider.setAttribute('aria-label', vert ? '调整 JSON 输入区高度' : '调整 JSON 输入区宽度');
    divider.setAttribute('aria-valuemin', String(vert ? MIN_V : MIN));
    divider.setAttribute('aria-valuemax', String(vert ? MAX_V : MAX));
    divider.title = vert ? '拖动调整高度，双击复位' : '拖动调整宽度，双击复位';
    if (vert) {
      pane.style.width = '';
      pane.style.height = heightPct + '%';
      divider.setAttribute('aria-valuenow', Math.round(heightPct));
    } else {
      pane.style.height = '';
      pane.style.width = widthPct + '%';
      divider.setAttribute('aria-valuenow', Math.round(widthPct));
    }
    if (save) ls('jt-layout', layout);
    if (!outerPopover.hidden) positionOuter();
    JT.editor.resize();
    JT.table.twRefresh();
  }
  on(btnLayoutH, 'click', () => applyLayout('horizontal', true));
  on(btnLayoutV, 'click', () => applyLayout('vertical', true));
  const savedW = parseFloat(ls('jt-editor-width'));
  if (Number.isFinite(savedW)) widthPct = Number(Math.min(MAX, Math.max(MIN, savedW)).toFixed(2));
  const savedH = parseFloat(ls('jt-editor-height'));
  if (Number.isFinite(savedH)) heightPct = Number(Math.min(MAX_V, Math.max(MIN_V, savedH)).toFixed(2));
  applyLayout(layout);
  const restoreInput = () => {
    if (restoreInputRaf) { cancelAnimationFrame(restoreInputRaf); restoreInputRaf = 0; }
    if (!input.style.contentVisibility) return;
    const pos = dragScroll; dragScroll = null;
    input.style.contentVisibility = '';
    if (pos) { input.scrollTop = pos.top; input.scrollLeft = pos.left; }
    JT.editor.resize();
  };
  on(pane, 'pointerdown', restoreInput);
  on(input, 'focus', restoreInput);
  const setDrag = active => {
    JT.ui.resizing = active;
    const grid = $('grid'), hl = $('hl'), editor = $('jsonEditor'), wrap = $('tableWrap');
    const vert = layout === 'vertical';
    if (active) {
      if (restoreInputRaf) { cancelAnimationFrame(restoreInputRaf); restoreInputRaf = 0; }
      divider.classList.add('active');
      if (!vert) {
        const mw = dragStart?.mainSize || main.clientWidth;
        const maxW = Math.ceil(mw * MAX / 100);
        const plain = editor?.classList.contains('is-plain');
        const inW = plain ? input.offsetWidth : 0, hlW = hl ? hl.offsetWidth : 0;
        const gw = grid && (grid.scrollWidth > (wrap?.clientWidth || 0) || grid.rows.length > 30) ? grid.offsetWidth : 0;
        if (!plain && !input.style.contentVisibility) dragScroll = { top: input.scrollTop, left: input.scrollLeft };
        if (plain) {
          const tw = Math.max(inW, maxW);
          if (tw > 0) { input.style.flex = 'none'; input.style.width = tw + 'px'; }
        } else {
          input.style.contentVisibility = 'hidden';
        }
        if (hl && maxW > 0) { hl.style.right = 'auto'; hl.style.width = Math.max(hlW, maxW) + 'px'; }
        if (gw > 0) grid.style.width = gw + 'px';
      }
    } else {
      divider.classList.remove('active');
      input.style.flex = input.style.width = '';
      if (hl) hl.style.right = hl.style.width = '';
      if (grid) grid.style.width = '';
      JT.editor.resize();
      JT.table.twRefresh();
      if (!outerPopover.hidden) positionOuter();
      if (input.style.contentVisibility) restoreInputRaf = requestAnimationFrame(restoreInput);
    }
  };
  on(divider, 'pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); divider.focus({ preventScroll: true });
    try { divider.setPointerCapture(e.pointerId); } catch {}
    const vert = layout === 'vertical';
    dragStart = { pos: vert ? e.clientY : e.clientX, pct: vert ? heightPct : widthPct, mainSize: (vert ? main.clientHeight : main.clientWidth) || 1, vert };
    pendingPct = null;
    setDrag(true);
  });
  on(divider, 'pointermove', e => {
    if (!dragStart) return;
    const cur = dragStart.vert ? e.clientY : e.clientX;
    pendingPct = dragStart.pct + (cur - dragStart.pos) / dragStart.mainSize * 100;
    if (!dragRaf) dragRaf = requestAnimationFrame(() => {
      dragRaf = 0;
      if (pendingPct !== null) {
        const p = pendingPct; pendingPct = null;
        if (dragStart?.vert) setHeight(p); else setWidth(p);
      }
    });
  });
  const endDrag = () => {
    if (!dragStart) return;
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
    const vert = dragStart.vert;
    const finalPct = pendingPct !== null ? pendingPct : (vert ? heightPct : widthPct);
    pendingPct = null;
    dragStart = null;
    if (vert) setHeight(finalPct, true); else setWidth(finalPct, true);
    setDrag(false);
  };
  for (const ev of ['pointerup', 'pointercancel']) { on(divider, ev, endDrag); on(document, ev, endDrag); }
  on(divider, 'lostpointercapture', endDrag);
  on(divider, 'dblclick', () => (layout === 'vertical' ? setHeight(DEF_V, true) : setWidth(DEF, true)));
  on(divider, 'keydown', e => {
    if (layout === 'vertical') {
      const heights = { ArrowUp: heightPct - 4, ArrowDown: heightPct + 4, Home: MIN_V, End: MAX_V };
      if (!Object.hasOwn(heights, e.key)) return;
      e.preventDefault(); setHeight(heights[e.key], true);
    } else {
      const widths = { ArrowLeft: widthPct - 4, ArrowRight: widthPct + 4, Home: MIN, End: MAX };
      if (!Object.hasOwn(widths, e.key)) return;
      e.preventDefault(); setWidth(widths[e.key], true);
    }
  });

  function importFile(file) {
    if (!file) return;
    const id = ++fileReadId, reader = new FileReader();
    reader.onload = () => {
      if (id !== fileReadId) return;
      setEditorCollapsed(false);
      applyInput(String(reader.result));
      toast(`已载入 ${file.name}`);
    };
    reader.onerror = () => { if (id === fileReadId) toast(`无法读取 ${file.name}`); };
    reader.readAsText(file);
  }
  const jsonFile = $('jsonFile');
  on($('btnImport'), 'click', () => jsonFile.click());
  on(jsonFile, 'change', () => { importFile(jsonFile.files[0]); jsonFile.value = ''; });
  for (const zone of [pane, $('tableWrap')]) {
    on(zone, 'dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    on(zone, 'dragleave', e => { if (!(e.relatedTarget instanceof Node) || !zone.contains(e.relatedTarget)) zone.classList.remove('dragover'); });
    on(zone, 'drop', e => {
      e.preventDefault(); zone.classList.remove('dragover');
      importFile(e.dataTransfer?.files?.[0]);
    });
  }
  applyTheme(document.documentElement.dataset.theme);
  JT.table.updateFooters();
})(window.JT = window.JT || {});
