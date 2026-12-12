'use strict';
/* engine.js & editor.js 的纯函数单元测试：不需要浏览器。
   运行：node --test
   （页面层面的行为——按钮、浮层、键盘——由 tests/smoke.cjs 覆盖。） */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const C = require('../js/engine.js');
const Ed = require('../js/editor.js');
const Source = require('../js/json-source.js');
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
  const objs = [{ a: 1 }, { a: 2 }];
  assert.equal(C.normalizeRows(objs), objs, '全对象数组零拷贝返回');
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

test('deriveAll / discoverSchema：紧凑模式用原始键做列，其余模式用拍平后的键', () => {
  const rows = C.normalizeRows([{ a: { b: 1 }, c: 2 }, { a: { b: 3 } }]);
  const flat = C.deriveAll(rows, 'flatten');
  assert.deepEqual(plain(flat.columns), ['a.b', 'c']);
  assert.deepEqual(plain(C.deriveAll(rows, 'layered').columns), ['a.b', 'c']);
  assert.deepEqual(plain(C.deriveAll(rows, 'badge').columns), ['a', 'c']);
  assert.equal(flat.nestedTableCount, 0);
  assert.equal(flat.rows, rows, '原始行原样带回，不复制');
});

test('discoverSchema：原型键、字面点号键与空对象均按预期访问', () => {
  const rows = JSON.parse('[{"constructor":"甲","__proto__":1,"a.b":7,"e":{},"n":{"x":2}},{"e":{"k":1},"n":{}}]');
  const flat = C.discoverSchema(rows, 'flatten', true);
  assert.deepEqual(plain(flat.columns), ['constructor', '__proto__', 'a.b', 'e', 'n.x', 'e.k', 'n']);
  assert.equal(flat.colMeta.get('constructor').get(rows[0]), '甲');
  assert.equal(flat.colMeta.get('__proto__').get(rows[0]), 1);
  assert.equal(flat.colMeta.get('a.b').get(rows[0]), 7);
  assert.deepEqual(plain(flat.colMeta.get('e').get(rows[0])), {}, '空对象保留为 {}');
  assert.equal(flat.colMeta.get('e').get(rows[1]), undefined, '非空嵌套对象在拍平列上为 undefined');
  assert.equal(flat.colMeta.get('e.k').get(rows[1]), 1);
  assert.deepEqual(plain(flat.colMeta.get('n').get(rows[1])), {});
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

test('uniqueValues：超过 32 项纯 ASCII 走快路径时与 Intl.Collator 排序完全一致（含 13 位时间戳）', () => {
  const vals = [
    'a', 'A', 'b', 'a_1', 'a-1', 'a.1', 'a 1',
    'v1', 'v2', 'v10', 'v02', 'v002', 'v100',
    '-10', '-2', '-1', '0', '00', '1', '2', '10',
    '1000000000001', '1000000000002', '999999999999',
    'item_1', 'item-1', 'item.1', 'item 1', 'item1', 'itemA',
    'z1', 'z2', 'z3', 'z4', 'z5', 'z6', 'z7',
  ];
  const got = C.uniqueValues(vals.map(v => ({ k: v })), 'k').map(u => u.label);
  const exp = [...new Set(vals)].sort(C.cmpValues);
  assert.deepEqual(got, exp);
});

test('resolvePath：沿路径取值，中途遇到 null / undefined 返回 undefined', () => {
  assert.equal(C.resolvePath({ a: [{ b: 2 }] }, ['a', 0, 'b']), 2);
  assert.equal(C.resolvePath({ a: null }, ['a', 'b']), undefined);
  assert.equal(C.resolvePath(null, ['x']), undefined);
});

test('editor.buildLineIndex：零切分行索引与 split("\\n") 完全一致', () => {
  const samples = [
    '',
    'single line',
    '\n',
    '\n\n\n',
    'a\nb\nc\n',
    'line1\r\nline222\r\nline3',
    Array.from({ length: 600 }, (_, i) => 'row-' + i + '-' + 'x'.repeat(i % 37)).join('\n'),
  ];
  for (const text of samples) {
    const idx = Ed.buildLineIndex(text);
    const lines = text.split('\n');
    assert.ok(idx.starts instanceof Int32Array);
    assert.equal(idx.count, lines.length);
    assert.equal(idx.maxLineLen, Math.max(...lines.map(l => l.length)));
    for (let i = 0; i < lines.length; i++) {
      const slice = text.slice(idx.starts[i], i + 1 < idx.count ? idx.starts[i + 1] - 1 : text.length);
      assert.equal(slice, lines[i], `line ${i} mismatch`);
    }
  }
});

test('原地格式化只改空白，保留数字、转义、重复键与空容器', () => {
  const raw = '\uFEFF { "a":9007199254740993, "a":-0.00e+2, "b":[{},[], "\\u676d"] }';
  const formatted = '{\n  "a": 9007199254740993,\n  "a": -0.00e+2,\n  "b": [\n    {},\n    [],\n    "\\u676d"\n  ]\n}';
  assert.equal(Source.format(raw), formatted);
  assert.throws(() => Source.format('{"a": }'), SyntaxError);
});

test('源文定位处理跨行、重复键、字面点号和混合数组', () => {
  const raw = '\uFEFF[{"name":"first","x": {}, "x" \n : {"city":"\\u676d州"}}, {"x.city":"深圳"}, 99]';
  const locate = Source.createLocator(raw);
  const slice = range => range && raw.slice(range.from, range.to);
  assert.equal(slice(locate(2, ['值'], '值')), '99');
  assert.equal(slice(locate(0, ['x', 'city'], 'x.city')), '"\\u676d州"');
  assert.equal(slice(locate(1, ['x', 'city'], 'x.city')), '"深圳"');
  assert.equal(slice(locate(1, ['name'], 'name')), null);
  assert.equal(slice(locate(3, ['值'], '值')), null);
});
