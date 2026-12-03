/* 应用入口：事件绑定 / 示例数据 / 复制导出 / 主题 / 分栏拖拽 / 拖入文件 / 初始化。 */

(function (JT) {
  'use strict';

  const { describeError } = JT.core;
  const state = JT.store.state;
  const { nextEpoch, requestConvert, runConvert, cancelPendingParse, resetSortAndCols, recomputeDerived, buildTsv,
               buildMarkdown, buildCsv, currentView } = JT.store;
  const { $, toast, copyText } = JT.ui;
  const { usesHighlightWindow } = JT.editor;
  const { render, setStatus, updateStatus, updateEditorFooter, updateFooters, refresh } = JT.table;
  const { closeAllPopovers, closeTopPopover } = JT.popover;
  const { clearSelection } = JT.selection;

  let convertTimer = null;
  let searchTimer = null;

  function cancelConvertTimer() {
    const pending = convertTimer !== null;
    clearTimeout(convertTimer);
    convertTimer = null;
    return pending;
  }

  // 各模块的事件绑定。顺序与拆分前一致：框选的监听先于浮层的，Esc 的监听在它们之后
  JT.selection.init();
  JT.editor.init();
  JT.table.init();
  JT.popover.init();
  // 数据层只发事件：数据变化后整表重绘，开始转换前先关掉失效的浮层，大文档开始解析时给出反馈
  JT.store.on('change', render);
  JT.store.on('convertStart', () => {
    cancelConvertTimer();
    closeAllPopovers(false);
  });
  JT.store.on('parsePending', n => setStatus('正在解析 ' + n.toLocaleString() + ' 字符…'));
  JT.store.on('convertError', toast);

  document.addEventListener('keydown', e => {
    if (e.key === 'Tab' && !$('helpModal').hidden) trapHelpTab(e);
    if (e.key === 'Escape') {
      clearSelection();
      if (!$('helpModal').hidden) { closeHelp(); return; }
      closeTopPopover();
    }
  });

  // 出错时点状态提示：把光标移到出错位置
  $('status').addEventListener('click', () => {
    if ($('status').classList.contains('jump')) JT.editor.jumpToError();
  });
  $('status').addEventListener('keydown', e => {
    if (!e.currentTarget.classList.contains('jump') || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    e.currentTarget.click();
  });

  // 输入：防抖自动转换 + 字符统计
  $('jsonInput').addEventListener('input', () => {
    const epoch = nextEpoch();
    cancelConvertTimer();
    cancelPendingParse();
    // 统计/高亮出错也不能中断后续转换，否则粘贴后毫无反应且无从查起
    try { updateEditorFooter(); }
    catch (e) {
      const msg = '界面刷新出错：' + (e && e.message ? e.message : e);
      setStatus(msg, 'error');
      toast(msg);
    }
    if (!state.autoConvert) return;
    // 大文档解析 + 渲染更重，防抖放宽，避免连续输入时反复触发
    const text = $('jsonInput').value;
    const big = usesHighlightWindow(text);
    if (big) {
      // 先给反馈：文本已就绪、表格稍后，避免大文档粘贴时看起来"没反应"
      setStatus('正在解析 ' + text.length.toLocaleString() + ' 字符…');
    }
    // 防抖到点才读取输入框：期间又有输入的话 epoch 已经变了，这次回调会被直接丢弃
    convertTimer = setTimeout(() => runConvert(epoch, $('jsonInput').value, true), big ? 500 : 300);
  });

  // 搜索：停顿一下再过滤并重绘，连续输入时不逐键重建表格
  const syncSearchClear = () => {
    const btn = $('btnSearchClear');
    if (btn) btn.hidden = !$('searchInput').value;
  };
  $('searchInput').addEventListener('input', e => {
    state.search = e.target.value;
    syncSearchClear();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { if (state.hasData) refresh(); }, 120);
  });
  $('btnSearchClear')?.addEventListener('click', () => {
    clearTimeout(searchTimer);
    $('searchInput').value = '';
    state.search = '';
    syncSearchClear();
    if (state.hasData) refresh();
    $('searchInput').focus();
  });

  // 视图切换（分组展开 / 平铺 / 紧凑）
  (() => {
    const seg = $('viewModeSeg');
    const sync = () => seg.querySelectorAll('label').forEach(l =>
      l.classList.toggle('on', l.dataset.mode === state.mode));
    seg.addEventListener('change', e => {
      const radio = e.target.closest('input[name="viewMode"]');
      if (!radio || !radio.checked) return;
      state.mode = radio.value;
      sync();
      closeAllPopovers(false);   // 列集合已变化，菜单与浮层内容失效
      if (state.hasData) {
        resetSortAndCols();
        recomputeDerived();
      }
      render();
    });
    sync();
  })();

  // 自动转换开关
  $('autoConvert').addEventListener('change', e => {
    state.autoConvert = e.target.checked;
    $('btnConvert').hidden = state.autoConvert;
    if (state.autoConvert) {
      requestConvert($('jsonInput').value, true);
    } else {
      const waiting = cancelConvertTimer();
      if (cancelPendingParse(true) || waiting) updateStatus();
    }
  });
  $('btnConvert').addEventListener('click', () => requestConvert($('jsonInput').value));

  // 示例 / 格式化 / 清空
  const SAMPLE = [
    { "名称": "张三", "年龄": 28, "在职": true, "部门": "仓储部",
      "地址": { "省份": "广东省", "城市": "深圳市", "邮编": "518000" },
      "标签": ["FBA", "加急"], "备注": null },
    { "名称": "李四", "年龄": 35, "在职": false, "部门": "运输部",
      "地址": { "省份": "浙江省", "城市": "杭州市", "邮编": "310000" },
      "标签": ["海运"], "备注": "周五前送达" },
    { "名称": "王五", "年龄": 42, "部门": "仓储部", "入职时间": "2021-03-15",
      "标签": ["FBA", "正常", "优先"] },
    { "名称": "赵六", "部门": "客服部", "地址": { "省份": "上海市", "城市": "上海市" },
      "标签": [], "在职": true },
    { "名称": "EXT01 分拨中心", "库存": { "可用": 1204, "在途": 88, "滞销": { "天数": 45, "数量": 17 } },
      "站点": ["US", "DE", "JP"], "更新时间": "2026-09-01 08:30", "启用": true },
    { "名称": "EXT02 分拨中心", "库存": { "可用": 376, "在途": 12 }, "站点": ["UK"],
      "更新时间": "2026-09-08 16:00", "启用": false },
    { "名称": "SO-2026 批次", "日期": "2026-09-10",
      "订单": [
        { "单号": "SO-1001", "币种": "USD",
          "明细": [ { "SKU": "A-1001", "数量": 2, "单价": 19.9 }, { "SKU": "B-2002", "数量": 1, "单价": 45.0 } ] },
        { "单号": "SO-1002", "币种": "USD",
          "明细": [ { "SKU": "C-3003", "数量": 5, "单价": 8.8 } ] }
      ] }
  ];

  function fillSample() {
    $('jsonInput').value = JSON.stringify(SAMPLE, null, 2);
    requestConvert($('jsonInput').value);
  }
  $('btnSample').addEventListener('click', fillSample);
  $('btnSample2').addEventListener('click', fillSample);

  $('btnFormat').addEventListener('click', () => {
    const text = $('jsonInput').value.replace(/^\uFEFF/, ' ');
    if (!text.trim()) return;
    try {
      $('jsonInput').value = JSON.stringify(JSON.parse(text), null, 2);
      if (state.autoConvert) requestConvert($('jsonInput').value, true); else updateEditorFooter();
    } catch (e) {
      toast('JSON 有误，无法格式化：' + describeError(e, text));
    }
  });

  $('btnClear').addEventListener('click', () => {
    $('jsonInput').value = '';
    $('searchInput').value = '';
    state.search = '';
    syncSearchClear();
    requestConvert('');
    $('jsonInput').focus();
  });


  /* 「导出」菜单：三个输出动作收在一起，都跟随当前的筛选、排序和列显示 */
  const EXPORTS = [
    ['tsv', '复制 TSV', '粘贴进 Excel / 飞书表格'],
    ['md', '复制 Markdown', '用于文档'],
    ['csv', '导出 CSV', 'Excel 打开不乱码'],
  ];
  $('btnExport').addEventListener('click', () => {
    if (!state.hasData || state.rows.length === 0) { toast('暂无数据可导出'); return; }
    JT.popover.toggleMenu($('btnExport'), '导出当前视图', body => {
      body.innerHTML = EXPORTS.map(([kind, name, hint]) =>
        `<button class="menu-item" data-export="${kind}"><span>${name}</span><span class="menu-hint">${hint}</span></button>`).join('');
      body.addEventListener('click', e => {
        const item = e.target.closest('[data-export]');
        if (!item) return;
        JT.popover.closeAllPopovers(false);
        exportView(item.dataset.export);
      });
    });
  });

  function exportView(kind) {
    const view = currentView();
    const n = view.idxs.length;
    if (kind === 'tsv') {
      copyText(buildTsv(view), `已复制 TSV（${n} 行），可直接粘贴进 Excel / 飞书表格`);
    } else if (kind === 'md') {
      copyText(buildMarkdown(view), `已复制 Markdown 表格（${n} 行）`);
    } else {
      const blob = new Blob(['\uFEFF' + buildCsv(view)], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      const ts = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
      a.href = URL.createObjectURL(blob);
      a.download = `json-table-${ts}.csv`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
      toast(`已导出 CSV（${n} 行）`);
    }
  }

  // 主题：图标显示"点了会切到的那一个"（暗色下是太阳）
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    $('themeIcon').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon');
    try { localStorage.setItem('jt-theme', t); } catch (e) { /* 忽略 */ }
  }
  $('btnTheme').addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  // 帮助：打开时焦点移到弹窗本身（停在顶部；落到关闭按钮上会把内容滚到底），关闭后还回原处。Esc 的处理在文件开头
  let helpReturnFocus = null;
  function openHelp() {
    helpReturnFocus = document.activeElement;
    $('helpModal').hidden = false;
    $('helpModal').querySelector('.modal').focus();
  }
  function closeHelp() {
    $('helpModal').hidden = true;
    if (helpReturnFocus) helpReturnFocus.focus();
  }
  function trapHelpTab(e) {
    const dialog = $('helpModal').querySelector('.modal');
    const focusable = [...dialog.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
      .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
    const active = document.activeElement;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!focusable.includes(active) || active === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last || dialog : first || dialog).focus();
    }
  }
  $('btnHelp').addEventListener('click', openHelp);
  $('btnHelpClose').addEventListener('click', closeHelp);
  $('helpModal').addEventListener('click', e => {
    if (e.target === $('helpModal')) closeHelp();
  });

  // 分栏：Pointer Events（鼠标和触屏都能拖），松手时记住宽度，双击分隔条复位
  (() => {
    const divider = $('divider'), paneLeft = $('paneLeft'), main = $('main');
    const KEY = 'jt-split', MIN = 22, MAX = 60, DEF = 36;
    const setPct = p => { paneLeft.style.width = p + '%'; };
    const save = p => { try { localStorage.setItem(KEY, p); } catch (e) { /* 忽略 */ } };
    let saved = NaN;
    try { saved = parseFloat(localStorage.getItem(KEY)); } catch (e) { /* 忽略 */ }
    setPct(saved >= MIN && saved <= MAX ? saved : DEF);
    let dragging = false;
    divider.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      // 捕获指针后，即使拖出分隔条也能继续收到 move / up。拿不到捕获时（例如并非真实指针）
      // 也不影响拖动，松手由 document 上的兜底处理
      try { divider.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      divider.classList.add('active');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    });
    divider.addEventListener('pointermove', e => {
      if (!dragging) return;
      const rect = main.getBoundingClientRect();
      setPct(Math.min(MAX, Math.max(MIN, (e.clientX - rect.left) / rect.width * 100)));
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      divider.classList.remove('active');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      save(parseFloat(paneLeft.style.width));
    };
    divider.addEventListener('pointerup', end);
    divider.addEventListener('pointercancel', end);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    divider.addEventListener('dblclick', () => { setPct(DEF); save(DEF); });
  })();

  // 拖入 .json 文件
  (() => {
    const pane = $('paneLeft'), input = $('jsonInput');
    pane.addEventListener('dragover', e => { e.preventDefault(); pane.classList.add('dragover'); });
    pane.addEventListener('dragleave', e => {
      if (!(e.relatedTarget instanceof Node) || !pane.contains(e.relatedTarget)) pane.classList.remove('dragover');
    });
    pane.addEventListener('drop', e => {
      e.preventDefault();
      pane.classList.remove('dragover');
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        input.value = String(reader.result);
        if (state.autoConvert) requestConvert(input.value, true);
        else {
          if (cancelPendingParse()) updateStatus();
          updateEditorFooter();
        }
        toast(`已载入 ${file.name}`);
      };
      reader.onerror = () => toast(`无法读取 ${file.name}`);
      reader.readAsText(file);
    });
  })();

  // 初始化
  (() => {
    let theme = null;
    try { theme = localStorage.getItem('jt-theme'); } catch (e) { /* 忽略 */ }
    if (!theme) theme = 'dark';   // 默认深色，用户手动切换后记住选择
    applyTheme(theme);
    updateFooters();
  })();

})(window.JT = window.JT || {});
