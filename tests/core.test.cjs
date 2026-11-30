'use strict';
/* core.js 的单元测试：只测纯函数，不需要浏览器。
   运行：node --test tests/
   （页面层面的行为——按钮、浮层、键盘——由 tests/smoke.cjs 覆盖。） */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

// core.js 是给浏览器用的经典脚本，通过 window.JT 暴露接口；这里给它一个最小的 window
const ctx = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'core.js'), 'utf8'), ctx);
const C = ctx.window.JT.core;
// 另一个 realm 里造出来的对象原型不同，先序列化一遍再比较
const plain = x => JSON.parse(JSON.stringify(x));

test('esc：转义 HTML 特殊字符', () => {
  assert.equal(C.esc(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.equal(C.esc(42), '42');
});

test('highlight：命中处包上 <mark>，忽略大小写，其余照常转义', () => {
  assert.equal(C.highlight('Hello World', 'o w'), 'Hell<mark>o W</mark>orld');
  assert.equal(C.highlight('a<b>c', '<'), 'a<mark>&lt;</mark>b&gt;c');
  assert.equal(C.highlight('abcabc', 'z'), 'abcabc');
  assert.equal(C.highlight('abc', ''), 'abc');
  assert.equal(C.highlight('éÉ', 'é'), '<mark>é</mark><mark>É</mark>');
});

test('highlightJson：键、字符串、数字、常量、符号各有自己的 class', () => {
  const html = C.highlightJson('{"k": "v<n>", "n": -1.5e3, "b": true, "z": null}');
  assert.ok(html.includes('<span class="j-key">k</span>'), html);
  assert.ok(html.includes('<span class="j-str">&quot;v&lt;n&gt;&quot;</span>'), '字符串里的 HTML 要转义');
  assert.ok(html.includes('<span class="j-num">-1.5e3</span>'));
  assert.ok(html.includes('<span class="j-true">true</span>'));
  assert.ok(html.includes('<span class="j-null">null</span>'));
  assert.ok(html.includes('<span class="j-punct">{</span>'));
  // 写错途中也要原样输出，不丢字符
  assert.equal(C.highlightJson('{"a": tru').replace(/<[^>]+>/g, ''), '{"a": tru');
});

test('flattenRow：嵌套对象拆成点号列，数组原样保留', () => {
  assert.deepEqual(plain(C.flattenRow({ a: { b: 1, c: { d: 2 } }, list: [1, { x: 2 }], e: {} })),
    { 'a.b': 1, 'a.c.d': 2, list: [1, { x: 2 }], e: {} });
  assert.deepEqual(plain(C.flattenRow(7)), { '': 7 });
});

test('normalizeRows：数组逐项成行，单个对象成一行，非对象包成「值」列', () => {
  assert.deepEqual(plain(C.normalizeRows([1, { a: 2 }])), [{ '值': 1 }, { a: 2 }]);
  assert.deepEqual(plain(C.normalizeRows({ a: 1 })), [{ a: 1 }]);
  assert.deepEqual(plain(C.normalizeRows('x')), [{ '值': 'x' }]);
});

test('buildColumns：各行键的并集，按首次出现的顺序', () => {
  assert.deepEqual(plain(C.buildColumns([{ b: 1, a: 1 }, { c: 2, a: 3 }, null, { b: 4 }])), ['b', 'a', 'c']);
  assert.deepEqual(plain(C.buildColumns([])), []);
});

test('inspectNestedArrays：数出所有非空数组，空数组不算', () => {
  // a、c、c 的第一个元素：三层非空数组；两个空数组不算
  assert.equal(C.inspectNestedArrays([{ a: [1], b: { c: [[1], []], d: [] } }, { a: 1 }]), 3);
  assert.equal(C.inspectNestedArrays([]), 0);
});

test('deriveAll：紧凑模式用原始键做列，其余模式用拍平后的键', () => {
  const rows = C.normalizeRows([{ a: { b: 1 }, c: 2 }, { a: { b: 3 } }]);
  const flat = C.deriveAll(rows, 'flatten');
  assert.deepEqual(plain(flat.columns), ['a.b', 'c']);
  assert.deepEqual(plain(C.deriveAll(rows, 'layered').columns), ['a.b', 'c']);
  assert.deepEqual(plain(C.deriveAll(rows, 'badge').columns), ['a', 'c']);
  assert.equal(flat.nestedTableCount, 0);
  assert.equal(flat.rows, rows, '原始行原样带回，不复制');
});

test('columnLabel：取路径的最后一段；空列名显示为「值」', () => {
  assert.equal(C.columnLabel('a.b.c'), 'c');
  assert.equal(C.columnLabel('名称'), '名称');
  assert.equal(C.columnLabel(''), '值');
});

test('表头分组行：没有嵌套列时不渲染', () => {
  assert.equal(C.pathHeaderHTML(['a', 'b']), '');
  assert.equal(C.hasPathHeader(['a', 'b']), false);
});

test('表头分组行：相邻同层级列合并，嵌套列标出层级，顶层留空', () => {
  assert.equal(C.hasPathHeader(['a', 'd', 'b.c', 'b.e', 'f.g.h']), true);
  const html = C.pathHeaderHTML(['a', 'd', 'b.c', 'b.e', 'f.g.h']);
  const cells = [...html.matchAll(/<th([^>]*)>(.*?)<\/th>/g)].map(m => [m[1].trim(), m[2]]);
  assert.deepEqual(plain(cells), [
    ['class="idx" aria-label="行号"', ''],
    ['colspan="2"', ''],
    ['colspan="2"', 'b'],
    ['colspan="1"', 'f.g'],
  ]);
  assert.ok(!html.includes('顶层字段'), '界面文案里不应出现内部用的"顶层字段"');
  // 顶层列被嵌套列隔开时是两组，不会跨过中间的列去合并
  const split = [...C.pathHeaderHTML(['a', 'b.c', 'd']).matchAll(/<th colspan="(\d+)">([^<]*)<\/th>/g)].map(m => m[1] + ':' + m[2]);
  assert.deepEqual(plain(split), ['1:', '1:b', '1:']);
});

test('errorLocation：从消息里取出位置，换算成行列', () => {
  const text = '[\n  {"a": 1},\n  {"a": 2,}\n]';
  assert.deepEqual(plain(C.errorLocation('Expected double-quoted property name in JSON at position 24 (line 3 column 11)', text)),
    { pos: 24, line: 3, col: 11 });
  assert.deepEqual(plain(C.errorLocation('JSON.parse: expected property name at line 3 column 11 of the JSON data', text)),
    { pos: 24, line: 3, col: 11 });
  assert.equal(C.errorLocation('Unexpected end of JSON input', text), null);
});

test('describeError：旧版提示补上行列，新版提示不重复，取不到位置就原样返回', () => {
  const text = '[{"a": 1,}]';
  assert.equal(C.describeError({ message: 'Unexpected token } in JSON at position 9' }, text),
    'Unexpected token } in JSON at position 9（第 1 行第 10 列）');
  const modern = 'Expected double-quoted property name in JSON at position 9 (line 1 column 10)';
  assert.equal(C.describeError({ message: modern }, text), modern);
  assert.equal(C.describeError({ message: 'Unexpected end of JSON input' }, text), 'Unexpected end of JSON input');
  // Worker 回传的是纯字符串
  assert.equal(C.describeError('boom', text), 'boom');
});

test('cmpValues：数字按数值，字符串自然排序（v2 在 v10 前），中文可比较', () => {
  assert.deepEqual(plain([10, 2, 2.5, -1].sort(C.cmpValues)), [-1, 2, 2.5, 10]);
  assert.deepEqual(plain(['v10', 'v2', 'v1.5', 'abc'].sort(C.cmpValues)), ['abc', 'v1.5', 'v2', 'v10']);
  assert.deepEqual(plain(['V10', 'v2'].sort(C.cmpValues)), ['v2', 'V10'], '不区分大小写');
  assert.deepEqual(plain(['张三', '李四', '订单'].sort(C.cmpValues)), ['订单', '张三', '李四'].sort(C.cmpValues));
  // 对象按序列化后的文本比较（键的顺序不同就不算相等）
  assert.ok(C.cmpValues({ a: 1 }, { a: 2 }) < 0);
  assert.equal(C.cmpValues({ a: 1, b: 2 }, { a: 1, b: 2 }), 0);
  assert.notEqual(C.cmpValues({ b: 1, a: 2 }, { a: 2, b: 1 }), 0);
});

test('cmpValues：与"每次调用都带选项的 localeCompare"结果一致', () => {
  const slow = (a, b) => String(a).localeCompare(String(b), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  const vals = [0, -1, 2, 10, 2.5, 'v2', 'v10', 'abc', 'ABC', '张三', '', '0', '00', true, null];
  for (const a of vals) for (const b of vals) {
    assert.equal(Math.sign(C.cmpValues(a, b)), Math.sign(slow(a, b)), `${JSON.stringify(a)} 对 ${JSON.stringify(b)}`);
  }
});

test('cellText / searchText：复制与搜索用的文本', () => {
  assert.equal(C.cellText(undefined), '');
  assert.equal(C.cellText(null), 'null');
  assert.equal(C.cellText({ a: 1 }), '{"a":1}');
  assert.equal(C.cellText([1, 'x']), '[1,"x"]');
  assert.equal(C.searchText(undefined), '');
  assert.equal(C.searchText(null), '');
  assert.equal(C.searchText(false), 'false');
});

test('formatTsvCell：只包裹含分隔符、换行或引号的字段，双引号成对转义', () => {
  assert.equal(C.formatTsvCell(''), '');
  assert.equal(C.formatTsvCell('中文 42'), '中文 42');
  assert.equal(C.formatTsvCell('a\tb'), '"a\tb"');
  assert.equal(C.formatTsvCell('a\rb'), '"a\rb"');
  assert.equal(C.formatTsvCell('a\r\nb\n"c"'), '"a\r\nb\n""c"""');
});

test('uniqueValues：去重并计数，缺失值排最后、单独标识', () => {
  const rows = [{ c: 'b' }, { c: 'a' }, { c: 'b' }, { c: '' }, {}, { c: 'a' }];
  const list = C.uniqueValues(rows, 'c');
  assert.deepEqual(plain(list.map(u => [u.label, u.count, u.isMissing])), [['""', 1, false], ['a', 2, false], ['b', 2, false], ['— 缺失', 1, true]]);
  assert.equal(list[3].key, C.MISSING_KEY, '缺失值用专门的 key，和空字符串区分开');
  assert.notEqual(C.filterKey(undefined), C.filterKey(''));
  const collision = C.uniqueValues([{}, { c: '\u0000missing' }], 'c');
  assert.deepEqual(plain(collision.map(entry => [entry.label, entry.isMissing])), [['\u0000missing', false], ['— 缺失', true]]);
});

test('resolvePath：沿路径取值，中途遇到 null / undefined 返回 undefined', () => {
  assert.equal(C.resolvePath({ a: [{ b: 2 }] }, ['a', 0, 'b']), 2);
  assert.equal(C.resolvePath({ a: null }, ['a', 'b']), undefined);
  assert.equal(C.resolvePath(null, ['x']), undefined);
});

test('搬进 Worker 的函数必须是具名 function 声明', () => {
  // Worker 的源码是这些函数的 toString() 拼出来的：箭头函数转成源码后没有名字，互相调用就会失败
  for (const name of ['isObj', 'flattenInto', 'flattenRow', 'normalizeRows', 'buildColumns', 'inspectNestedArrays', 'deriveAll']) {
    assert.ok(C[name].toString().startsWith('function ' + name + '('), name + ' 应写成 function 声明');
  }
});

test('deriveAll 在 Worker 里能独立运行：只依赖上面那几个函数', () => {
  // 模拟 Worker：一个只带 self.postMessage 的干净环境，把源码放进去跑
  const names = ['isObj', 'flattenInto', 'flattenRow', 'normalizeRows', 'buildColumns', 'inspectNestedArrays', 'deriveAll'];
  const source = "'use strict';\n" + names.map(n => C[n].toString()).join('\n') +
    '\nself.postMessage(deriveAll(normalizeRows(JSON.parse(self.__text)), "flatten"));';
  const messages = [];
  const worker = vm.createContext({ self: { postMessage: m => messages.push(m), __text: '[{"a":{"b":1},"c":[1,2]},2]' } });
  vm.runInContext(source, worker);
  assert.deepEqual(plain(messages[0].columns), ['a.b', 'c', '值']);   // 非对象元素被包成「值」列
  assert.equal(messages[0].nestedTableCount, 1);
  assert.equal(messages[0].rows[1]['值'], 2);
});
