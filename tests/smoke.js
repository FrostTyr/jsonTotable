/* 页面内冒烟测试：检查"接线"层面的行为——按钮是否真的触发转换、浮层能否打开、出错时表格是否保留……
   这些是 tests/core.test.cjs 的纯函数单元测试盖不到的。

   运行（零依赖，走 file://，和双击打开 index.html 是同一种情形；另附几项真实按键 / 鼠标的检查）：
     node tests/smoke.cjs
   或用浏览器打开 index.html?smoke=1，结果直接显示在页面顶部。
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
  const keydown = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const pointer = (el, type, x) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 300 }));
  const load = text => { $('jsonInput').value = text; JT.store.requestConvert(text); };
  const state = () => JT.store.state;
  const popovers = () => JT.popover.popovers;
  const rowsShown = () => $('grid').tBodies[0].querySelectorAll('tr:not(.tw-gap)').length;
  const inMode = m => {
    const radio = document.querySelector('.seg input[value="' + m + '"]');
    if (!radio.checked) radio.click();
    eq(state().mode, m, '切换视图');
  };

  async function test(name, fn) {
    try { await fn(); results.push('  ok    ' + name); }
    catch (e) { results.push('  FAIL  ' + name + '\n          ' + (e && e.message ? e.message : e)); }
  }

  async function run() {
    await test('初始：没有数据，显示空状态', () => {
      eq(state().hasData, false, 'hasData');
      eq($('emptyState').hidden, false, '空状态应可见');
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

    await test('关闭自动转换取消防抖任务和进行中的 Worker', async () => {
      load('[{"n":"原表"}]');
      $('jsonInput').value = '[{"n":"防抖任务"}]';
      input($('jsonInput'));
      $('autoConvert').click();
      await sleep(400);
      eq(state().rows[0].n, '原表', '关闭后旧定时器不应转换');
      const large = JSON.stringify([{ n: 'x'.repeat(250000) }]);
      $('jsonInput').value = large;
      $('autoConvert').click();
      ok($('statusText').textContent.startsWith('正在解析'), 'Worker 开始解析');
      $('autoConvert').click();
      await sleep(100);
      eq(state().rows[0].n, '原表', '关闭后旧 Worker 不应更新表格');
      ok($('status').classList.contains('ok'), '取消后恢复有效状态');
      $('jsonInput').value = '[{"n":"手动转换"}]';
      $('btnConvert').click();
      eq(state().rows[0].n, '手动转换', '仍可手动转换');
      $('autoConvert').click();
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
      $('status').click();
      eq($('jsonInput').selectionStart, $('jsonInput').value.lastIndexOf('}'), '光标应移到原文出错位置');
      eq(document.activeElement, $('jsonInput'), '焦点应在输入框');
      load('[{"a": 1}]');
      eq(state().error, null, '改正后错误应清除');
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
      eq(JT.store.buildTsv(JT.store.currentView()), 'n\ta.b\n1\t["y"]\n2\t["y","z"]', '导出应用同路径的子表筛选');
      document.querySelector('.popover .pclose').click();
      eq(popovers().length, 0, '关闭面板');
      $('btnClearFilter').click();
      eq(Object.keys(state().subFilters).length, 0, '清除筛选');
    });

    await test('紧凑视图的混合数组筛选与弹层数据一致', () => {
      inMode('badge');
      load('[{"items":[{"a":{"b":1}},{"a":{"b":2}},"标量"]}]');
      document.querySelector('#grid .badge').click();
      document.querySelector('.popover .th-filter').click();
      const choices = [...document.querySelectorAll('.filter-list label')];
      eq(choices.map(el => el.querySelector('.mono').textContent).join(','), '{"b":1},{"b":2},— 缺失', '候选值包含原始对象和缺失项');
      for (const choice of choices.slice(0, 2)) choice.querySelector('input').click();
      eq(document.querySelectorAll('.popover table tbody tr').length, 1, '只保留缺失项');
      eq(document.querySelector('.popover table tbody tr td:nth-child(2)').textContent, '标量', '缺失项仍在弹层内');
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

    await test('「列」菜单：再点一次关闭', () => {
      $('btnCols').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      $('btnCols').click();
      eq(popovers().length, 1, '第一次点击应打开');
      $('btnCols').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      $('btnCols').click();
      eq(popovers().length, 0, '再点一次应关闭');
    });

    await test('徽标：可聚焦，回车打开，弹层里的单元格可框选', () => {
      inMode('badge');
      load('[{"o": {"x": 1, "y": "s"}, "list": [1, 2]}]');
      const badge = document.querySelector('#grid .badge[data-path]');
      badge.focus();
      eq(document.activeElement, badge, '徽标应能获得焦点');
      keydown(badge, 'Enter');
      eq(popovers().length, 1, '回车应打开弹层');
      const td = document.querySelector('.popover td[data-copy]');
      ok(td, '弹层里的单元格应带 data-copy（可复制）');
      td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, cancelable: true }));
      eq(JT.selection.selState.active, true, '在弹层里按下应开始框选');
      ok(JT.selection.selState.table.closest('.popover'), '框选应发生在弹层的表格上');
      JT.selection.clearSelection();
      keydown(document, 'Escape');
      eq(popovers().length, 0, 'Esc 应关闭弹层');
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

    await test('搜索：停顿后才重绘，清空后恢复', async () => {
      load('[{"n":"apple"},{"n":"banana"},{"n":"cherry"}]');
      // 搜索词是立刻写进状态的，防抖延后的是重绘——所以看的是表格行数
      $('searchInput').value = 'an'; input($('searchInput'));
      eq(rowsShown(), 3, '输入当下表格还不该变');
      await sleep(250);
      eq(rowsShown(), 1, '停顿后应过滤');
      ok($('tableStats').textContent.includes('过滤出 1 / 3'), '页脚应显示过滤结果');
      $('searchInput').value = ''; input($('searchInput'));
      await sleep(250);
      eq(rowsShown(), 3, '清空后应恢复');
    });

    await test('分栏：拖动改变宽度并记住，双击复位', () => {
      const divider = $('divider'), main = $('main').getBoundingClientRect();
      const at = pct => main.left + main.width * pct;   // 坐标按实际布局算，不依赖窗口宽度
      divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      eq($('paneLeft').style.width, '36%', '初始宽度');
      pointer(divider, 'pointerdown', at(0.36));
      pointer(divider, 'pointermove', at(0.47));
      pointer(divider, 'pointerup', at(0.47));
      const w = parseFloat($('paneLeft').style.width);
      ok(Math.abs(w - 47) < 1.5, '拖动后宽度应约为 47%，实际 ' + w);
      eq(parseFloat(localStorage.getItem('jt-split')), w, '应记住宽度');
      divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      eq($('paneLeft').style.width, '36%', '双击应复位');
    });

    await test('帮助：打开后焦点在弹窗上，Esc 关闭并把焦点还回去', () => {
      $('btnHelp').focus();   // 真实的点击会让按钮获得焦点；程序的 .click() 不会，所以先聚焦
      $('btnHelp').click();
      eq($('helpModal').hidden, false, '应打开');
      eq(document.activeElement, document.querySelector('#helpModal .modal'), '焦点应在弹窗上');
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

    await test('大表只渲染可视窗口', () => {
      load(JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ id: i, name: 'n' + i }))));
      eq(state().rows.length, 400, '记录数');
      ok($('grid').tBodies[0].rows.length < 100, '表格行应远少于记录数，实际 ' + $('grid').tBodies[0].rows.length);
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
      td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, cancelable: true }));
      td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: text => { window.__copied = text; return Promise.resolve(); } } });
      window.__copied = null;
      wrap.scrollTop = 6500;
      await sleep(100);
      eq(document.querySelector('#grid tr[data-row="3"]'), null, '选中行已滚出窗口');
      eq(width(), initialWidth, '纵向滚动不改列宽');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }));
      eq(window.__copied, '3', '复制仍返回选中行的数据');
      wrap.scrollTop = 0;
      await sleep(100);
      eq(document.querySelector('#grid td.cell-sel').dataset.copy, '3', '滚回时恢复选区高亮');
      JT.selection.clearSelection();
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

    await test('默认只展示第一层记录，可以逐行逐层展开和收起', () => {
      load('[{"订单":[{"单号":"a","明细":[{"sku":"A"}]}]},{"订单":[{"单号":"b"}]}]');
      eq(rowsShown(), 2, '初次转换只显示两条主表记录');
      eq(document.querySelectorAll('#grid .subsec').length, 0, '所有子表初始收起');
      const toggle = () => document.querySelector('#grid > tbody > tr.rec .sub-toggle');
      eq(toggle().closest('td').cellIndex, 1, '对象数组的按钮与列头对齐');
      eq(toggle().getAttribute('aria-expanded'), 'false', '第一行展开按钮初始收起');
      toggle().click();
      eq(document.querySelectorAll('#grid .subsec').length, 1, '只展开当前行的一层');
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

    await test('「导出」菜单：三个动作，再点一次关闭，复制的内容跟随当前视图', () => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied = t; return Promise.resolve(); } } });
      window.__copied = null;
      load('[{"n":"甲","v":1},{"n":"乙","v":2}]');
      $('btnExport').click();
      eq([...document.querySelectorAll('.popover [data-export]')].map(b => b.dataset.export).join(','), 'tsv,md,csv', '三个导出动作');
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

    await test('主题按钮切换亮暗，图标跟着换', () => {
      const first = document.documentElement.dataset.theme;
      $('btnTheme').click();
      eq(document.documentElement.dataset.theme, first === 'dark' ? 'light' : 'dark', '主题应切换');
      eq($('themeIcon').getAttribute('href'), first === 'dark' ? '#i-moon' : '#i-sun', '图标应指向另一种主题');
      $('btnTheme').click();
      eq(document.documentElement.dataset.theme, first, '再点一次切回去');
    });

    await test('大文档等待 Worker 时保留旧表，解析失败也保留结果', async () => {
      load('[{"id":"上一次"}]');
      const N = 4000;
      load(JSON.stringify(Array.from({ length: N }, (_, i) => ({ id: i, name: 'name-' + i, value: i * 1.5, flag: i % 2 === 0, tag: 't' + (i % 7) }))));
      ok($('statusText').textContent.startsWith('正在解析'), '应显示 Worker 正在解析');
      eq(state().rows[0].id, '上一次', 'Worker 执行期间保留旧表');
      for (let i = 0; i < 200 && state().rows.length !== N; i++) await sleep(25);
      eq(state().rows.length, N, 'Worker 解析后的记录数');
      eq(state().columns.length, 5, '列数');
      load('{"bad":"' + 'x'.repeat(251000) + '",}');
      eq(state().rows.length, N, '等待无效 JSON 解析时仍保留旧表');
      for (let i = 0; i < 200 && !state().error; i++) await sleep(25);
      ok(state().error?.startsWith('JSON 解析失败'), '应显示 JSON 解析错误');
      eq(state().rows.length, N, '大文档解析失败应保留旧表');
    });

    await test('「清空」回到空状态', () => {
      $('btnClear').click();
      eq(state().hasData, false, 'hasData');
      eq($('emptyState').hidden, false, '空状态应可见');
    });

    const failed = results.filter(r => r.includes('FAIL')).length;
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
