/* 页面内冒烟测试：检查"接线"层面的行为——按钮是否真的触发转换、浮层能否打开、出错时表格是否保留……
   这些是 tests/core.test.cjs 的纯函数单元测试盖不到的。

   运行（零依赖，走 file://，和双击打开 index.html 是同一种情形；另附几项真实按键 / 鼠标的检查）：
     node tests/smoke.cjs
   或用浏览器打开 index.html?smoke=1，结果直接显示在页面底部。
   全部通过时 <html> 上是 data-smoke="pass"，并附每项的结果。

   注意：这里用 dispatchEvent 模拟的按键不会触发浏览器的默认行为（比如方向键切换单选框），
   所以"键盘能用"只验证到"能获得焦点 + 页面自己的按键处理生效"；真实按键由 tests/smoke.cjs 补测。 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const results = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const show = v => (v && v.nodeType) ? '<' + v.tagName.toLowerCase() + (v.id ? '#' + v.id : '') + '>' : JSON.stringify(v);
  const eq = (actual, expected, what) => {
    if (actual !== expected) throw new Error(what + '：期望 ' + show(expected) + '，实际 ' + show(actual));
  };
  const ok = (cond, what) => { if (!cond) throw new Error(what); };
  const change = el => el.dispatchEvent(new Event('change', { bubbles: true }));
  const input = el => el.dispatchEvent(new Event('input', { bubbles: true }));
  const keydown = (el, key, options) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  const pointer = (el, type, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: y, clientY: 300 }));
  const load = text => { $('jsonInput').value = text; JT.store.requestConvert(text); };
  const state = () => JT.store.state;
  const popovers = () => JT.popover.popovers;
  const rowsShown = () => $('grid').tBodies[0].querySelectorAll('tr:not(.tw-gap)').length;
  const selectCell = td => {
    td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, cancelable: true }));
    td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
  };
  const mockClipboard = () => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: text => { window.__copied = text; return Promise.resolve(); } },
  });
  const copySelection = () => {
    window.__copied = null;
    keydown(document, 'c', { ctrlKey: true });
    return window.__copied;
  };
  const inMode = m => {
    const radio = document.querySelector('.seg input[value="' + m + '"]');
    if (!radio.checked) radio.click();
    eq(state().mode, m, '切换视图');
  };

  async function test(name, fn) {
    try { await fn(); results.push('  ok    ' + name); }
    catch (e) {
      const detail = String(e?.message || e).replace(/\r\n|\r|\n/g, '\n          ');
      results.push('  FAIL  ' + name + '\n          ' + detail);
    }
  }

  async function run() {
    await test('初始：默认浅色，页面显示空状态并加载内置字体', async () => {
      eq(document.documentElement.dataset.theme, 'light', '新用户默认浅色主题');
      eq(state().hasData, false, 'hasData');
      eq($('emptyState').hidden, false, '空状态应可见');
      ok(getComputedStyle($('jsonInput')).fontFamily.includes('CaskaydiaMono Nerd Font'), '编辑器使用指定等宽字体');
      ok(!getComputedStyle(document.body).fontFamily.startsWith('"CaskaydiaMono Nerd Font"'), '界面使用无衬线字体');
      for (const weight of [400, 600]) {
        const faces = await document.fonts.load(`${weight} 13px "CaskaydiaMono Nerd Font"`, 'JSON 123');
        ok(faces.some(face => face.status === 'loaded'), `成功本地加载 ${weight} 字重`);
      }
    });

    await test('文件选择器导入 JSON，格式化和复制保留原始数字位数，可还原原文', async () => {
      const editor = $('jsonInput'), picker = $('jsonFile'), files = new DataTransfer();
      const raw = '[{"id":9007199254740993,"items":[],"city":"杭州"}]';
      files.items.add(new File([raw], 'sample.json', { type: 'application/json' }));
      picker.files = files.files; change(picker);
      for (let i = 0; i < 20 && editor.value !== raw; i++) await sleep(10);
      eq(editor.value, raw, '导入原始内容');
      mockClipboard();
      $('btnCopyJson').click();
      ok(window.__copied.includes('9007199254740993'), '复制保持数字的原始文本');
      eq(editor.value, raw, '复制不修改编辑器');
      $('btnFormat').click();
      eq(editor.value, window.__copied, '直接在编辑区格式化');
      eq($('btnFormat').textContent, '还原原文', '提供还原入口');
      $('btnFormat').click();
      eq(editor.value, raw, '原文准确还原');
    });

    await test('排序后点击主表嵌套字段，仍定位到对应原始记录', () => {
      inMode('layered');
      load('[\n{"name":"B","地址":{"城市":"深圳"}},\n{"name":"A","地址":{"城市":"杭州"}}\n]');
      document.querySelector('th[data-col="name"] .th-sort').click();
      const cell = document.querySelector('#grid tr.rec td:last-child');
      eq(cell.textContent, '杭州', '排序后杭州出现在第一条');
      selectCell(cell); cell.click();
      eq(document.querySelector('#hl .j-source')?.textContent, '"杭州"', '高亮原始 JSON 中的实际值');
      eq($('sourceLocation').textContent, '第 2 行 · 地址.城市', '页脚显示原始行和字段路径');
      eq(copySelection(), '杭州', '联动不影响表格选区复制');
      JT.selection.clearSelection();
    });

    await test('纯文本模式定位超长行末尾的值，保留表格复制和横向回跳', () => {
      const ta = $('jsonInput');
      load(JSON.stringify([{ first: 1, pad: 'a'.repeat(70000), target: '末尾' }]));
      ta.scrollLeft = 0;
      const clickCell = index => {
        const cell = $('grid').tBodies[0].rows[0].cells[index];
        selectCell(cell); cell.click();
        const marker = $('hlCode').querySelector('.j-source').getBoundingClientRect();
        ok(marker.left >= $('gutter').getBoundingClientRect().right &&
          marker.right <= ta.getBoundingClientRect().left + ta.clientWidth + 1, '目标值进入可视范围');
      };
      clickCell(3);
      ok(ta.scrollLeft > 0, '向右滚动到行末');
      eq(ta.value.slice(ta.selectionStart, ta.selectionEnd), '"末尾"', '原文选区保留引号');
      eq(copySelection(), '末尾', '表格复制仍使用单元格内容');
      clickCell(1);
      eq(ta.scrollLeft, 0, '向左定位到行首');
      JT.selection.clearSelection();
      eq($('hlCode').childElementCount, 0, '清除后不再渲染标记');
    });

    await test('大表首次渲染包含稀有列，按该列搜索后能导出对应值', async () => {
      const rows = Array.from({ length: 1500 }, (_, id) => ({ id, items: [id] }));
      rows[500].rare = 'onlyHere';
      load(JSON.stringify(rows));
      ok(document.querySelector('#grid th[data-col="rare"]'), '首屏包含稀有列');
      ok($('statusText').textContent.includes('1500 个嵌套子表'), '子表计数覆盖整表');
      $('searchInput').value = 'onlyHere'; input($('searchInput'));
      await sleep(180);
      eq(rowsShown(), 1, '搜索只命中一个记录');
      $('btnExport').click();
      document.querySelector('.popover [data-export="tsv"]').click();
      eq(window.__copied, 'id\titems\trare\n500\t[500]\tonlyHere', '导出包含稀有列和对应值');
      $('btnSearchClear').click();
    });

    await test('工具栏筛选入口可选择一列并作用于表格', () => {
      load('[{"仓库":"深圳"},{"仓库":"上海"}]');
      $('btnFilters').click();
      document.querySelector('.popover [data-filter-index="0"]').click();
      const field = document.querySelector('.popover .filter-contains');
      field.value = '上海'; input(field);
      eq(rowsShown(), 1, '按工具栏选中的列筛选');
      eq(document.querySelector('#grid tr.rec td[data-copy]').dataset.copy, '上海', '保留匹配项');
      $('btnClearFilter').click();
    });

    await test('「示例」填入数据并生成表格', () => {
      $('btnSample').click();
      eq(state().rows.length, 7, '记录数');
      ok($('grid').tBodies[0].rows.length > 0, '表格应有行');
      ok($('status').className.includes('ok'), '状态应为有效');
    });

    await test('关闭自动转换后：「转换」按钮更新表格', () => {
      $('autoConvert').checked = false; change($('autoConvert'));
      $('jsonInput').value = '[{"城市":"北京"},{"城市":"上海"}]'; input($('jsonInput'));
      eq(state().rows.length, 7, '关闭自动转换时输入不应改变表格');
      $('btnConvert').click();
      eq(state().rows.length, 2, '点「转换」后应更新表格');
      $('autoConvert').checked = true; change($('autoConvert'));
      eq($('btnConvert').hidden, true, '开启自动转换后按钮应隐藏');
    });

    await test('关闭自动转换取消防抖任务与大文档解析提示', async () => {
      try {
        load('[{"n":"原表"}]');
        $('jsonInput').value = '[{"n":"防抖任务"}]';
        input($('jsonInput'));
        $('autoConvert').click();
        await sleep(400);
        eq(state().rows[0].n, '原表', '关闭后旧定时器不应转换');
        $('jsonInput').value = '[{"n":"原表"}]';
        $('autoConvert').click();
        const large = JSON.stringify([{ n: 'x'.repeat(250000) }]);
        $('jsonInput').value = large;
        input($('jsonInput'));
        ok($('statusText').textContent.startsWith('正在解析'), '大文档输入进入防抖解析提示');
        $('autoConvert').click();
        await sleep(600);
        eq(state().rows[0].n, '原表', '关闭后大文档防抖任务不应更新表格');
        ok($('status').classList.contains('ok'), '取消后恢复有效状态');
        $('jsonInput').value = '[{"n":"手动转换"}]';
        $('btnConvert').click();
        eq(state().rows[0].n, '手动转换', '仍可手动转换');
      } finally {
        if (!$('autoConvert').checked) $('autoConvert').click();
      }
    });

    await test('JSON 出错：表格保留上一次有效结果，行号栏标出出错行，点状态可跳转', () => {
      const before = $('grid').tBodies[0].rows.length;
      // 用"多了一个逗号"这种 V8 会给出位置的错误；"出现意外字符"那类提示里没有位置，定位不到行
      load('\n\n  [\n  {"a": 1},\n  {"a": 2,},\n]');
      eq(state().hasData, true, '出错时数据应保留');
      eq($('grid').tBodies[0].rows.length, before, '出错时表格不应被清空');
      ok($('status').className.includes('error'), '状态应为出错');
      ok($('statusText').textContent.includes('上一次有效结果'), '状态应说明表格是上一次的结果');
      ok(!/line \d+ column \d+.*第 \d+ 行/.test($('statusText').textContent), '行列号不应重复出现');
      eq(state().errorLine, 5, '出错行');
      ok(document.querySelector('#gutterInner .gutter-line.err'), '行号栏应标出出错行');
      eq($('status').getAttribute('role'), 'button', '定位提示有按钮语义');
      eq($('status').tabIndex, 0, '定位提示可用 Tab 到达');
      $('status').click();
      eq($('jsonInput').selectionStart, $('jsonInput').value.lastIndexOf('}'), '光标应移到原文出错位置');
      eq(document.activeElement, $('jsonInput'), '焦点应在输入框');
      for (const key of ['Enter', ' ']) {
        $('jsonInput').setSelectionRange(0, 0);
        $('status').focus();
        eq(keydown($('status'), key), false, '定位快捷键消费浏览器默认行为');
        eq($('jsonInput').selectionStart, state().errorPos, '键盘移动光标至出错位置');
        eq(document.activeElement, $('jsonInput'), '键盘定位后焦点回到输入框');
      }
      load('[{"a": 1}]');
      eq(state().error, null, '改正后错误应清除');
      eq($('status').getAttribute('role'), null, '普通状态移除按钮语义');
      eq($('status').getAttribute('tabindex'), null, '普通状态退出 Tab 顺序');
      eq(document.querySelector('#gutterInner .gutter-line.err'), null, '改正后出错标记应消失');
    });

    await test('嵌套在对象里的数组：子表筛选能列出值，并真正起作用', () => {
      inMode('layered');
      load('[{"n":1,"a":{"b":["x","y"]}},{"n":2,"a":{"b":["y","z"]}}]');
      document.querySelector('#grid .sub-toggle[data-chips="1"]').click();   // 短数组先展开成子表格
      document.querySelector('.subsec .th-filter').click();
      eq(popovers().length, 1, '筛选面板应打开');
      eq([...document.querySelectorAll('.popover .filter-list .mono')].map(x => x.textContent).join(','), 'x,y,z', '可选值');
      const cb = document.querySelector('.popover .filter-list input');
      cb.checked = false; change(cb);
      ok(JT.store.getSubFilter(['a', 'b'], '值').off.has('x'), '取消勾选应写入筛选条件');
      eq(JT.store.buildTsv(JT.store.currentView()), 'n\ta.b\n1\t"[""y""]"\n2\t"[""y"",""z""]"', '导出应用同路径的子表筛选');
      document.querySelector('.popover .pclose').click();
      eq(popovers().length, 0, '关闭面板');
      $('btnClearFilter').click();
      eq(Object.keys(state().subFilters).length, 0, '清除筛选');
    });

    await test('紧凑视图的混合数组筛选与行内数据一致', () => {
      inMode('badge');
      load('[{"items":[{"a":{"b":1}},{"a":{"b":2}},"标量"]}]');
      document.querySelector('#grid .badge').click();
      document.querySelector('#grid .sub .th-filter').click();
      const choices = [...document.querySelectorAll('.filter-list label')];
      eq(choices.map(el => el.querySelector('.mono').textContent).join(','), '{"b":1},{"b":2},— 缺失', '候选值包含原始对象和缺失项');
      for (const choice of choices.slice(0, 2)) choice.querySelector('input').click();
      eq(document.querySelectorAll('#grid .sub tbody tr').length, 1, '只保留缺失项');
      eq(document.querySelector('#grid .sub tbody tr td:last-child').textContent, '标量', '缺失项仍在行内子表');
    });

    await test('特殊字段可以渲染、筛选并清除条件', () => {
      inMode('layered');
      load('[{"constructor":"甲","__proto__":1},{"constructor":"乙","__proto__":2}]');
      eq(rowsShown(), 2, '有效数据应渲染两行');
      document.querySelector('#grid [data-filter-col="constructor"]').click();
      document.querySelector('.filter-list input').click();
      eq(rowsShown(), 1, '应按 constructor 列过滤');
      $('btnClearFilter').click();
      eq(rowsShown(), 2, '清除筛选后应恢复');
    });

    await test('取消全选覆盖超过 500 项的完整搜索结果', () => {
      const rows = Array.from({ length: 501 }, (_, i) => ({ n: '匹配-' + i }));
      rows.push({ n: '保留' });
      load(JSON.stringify(rows));
      document.querySelector('#grid [data-filter-col="n"]').click();
      const q = document.querySelector('.filter-q');
      const none = document.querySelector('.popover [data-act="none"]');
      q.value = '匹配'; input(q);
      eq(document.querySelectorAll('.filter-list input').length, 500, '复选框只显示前 500 项');
      none.click();
      eq(rowsShown(), 1, '501 个匹配值全部排除');
      eq(document.querySelector('#grid td[data-copy]').dataset.copy, '保留', '值内搜索范围外的行保留');
      q.value = ''; input(q);
      none.click();
      eq(rowsShown(), 0, '无值内搜索时取消全部值');
      $('btnClearFilter').click();
    });

    await test('「列」菜单：再点一次关闭', () => {
      $('btnCols').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      $('btnCols').click();
      eq(popovers().length, 1, '第一次点击应打开');
      $('btnCols').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      $('btnCols').click();
      eq(popovers().length, 0, '再点一次应关闭');
    });

    await test('徽标：可聚焦，回车打开，子表里的单元格可框选', () => {
      inMode('badge');
      load('[{"o": {"x": 1, "y": "s"}, "list": [1, 2]}]');
      const badge = document.querySelector('#grid .badge[data-sub-key]');
      badge.focus();
      eq(document.activeElement, badge, '徽标应能获得焦点');
      keydown(badge, 'Enter');
      eq(popovers().length, 0, '不弹出数据浮窗');
      const td = document.querySelector('#grid .sub td[data-copy]');
      ok(td, '子表里的单元格应带 data-copy（可复制）');
      td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, cancelable: true }));
      eq(JT.selection.selState.active, true, '在子表里按下应开始框选');
      ok(JT.selection.selState.table.closest('.subsec'), '框选应发生在子表的表格上');
      JT.selection.clearSelection();
      keydown(document, 'Escape');
      eq(document.querySelectorAll('#grid .subsec').length, 1, 'Esc 保留行内展开');
    });

    await test('列头排序按钮：升序 → 降序 → 取消', () => {
      inMode('flatten');
      // 每次点击都会重绘表格，按钮要重新取
      const sortBtn = () => document.querySelector('#grid thead th[data-col] .th-sort');
      sortBtn().click(); eq(state().sort.dir, 1, '第一次点击');
      sortBtn().click(); eq(state().sort.dir, -1, '第二次点击');
      sortBtn().click(); eq(state().sort.dir, 0, '第三次点击');
    });

    await test('分段控件的单选按钮可以聚焦（键盘可操作的前提）', () => {
      const radio = document.querySelector('.seg input[value="badge"]');
      radio.focus();
      eq(document.activeElement, radio, '单选按钮应能获得焦点');
    });

    await test('搜索：停顿后才重绘，清空按钮和清空输入均可恢复', async () => {
      load('[{"n":"apple"},{"n":"banana"},{"n":"cherry"}]');
      eq($('btnSearchClear').hidden, true, '空搜索时隐藏清空按钮');
      // 搜索词是立刻写进状态的，防抖延后的是重绘——所以看的是表格行数
      $('searchInput').value = 'an'; input($('searchInput'));
      eq($('btnSearchClear').hidden, false, '输入后显示清空按钮');
      eq(rowsShown(), 3, '输入当下表格还不该变');
      await sleep(250);
      eq(rowsShown(), 1, '停顿后应过滤');
      ok($('tableStats').textContent.includes('过滤出 1 / 3'), '页脚应显示过滤结果');
      $('btnSearchClear').click();
      eq($('searchInput').value, '', '点击清空按钮应清除搜索词');
      eq($('btnSearchClear').hidden, true, '清空后隐藏清空按钮');
      eq(rowsShown(), 3, '清空后应立即恢复');
    });

    await test('编辑 JSON 时只更新编辑器页脚，沿用已渲染的旧表', () => {
      load('[{"n":"apple"},{"n":"banana"}]');
      let reads = 0;
      state().colFilters.n = { get contains() { reads++; return 'banana'; }, off: new Set() };
      JT.table.refresh();
      $('autoConvert').click();
      try {
        reads = 0;
        $('jsonInput').value = '[1,2,3]'; input($('jsonInput'));
        eq(reads, 0, '输入不会重新读取旧表筛选条件');
        eq(rowsShown(), 1, '保留旧表已过滤行');
        ok($('tableStats').textContent.includes('过滤出 1 / 2'), '保留旧表页脚');
        eq($('charCount').textContent, '7 字符', '字符计数即时刷新');
      } finally {
        $('autoConvert').click();
      }
    });

    await test('分隔条：横向拖动改变编辑区宽度并记住，双击复位', async () => {
      const divider = $('divider'), main = $('main'), ta = $('jsonInput');
      const at = pct => main.getBoundingClientRect().left + main.clientWidth * pct;
      load(JSON.stringify(Array.from({ length: 60 }, (_, i) => ({ id: i, text: 'line_' + i })), null, 2));
      ta.scrollTop = 300;
      ta.dispatchEvent(new Event('scroll'));
      const beforeTransform = $('gutterInner').style.transform;
      ok(beforeTransform && beforeTransform !== 'translateY(0px)', '滚动后行号层应已偏移');
      divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      eq($('paneSource').style.width, '32%', '初始宽度');
      pointer(divider, 'pointerdown', at(0.32));
      pointer(divider, 'pointermove', at(0.47));
      await new Promise(r => requestAnimationFrame(r));
      eq($('gutterInner').style.transform, beforeTransform, '拖动中编辑区不应跳回顶部');
      pointer(divider, 'pointerup', at(0.47));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      ok(Math.abs(ta.scrollTop - 300) < 5, '松开后编辑区滚动位置应保持不变，实际 ' + ta.scrollTop);
      const width = parseFloat($('paneSource').style.width);
      ok(Math.abs(width - 47) < 1.5, '拖动后宽度应约为 47%，实际 ' + width);
      eq(parseFloat(localStorage.getItem('jt-editor-width')), width, '应记住宽度');
      divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      eq($('paneSource').style.width, '32%', '双击应复位');
      keydown(divider, 'ArrowRight');
      eq($('paneSource').style.width, '36%', '可用键盘调整宽度');
      divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });

    await test('帮助：Tab 双向限制在弹窗内，Esc 关闭并归还焦点', () => {
      $('btnHelp').focus();   // 真实的点击会让按钮获得焦点；程序的 .click() 不会，所以先聚焦
      $('btnHelp').click();
      eq($('helpModal').hidden, false, '应打开');
      eq(document.activeElement, document.querySelector('#helpModal .modal'), '焦点应在弹窗上');
      keydown(document.activeElement, 'Tab');
      eq(document.activeElement, $('btnHelpClose'), 'Tab 聚焦关闭按钮');
      for (const shiftKey of [false, true]) {
        eq(keydown(document.activeElement, 'Tab', { shiftKey }), false, '焦点到边界时拦截默认 Tab');
        eq(document.activeElement, $('btnHelpClose'), '单个控件时双向循环在关闭按钮');
      }
      keydown(document, 'Escape');
      eq($('helpModal').hidden, true, 'Esc 应关闭');
      eq(document.activeElement, $('btnHelp'), '焦点应还给「帮助」按钮');
    });

    await test('编辑器折叠：收起 / 展开', () => {
      $('btnSample').click();
      $('btnFoldAll').click();
      ok($('jsonEditor').classList.contains('is-folded'), '应收起');
      $('btnUnfoldAll').click();
      ok(!$('jsonEditor').classList.contains('is-folded'), '应展开');
    });

    await test('折叠态滚动后点击高亮展开，重置高亮层自身的滚动', () => {
      const hl = $('hl');
      load(['[', '  [', '    1', '  ],', ...Array(100).fill('  2,'), '  "' + 'x'.repeat(800) + '"', ']'].join('\n'));
      document.querySelector('[data-fold-line="1"]').click();
      eq($('btnUnfoldAll').textContent, '展开后编辑', '明确给出编辑入口');
      eq($('foldedBanner').hidden, false, '折叠态显示只读提示条');
      hl.scrollTop = 500;
      hl.scrollLeft = 60;
      ok(hl.scrollTop > 0 && hl.scrollLeft > 0, '折叠视图可纵横滚动');
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(hl.querySelector('.j-num'));
      selection.removeAllRanges();
      selection.addRange(range);
      try {
        const selected = selection.toString();
        ok(selected, '高亮区内应有待复制的文本');
        hl.click();
        ok($('jsonEditor').classList.contains('is-folded'), '有文本选区时点击保持折叠');
        eq(selection.toString(), selected, '点击后保留待复制文本');
      } finally {
        selection.removeAllRanges();
      }
      hl.click();
      ok(!$('jsonEditor').classList.contains('is-folded'), '清空选区后点击高亮区应展开');
      eq($('foldedBanner').hidden, true, '展开后隐藏提示条');
      eq(hl.scrollTop, 0, '重置高亮层纵向滚动');
      eq(hl.scrollLeft, 0, '重置高亮层横向滚动');
      eq(document.activeElement, $('jsonInput'), '展开后可直接继续编辑');
    });

    await test('约 70 KB 的长行带末尾换行时进入纯文本模式', async () => {
      load('[1]');
      $('jsonInput').value = JSON.stringify({ x: 'x'.repeat(70000) }) + '\n';
      input($('jsonInput'));
      ok($('statusText').textContent.startsWith('正在解析'), '带换行的超长行也走大文档防抖');
      for (let i = 0; i < 40 && !$('jsonEditor').classList.contains('is-plain'); i++) await sleep(25);
      ok($('jsonEditor').classList.contains('is-plain'), '保留结尾换行时仍应降级');
      eq($('hlCode').childElementCount, 0, '纯文本模式不构建高亮行');
      for (const id of ['btnFoldAll', 'btnUnfoldAll']) {
        ok($(id).disabled, '大文档模式禁用折叠按钮');
        eq($(id).title, '大文档模式不支持折叠', '说明禁用原因');
      }
      load('[1]');
      ok(!$('btnFoldAll').disabled && !$('btnUnfoldAll').disabled, '恢复普通模式的折叠按钮');
    });

    await test('虚拟编辑器跳到错误时立即绘制目标行', () => {
      const ta = $('jsonInput');
      load('[\n' + ' \n'.repeat(65000) + '{"bad":1,}\n]');
      eq(state().errorLine, 65002, '此语法错误带有可定位的字符位置');
      ta.scrollTop = 0;
      JT.editor.refreshHighlight(true);
      eq(document.querySelector('#gutterInner .err'), null, '出错行当前在窗口外');
      $('status').click();
      eq(document.querySelector('#gutterInner .err .line-num')?.textContent, String(state().errorLine), '同步显示目标行');
      eq(ta.selectionStart, state().errorPos, '同步定位到目标字符');
    });

    await test('长文档的行号完整显示，并与滚动后的输入内容对齐', async () => {
      const ta = $('jsonInput'), gutter = $('gutter'), hl = $('hl');
      load('[1]');
      const compactWidth = gutter.getBoundingClientRect().width;
      let previousWidth = compactWidth;
      for (const lineCount of [1005, 5955, 10005, 100005]) {
        const value = lineCount === 1005 ? '1' : '"abcdefghijklmnopqr"';
        const middle = lineCount === 100005 ? ' ' : '  ' + value + ',';
        load(['[', ...Array(lineCount - 3).fill(middle), '  "' + 'x'.repeat(800) + '"', ']'].join('\n'));
        await document.fonts.ready;
        ta.scrollLeft = 60;
        ta.scrollTop = ta.scrollHeight;
        await sleep(80);

        const number = gutter.querySelector('.gutter-line:last-child .line-num');
        eq(number?.textContent, String(lineCount), '滚动到末行');
        const digits = document.createRange();
        digits.selectNodeContents(number);
        const gutterRect = gutter.getBoundingClientRect();
        ok(gutterRect.right - digits.getBoundingClientRect().right >= 4, '行号右侧应有留白，数字不被裁切');
        ok(gutterRect.width >= previousWidth, '行号栏宽度随位数增加');
        previousWidth = gutterRect.width;
        const inputStyle = getComputedStyle(ta);
        eq(inputStyle.paddingLeft, getComputedStyle(hl).paddingLeft, '输入框与高亮层使用相同缩进');
        ok(ta.getBoundingClientRect().left + parseFloat(inputStyle.paddingLeft) > gutterRect.right, '文本起点在行号栏右侧');
        const lastCode = $('hlCode').lastElementChild;
        const lineY = ta.getBoundingClientRect().top + parseFloat(inputStyle.paddingTop)
          + (lineCount - 1) * parseFloat(inputStyle.lineHeight) - ta.scrollTop;
        const lineX = ta.getBoundingClientRect().left + parseFloat(inputStyle.paddingLeft) - ta.scrollLeft;
        const codeRect = lastCode.getBoundingClientRect();
        ok(Math.abs(codeRect.left - lineX) < 1, '高亮随输入框横向滚动');
        ok(Math.abs(codeRect.top - lineY) < 1, '高亮末行与输入框对齐');
        ok(Math.abs(number.parentElement.getBoundingClientRect().top - lineY) < 1, '行号与输入框末行对齐');
        if (lineCount >= 10005) {
          ok(gutter.querySelectorAll('.gutter-line').length < 100, '行号只渲染可见窗口');
          ok($('hlCode').offsetHeight < ta.clientHeight + 500, '高亮层没有撑到文档总高度');
          ok($('gutterInner').offsetHeight < ta.clientHeight + 500, '行号栏没有撑到文档总高度');
          eq(document.querySelector('#hlCode [style*="height"], #gutterInner [style*="height"]'), null, '无顶部占位行');
        }
      }
      ok(previousWidth > compactWidth, '五位数文档应使用更宽的行号栏');
      load('[1]');
      eq(gutter.getBoundingClientRect().width, compactWidth, '切回短文档恢复紧凑宽度');
    });

    await test('大表只渲染可视窗口', () => {
      load(JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ id: i, name: 'n' + i }))));
      eq(state().rows.length, 400, '记录数');
      ok($('grid').tBodies[0].rows.length < 100, '表格行应远少于记录数，实际 ' + $('grid').tBodies[0].rows.length);
      const samples = [];
      JT.table.virtualColumns(['name'], 3000, i => { samples.push(i); return 'x'; });
      eq(samples.length, 400, '大表单列最多评估 400 行');
      eq(samples.slice(0, 200).join(','), Array.from({ length: 200 }, (_, i) => i).join(','), '保留前 200 行样本');
      eq(samples.at(-1), 2999, '剩余区间采样覆盖末行');
    });

    await test('虚拟表格滚动时列宽稳定，复制仍对应原来的选区', async () => {
      inMode('layered');
      const wrap = $('tableWrap');
      load(JSON.stringify(Array.from({ length: 350 }, (_, i) => ({
        id: i, name: i < 50 ? 'w'.repeat(43) : 'x',
      }))));
      wrap.scrollTop = 0;
      await sleep(50);
      const width = () => document.querySelector('#grid th[data-col="name"]').offsetWidth;
      const initialWidth = width();
      const td = document.querySelector('#grid tr[data-row="3"] td[data-copy]');
      selectCell(td);
      mockClipboard();
      wrap.scrollTop = 6500;
      await sleep(100);
      eq(document.querySelector('#grid tr[data-row="3"]'), null, '选中行已滚出窗口');
      eq(width(), initialWidth, '纵向滚动不改列宽');
      eq(copySelection(), '3', '复制仍返回选中行的数据');
      wrap.scrollTop = 0;
      await sleep(100);
      eq(document.querySelector('#grid td.cell-sel').dataset.copy, '3', '滚回时恢复选区高亮');
      JT.selection.clearSelection();
    });

    await test('宽表双向滚动后表头和单元格对齐，选区仍对应原始列', async () => {
      inMode('layered');
      const wrap = $('tableWrap'), grid = $('grid'), rowCount = 320, colCount = 80;
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const value = (r, c) => `R${r}-C${c}`;
      load(JSON.stringify(Array.from({ length: rowCount }, (_, r) => Object.fromEntries(
        Array.from({ length: colCount }, (_, c) => [`field_${c}`, value(r, c)])))));
      wrap.scrollTop = wrap.scrollLeft = 0;
      await frame();
      eq(grid.querySelectorAll('th[data-col]').length, colCount, '保留所有表头');
      ok(grid.querySelector('tr[data-row="0"]').cells.length < colCount / 2, '只创建窗口内的单元格');
      wrap.scrollLeft = wrap.scrollWidth;
      wrap.scrollTop = wrap.scrollHeight;
      await frame();
      await frame();
      const cell = grid.querySelector(`tr[data-row="${rowCount - 1}"] td[data-copy]:last-child`);
      const header = grid.querySelector(`th[data-col="field_${colCount - 1}"]`);
      eq(cell?.textContent, value(rowCount - 1, colCount - 1), '右下角显示正确记录');
      ok(Math.abs(cell.getBoundingClientRect().left - header.getBoundingClientRect().left) < 1, '末列与表头对齐');
      ok(cell.getBoundingClientRect().bottom <= wrap.getBoundingClientRect().bottom + 1, '末行进入可见区域');
      ok(wrap.scrollHeight - wrap.clientHeight - wrap.scrollTop <= 1, '同时改变列窗口时滚动位置保持在表底');
      eq(JT.table.getCellCopyText(cell), value(rowCount - 1, colCount - 1), '单元格复制使用原始列索引');
      mockClipboard();
      selectCell(cell);
      wrap.scrollLeft = 0;
      await frame();
      eq(copySelection(), value(rowCount - 1, colCount - 1), '列滚出窗口后仍能复制原选区');
      JT.selection.clearSelection();
    });

    await test('长文本滚入虚拟窗口时只绘制预览，仍能复制完整内容', async () => {
      inMode('layered');
      const wrap = $('tableWrap'), grid = $('grid'), raw = '<内容>'.repeat(30000) + '末尾';
      load(JSON.stringify(Array.from({ length: 450 }, (_, i) => ({ id: i, text: i === 300 ? raw : '普通文本', tags: ['A', 'B'] }))));
      const rowH = parseFloat(getComputedStyle(grid).getPropertyValue('--row-h')) || 38;
      wrap.scrollTop = 300 * rowH;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const preview = grid.querySelector('tr[data-row="300"] .celltext');
      ok(preview?.textContent.endsWith('…') && preview.title.length < 1500, 'DOM 中的长文本与提示都限制长度');
      eq(JT.table.getCellCopyText(preview.closest('td')), raw, '复制从原始数据取完整内容');
      const row = preview.closest('tr');
      eq(row.getBoundingClientRect().height, parseFloat(getComputedStyle(grid).getPropertyValue('--row-h')), '含标签的真实行高与虚拟行高一致');
    });

    await test('万项行内子表按主滚动容器绘制，复制和嵌套徽标保留原始值', async () => {
      inMode('badge');
      const values = Array.from({ length: 10001 }, (_, i) => i);
      values[0] = 'a\rb\r\nc\n\t"d"';
      values[10000] = ['末行'];
      load(JSON.stringify([{ list: values }]));
      document.querySelector('#grid .badge').click();
      const body = $('tableWrap'), table = body.querySelector('table.sub');
      ok(JT.table.windowedTable(table), '子表数组启用窗口化');
      ok(table.tBodies[0].rows.length < 100, '首屏只生成可见窗口的行');
      mockClipboard();
      selectCell(table.querySelector('tr[data-row="0"] td[data-copy]'));
      body.scrollTop = body.scrollHeight;
      for (let i = 0; i < 20 && !table.querySelector('tr[data-row="10000"]'); i++) await sleep(20);
      eq(table.querySelector('tr[data-row="0"]'), null, '首行已滚出窗口');
      eq(copySelection(), '"a\rb\r\nc\n\t""d"""', '复制窗口外的选中字段并正确转义');
      table.querySelector('.th-filter').click();
      const q = document.querySelector('.popover .filter-q');
      q.value = '9999'; input(q);
      document.querySelector('.popover .filter-list input').click();
      const filtered = body.querySelector('table.sub');
      eq(JT.table.windowedTable(filtered)?.count, 10000, '排除一项后仍按窗口渲染');
      eq(JT.table.windowedTable(table), null, '重建子表时注销旧窗口');
      ok(body.scrollTop > 100000, '筛选后保留深处的滚动位置');
      const last = filtered.querySelector('tr[data-row="9999"]');
      ok(last, '筛选完成当下已经渲染末行');
      const rowRect = last.getBoundingClientRect(), viewport = body.getBoundingClientRect();
      ok(rowRect.bottom > viewport.top && rowRect.top < viewport.bottom, '当前视口已显示真实数据行');

      const contains = document.querySelector('.popover .filter-contains');
      contains.value = '末行'; input(contains);
      eq(JT.table.windowedTable(filtered), null, '切换到小结果集时注销旧窗口');
      eq(JT.selection.selState.table, null, '重建时释放旧选区');
      eq(body.querySelector('table.sub tbody tr').cells[0].textContent, '1', '筛选后显示序号从一开始');
      contains.value = ''; input(contains);
      const rebuilt = body.querySelector('table.sub');
      ok(JT.table.windowedTable(rebuilt), '恢复大结果集后再次窗口化');
      document.querySelector('.popover .pclose').click();
      document.querySelector('#grid .badge').click();
      eq(popovers().length, 0, '关闭父子表时同时关闭筛选面板');
      eq(JT.table.windowedTable(rebuilt), null, '关闭时注销窗口');
    });

    await test('全空列与零行结果均不标为数字列', () => {
      load('[{"n":null,"i":1},{"i":null},{}]');
      ok(!document.querySelector('#grid th[data-col="n"]').classList.contains('num-cell'), '全空列头不右对齐');
      ok(!document.querySelector('#grid tr[data-row="0"] td:nth-child(2)').classList.contains('num-cell'), '空值单元格不右对齐');
      ok(document.querySelector('#grid th[data-col="i"]').classList.contains('num-cell'), '数字与空值混合仍为数字列');
      document.querySelector('#grid [data-filter-col="i"]').click();
      const contains = document.querySelector('.popover .filter-contains');
      contains.value = '无匹配记录'; input(contains);
      eq(rowsShown(), 0, '筛选后应为零行');
      eq(document.querySelectorAll('#grid th.num-cell').length, 0, '零行条件下所有列均不标为数字列');
      $('btnClearFilter').click();
    });

    await test('短数组显示为标签，点图标才展开成子表格', () => {
      inMode('layered');
      load('[{"n":1,"标签":["FBA","加急"]},{"n":2,"标签":[]}]');
      eq([...document.querySelectorAll('#grid .chip')].map(x => x.textContent).join(','), 'FBA,加急', '标签');
      eq(document.querySelectorAll('#grid .subsec').length, 0, '短数组默认不占子表格');
      const toggle = document.querySelector('#grid .sub-toggle[data-chips="1"]');
      eq(toggle.closest('td').cellIndex, 2, '短数组的按钮与列头对齐');
      eq(toggle.getAttribute('aria-expanded'), 'false', '开关初始为收起');
      toggle.click();
      eq(document.querySelectorAll('#grid .subsec').length, 1, '点图标后应展开');
      eq(document.activeElement.classList.contains('sub-toggle'), true, '重绘后焦点应还在开关上');
      eq(document.activeElement.getAttribute('aria-expanded'), 'true', '开关应为展开');
      document.querySelector('#grid .sub-toggle[data-chips="1"]').click();
      eq(document.querySelectorAll('#grid .subsec').length, 0, '再点应收起');
      eq(document.querySelector('#grid .subhint').textContent, '0 条', '空数组只留提示');
      eq(document.querySelectorAll('#grid tr[data-row="1"] .sub-toggle').length, 0, '空数组没有开关');
    });

    await test('双击子表展开按钮不触发单元格复制', () => {
      load('[{"n":"普通值","list":[1]}]');
      mockClipboard();
      window.__copied = null;
      document.querySelector('#grid .sub-toggle').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      eq(window.__copied, null, '双击开关应跳过复制');
      document.querySelector('#grid td[data-copy]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      eq(window.__copied, '普通值', '普通单元格仍可双击复制');
    });

    await test('默认只展示第一层记录，可以逐行逐层展开和收起', () => {
      load('[{"c1":"aaaaaaaaaaaa","c2":"bbbbbbbbbbbb","c3":"cccccccccccc","c4":"dddddddddddd","c5":"eeeeeeeeeeee","c6":"ffffffffffff","订单":[{"单号":"a","明细":[{"sku":"A"}]}]},{"订单":[{"单号":"b"}]}]');
      eq(rowsShown(), 2, '初次转换只显示两条主表记录');
      eq(document.querySelectorAll('#grid .subsec').length, 0, '所有子表初始收起');
      const wrap = $('tableWrap');
      wrap.scrollLeft = wrap.scrollWidth;
      const toggle = () => document.querySelector('#grid > tbody > tr.rec .sub-toggle');
      eq(toggle().closest('td').cellIndex, 7, '对象数组的按钮与列头对齐');
      eq(toggle().getAttribute('aria-expanded'), 'false', '第一行展开按钮初始收起');
      toggle().click();
      eq(document.querySelectorAll('#grid .subsec').length, 1, '只展开当前行的一层');
      eq(wrap.scrollLeft, 0, '展开子表后横向滚动条回到最左侧');
      const nested = document.querySelector('#grid .subsec .sub-toggle');
      eq(nested.getAttribute('aria-expanded'), 'false', '下一级仍收起');
      nested.click();
      eq(document.querySelectorAll('#grid .subsec').length, 2, '可以继续展开下一级');
      toggle().click();
      eq(document.querySelectorAll('#grid .subsec').length, 0, '收起当前行的子表');
    });

    await test('大表初始按窗口渲染，筛选子表不展开其他行', () => {
      const N = 300;
      load(JSON.stringify(Array.from({ length: N }, (_, i) => ({ id: i, items: [{ a: i % 2, b: 'x' }] }))));
      eq(document.querySelectorAll('#grid .subsec').length, 0, '不应渲染子表格');
      ok($('grid').hasAttribute('data-tw'), '主表应窗口化');
      ok($('grid').tBodies[0].rows.length < 100, '窗口化后只渲染可视行，实际 ' + $('grid').tBodies[0].rows.length + ' 行');
      document.querySelector('#grid .sub-toggle').click();
      eq(document.querySelectorAll('#grid .subsec').length, 1, '只展开了点的那一行');
      document.querySelector('#grid .subsec .th-filter').click();
      const cb = document.querySelector('.popover .filter-list input');
      cb.checked = false; change(cb);
      eq(document.querySelectorAll('#grid .subsec').length, 1, '筛选后仍只展开当前行');
      eq(document.querySelectorAll('#grid .subsec .sub-empty').length, 1, '当前子表显示筛选结果');
      $('btnClearFilter').click();
      eq(document.querySelectorAll('#grid .subsec').length, 1, '清除筛选后回到只有手动展开的那一行');
      $('btnCols').click();
      const itemsColumn = [...document.querySelectorAll('.popover .menu-item')].find(el => el.textContent === 'items').querySelector('input');
      itemsColumn.click();
      ok($('grid').hasAttribute('data-tw'), '隐藏已展开的子表列后回到窗口渲染');
      ok($('grid').tBodies[0].rows.length < 100, '隐藏子表列后不会生成整张表');
      itemsColumn.click();
      eq(document.querySelectorAll('#grid .subsec').length, 1, '恢复显示列后保留子表展开状态');
      $('btnCols').click();
    });

    await test('表头：有嵌套列才有分组行，顶层那一组不写"顶层字段"', () => {
      load('[{"a":1,"b":2}]');
      eq(document.querySelectorAll('#grid > thead tr').length, 1, '全是顶层列时只有字段名一行');
      eq($('grid').classList.contains('grouped'), false, '不应带 grouped');
      load('[{"a":1,"d":3,"b":{"c":2}}]');
      eq(document.querySelectorAll('#grid > thead tr').length, 2, '有嵌套列时才有分组行');
      eq($('grid').classList.contains('grouped'), true, '应带 grouped（字段名的吸顶位置跟着变）');
      const cells = [...document.querySelectorAll('#grid > thead .path-row th')].slice(1).map(th => th.textContent + ':' + th.colSpan);
      eq(cells.join(' | '), ':2 | b:1', '分组行：顶层两列合并留空，嵌套列标出层级');
      ok(!$('grid').textContent.includes('顶层字段'), '界面上不应出现"顶层字段"');
    });

    await test('分组展开时斑马纹按记录交替，子表行跟着所属记录', () => {
      load('[{"n":1,"a":"x","list":[{"v":1}]},{"n":2,"a":"y","list":[{"v":2}]},{"n":3,"a":"z","list":[]}]');
      document.querySelector('#grid tr[data-row="0"] .sub-toggle').click();
      document.querySelector('#grid tr[data-row="1"] .sub-toggle').click();
      eq(document.querySelectorAll('#grid > tbody > tr.rec.odd').length, 1, '第 2 条记录是奇数序');
      eq(document.querySelectorAll('#grid > tbody > tr.rec:not(.odd)').length, 2, '第 1、3 条记录');
      eq(document.querySelectorAll('#grid > tbody > tr.layer-tr.odd').length, 1, '第 2 条记录的子表行跟着上底色');
      eq(document.querySelectorAll('#grid > tbody > tr.layer-tr:not(.odd)').length, 1, '第 1 条记录的子表行');
    });

    await test('「导出」菜单：六个动作，再点一次关闭，复制的内容跟随当前视图', () => {
      mockClipboard();
      window.__copied = null;
      load('[{"n":"甲","v":1},{"n":"乙","v":2}]');
      $('btnExport').click();
      eq([...document.querySelectorAll('.popover [data-export]')].map(b => b.dataset.export).join(','), 'xlsx,settings,tsv,md,csv,json', '六个导出动作');
      document.querySelector('.popover [data-export="tsv"]').click();
      eq(window.__copied, 'n\tv\n甲\t1\n乙\t2', '复制 TSV');
      eq(popovers().length, 0, '选完菜单应关闭');
      $('btnExport').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      $('btnExport').click();
      eq(popovers().length, 1, '再次点击应打开');
      $('btnExport').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      $('btnExport').click();
      eq(popovers().length, 0, '再点一次应关闭');
      $('btnClear').click();
      $('btnExport').click();
      eq(popovers().length, 0, '没有数据时不打开菜单');
      ok($('toast').textContent.includes('暂无数据'), '应提示没有数据');
    });

    await test('普通框选和剪贴板回退保留 TSV 的原始换行', () => {
      const raw = 'a\rb\r\nc\n\t"d"';
      const expected = '"a\rb\r\nc\n\t""d"""';
      load(JSON.stringify([{ '列\t名': raw }]));
      mockClipboard();
      selectCell(document.querySelector('#grid td[data-copy]'));
      eq(copySelection(), expected, '框选对换行、制表符和引号正确转义');
      $('btnExport').click();
      document.querySelector('.popover [data-export="tsv"]').click();
      eq(window.__copied, '"列\t名"\n' + expected, '导出表头和数据字段均转义');

      const original = document.execCommand;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      try {
        let written;
        document.execCommand = command => {
          const data = new DataTransfer();
          const event = new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true });
          document.activeElement.dispatchEvent(event);
          if (command === 'copy' && event.defaultPrevented) written = data.getData('text/plain');
          return event.defaultPrevented;
        };
        JT.ui.copyText(expected);
        eq(written, expected, '回退路径仍传递原始换行');
      } finally {
        document.execCommand = original;
        mockClipboard();
        JT.selection.clearSelection();
      }
    });

    await test('拖入文件时跨子元素保留提示，读取失败有反馈', () => {
      const pane = $('paneSource');
      const drag = (type, options) => pane.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, ...options }));
      drag('dragover');
      drag('dragleave', { relatedTarget: $('jsonInput') });
      ok(pane.classList.contains('dragover'), '移到面板子元素不清除样式');
      drag('dragleave', { relatedTarget: $('tableWrap') });
      ok(!pane.classList.contains('dragover'), '离开面板才清除样式');
      const original = window.FileReader;
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['[]'], 'unreadable.json'));
      try {
        window.FileReader = class { readAsText() { this.onerror(); } };
        drag('drop', { dataTransfer });
        eq($('toast').textContent, '无法读取 unreadable.json', '读文件失败提示文件名');
      } finally {
        window.FileReader = original;
      }
    });

    await test('主题按钮切换亮暗，图标跟着换', () => {
      const first = document.documentElement.dataset.theme;
      load('{"s":"x","n":2,"b":true,"c":false,"d":null}');
      const colors = theme => {
        const expected = theme === 'dark'
          ? ['122, 168, 255', '118, 128, 153', '103, 216, 232', '92, 224, 160', '255, 178, 107']
          : ['37, 99, 235', '107, 114, 128', '14, 116, 144', '21, 128, 61', '217, 93, 11'];
        for (const [name, i] of Object.entries({ key: 0, q: 1, punct: 1, colon: 2, str: 3, num: 4, true: 4, false: 4, null: 4 })) {
          eq(getComputedStyle(document.querySelector('#hlCode .j-' + name)).color, `rgb(${expected[i]})`, '保留语法颜色 ' + name);
        }
      };
      colors(first);
      $('btnTheme').click();
      eq(document.documentElement.dataset.theme, first === 'dark' ? 'light' : 'dark', '主题应切换');
      eq(localStorage.getItem('jt-theme-v2'), document.documentElement.dataset.theme, '保存用户选中的 V2 主题');
      eq($('themeIcon').getAttribute('href'), first === 'dark' ? '#i-moon' : '#i-sun', '图标应指向另一种主题');
      colors(document.documentElement.dataset.theme);
      $('btnTheme').click();
      eq(document.documentElement.dataset.theme, first, '再点一次切回去');
    });

    await test('语义单元格与徽标类型区分（bool 药丸、对象/数组徽标）', () => {
      inMode('badge');
      load('[{"t":true,"f":false,"z":null,"o":{"a":1},"arr":[1,2]}]');
      eq(document.querySelector('#grid span.bool-true')?.textContent, 'true', 'true 渲染为语义药丸');
      eq(document.querySelector('#grid span.bool-false')?.textContent, 'false', 'false 渲染为语义药丸');
      eq(document.querySelector('#grid span.null')?.textContent, 'null', 'null 渲染为语义标签');
      const objBadge = document.querySelector('#grid button.badge.is-obj');
      const arrBadge = document.querySelector('#grid button.badge.is-arr');
      ok(objBadge && arrBadge, '对象和数组分别带 is-obj / is-arr 徽标类');
      ok(getComputedStyle(objBadge).color !== getComputedStyle(arrBadge).color, '对象与数组徽标使用不同语义色');
      inMode('layered');
    });

    await test('左右布局对齐，编辑区可收起和展开', () => {
      const ph = document.querySelector('.pane-head').getBoundingClientRect().height;
      const tt = document.querySelector('.table-toolbar').getBoundingClientRect().height;
      ok(Math.abs(ph - tt) < 0.5, `两处主标题栏高度一致（实际 ${ph} vs ${tt}）`);
      const btn = $('btnExpandPane');
      const source = $('paneSource').getBoundingClientRect(), result = document.querySelector('.pane-result').getBoundingClientRect();
      ok(source.right < result.left && source.height === result.height, '输入区位于表格左侧，两者等高');
      eq(btn.getAttribute('aria-expanded'), 'true', '编辑区初始展开');
      btn.click();
      eq(btn.getAttribute('aria-expanded'), 'false', '折叠状态读屏可识别');
      eq($('expandIcon').getAttribute('href'), '#i-chevron', '提示可以展开');
      eq($('jsonEditor').getBoundingClientRect().height, 0, '折叠时隐藏编辑器');
      ok(btn.getBoundingClientRect().height > 0, '折叠后仍可操作展开按钮');
      btn.click();
      eq(btn.getAttribute('aria-expanded'), 'true', '再次点击展开编辑区');
      eq($('expandIcon').getAttribute('href'), '#i-chevron-up', '提示可以收起');
      ok($('jsonEditor').getBoundingClientRect().height > 0, '恢复显示编辑器');
    });

    await test('大文档防抖等待期间保留旧表，直解完成与解析失败均保留正确状态', async () => {
      load('[{"id":"上一次"}]');
      const N = 4000;
      const bigText = JSON.stringify(Array.from({ length: N }, (_, i) => ({ id: i, name: 'name-' + i, value: i * 1.5, flag: i % 2 === 0, tag: 't' + (i % 7) })));
      $('jsonInput').value = bigText;
      input($('jsonInput'));
      ok($('statusText').textContent.startsWith('正在解析'), '大文档输入应显示正在解析');
      eq(state().rows[0].id, '上一次', '防抖解析前保留旧表');
      for (let i = 0; i < 60 && state().rows.length !== N; i++) await sleep(25);
      eq(state().rows.length, N, '大文档解析后的记录数');
      eq(state().columns.length, 5, '列数');
      load('{"bad":"' + 'x'.repeat(251000) + '",}');
      ok(state().error?.startsWith('JSON 解析失败'), '应显示 JSON 解析错误');
      eq(state().rows.length, N, '大文档解析失败应保留旧表');
    });

    await test('识别分页列表，展开明细后定位、搜索和切换数据源', () => {
      inMode('layered');
      load('{"code":200,"request-id":"R1","data":{"total":2,"list":[{"id":"P1","tags":["t1"],"items":[{"sku":"A"},{"sku":"B"}]},{"id":"P2","tags":[],"items":[]}]}}');
      eq($('sourceSelect').selectedOptions[0].textContent, '$.data.list · 2 条', '识别列表');
      eq(rowsShown(), 2, '业务记录直接作为主表');
      $('btnOuter').click();
      ok($('outerFields').textContent.includes('total = 2'), '可查看分页信息');
      ok($('outerFields').textContent.includes('["request-id"] = R1'), '含特殊字符的外层字段名保持完整');
      JT.exporter.run('settings');
      eq($('detailField').value, 'items', 'Excel 明细导出默认优先选择对象数组列');
      $('cancelExcel').click();
      $('expandRows').value = 'col:items'; change($('expandRows'));
      eq(document.querySelectorAll('#grid .subsec').length, 1, '按列展开非空子表');
      $('expandRows').value = 'close'; change($('expandRows'));
      eq(document.querySelectorAll('#grid .subsec').length, 0, '全部收起');
      inMode('flatten');
      eq(rowsShown(), 3, '两条明细加一条空数组');
      document.querySelector('#grid tr[data-row="1"] td:last-child').click();
      eq(document.querySelector('#hl .j-source').textContent, '"B"', '子记录精确定位');
      $('keepEmpty').click(); eq(rowsShown(), 2, '可跳过空数组'); $('keepEmpty').click();
      inMode('layered');
      $('sourceSelect').value = '0'; change($('sourceSelect'));
      eq(rowsShown(), 1, '切回根对象');
      eq($('grid').querySelector('td[data-copy]').textContent, '200', '根对象显示接口字段');
    });

    await test('离线导出 Excel，保留长编号、筛选顺序并支持取消', async () => {
      load('{"data":[{"id":9007199254740993,"code":"0012"},{"id":2,"code":"0023"}]}');
      const click = HTMLAnchorElement.prototype.click;
      let saved = null;
      try {
        HTMLAnchorElement.prototype.click = function () { saved = fetch(this.href).then(r => r.arrayBuffer()); };
        $('btnExport').click();
        document.querySelector('[data-export="xlsx"]').click();
        for (let i = 0; i < 160 && !saved && $('excelDialog').open; i++) await sleep(50);
        ok(saved, '生成 xlsx 文件 ' + $('estimate').textContent);
        const data = new Uint8Array(await saved);
        eq(data[0], 80, 'ZIP 文件头 P'); eq(data[1], 75, 'ZIP 文件头 K');
        JT.loadExcelJS();
        const wb = new window.ExcelJS.Workbook();
        await wb.xlsx.load(data);
        const sheet = wb.worksheets[0];
        eq(sheet.getCell('A1').value, 'id', '第一行直接是业务表头');
        eq(sheet.getCell('A2').value, '9007199254740993', '长整数作为文本');
        eq(sheet.getCell('B2').value, '0012', '保留前导零');
        eq(sheet.getCell('A3').value, 2, '普通数字仍是数值');
        saved = null;
        JT.exporter.run('settings'); $('saveExcel').click(); $('cancelExcel').click();
        await sleep(80); eq(saved, null, '取消后无文件下载');
      } finally {
        HTMLAnchorElement.prototype.click = click;
        if ($('excelDialog').open) $('cancelExcel').click();
      }
    });

    await test('「清空」回到空状态', () => {
      $('btnClear').click();
      eq(state().hasData, false, 'hasData');
      eq($('emptyState').hidden, false, '空状态应可见');
    });

    const failed = results.filter(r => r.startsWith('  FAIL  ')).length;
    const pass = failed === 0;
    const banner = document.createElement('pre');
    banner.id = 'smokeLog';
    banner.textContent = '冒烟测试 ' + (pass ? '全部通过' : failed + ' 项失败') + '（共 ' + results.length + ' 项）\n' + results.join('\n');
    banner.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;margin:0;padding:8px 12px;font:12px/1.5 monospace;' +
      'white-space:pre-wrap;max-height:45vh;overflow:auto;border-top:2px solid ' + (pass ? '#40a02b' : '#d20f39') + ';background:#11111b;color:#cdd6f4';
    document.body.appendChild(banner);
    document.documentElement.dataset.smoke = pass ? 'pass' : 'fail';
    document.title = 'SMOKE ' + (pass ? 'pass' : 'FAIL') + ' ' + (results.length - failed) + '/' + results.length;
  }

  window.addEventListener('load', () => setTimeout(run, 0));
})();
