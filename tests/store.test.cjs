'use strict';
/* engine.js 状态与查询层的单元测试：零 DOM 依赖，直接测整条"转换 → 状态 → 筛选/排序/搜索/子表/导出"链路。
   运行：node --test */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

function loadContext(globals = {}) {
  const ctx = vm.createContext({ window: {}, setTimeout, clearTimeout, ...globals });
  for (const file of ['data-source.js', 'flatten.js', 'engine.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8'), ctx, { filename: file });
  }
  return ctx;
}
const { engine: E, core: C, store: S } = loadContext().window.JT;
const plain = x => JSON.parse(JSON.stringify(x));

// 每个用例都从干净的状态开始，并记录数据层发出的事件
let unsubscribe = [];
function fresh() {
  for (const stop of unsubscribe) stop();
  const events = [];
  unsubscribe = ['change', 'convertStart', 'parsePending'].map(name => S.on(name, () => events.push(name)));
  S.state.mode = 'layered';
  S.state.search = '';
  S.requestConvert('');
  events.length = 0;
  return events;
}

test('模块别名：JT.engine === JT.core === JT.store', () => {
  assert.equal(E, C);
  assert.equal(E, S);
});

test('转换：解析成功后数据、列、嵌套子表数都就位，并发一次 change', () => {
  const events = fresh();
  S.requestConvert('[{"a":1,"b":{"c":2},"list":[1]},{"a":3}]');
  assert.equal(S.state.hasData, true);
  assert.equal(S.state.error, null);
  assert.deepEqual(plain(S.state.columns), ['a', 'b.c', 'list']);
  assert.equal(S.state.rows.length, 2);
  assert.equal(S.state.nestedTableCount, 1);
  assert.deepEqual(plain(events), ['convertStart', 'change']);
});

test('取消订阅可重复调用，同一函数的另一份订阅仍有效', () => {
  const previous = fresh();
  fresh();
  let calls = 0;
  const listener = () => { calls++; };
  const stopFirst = S.on('change', listener), stopSecond = S.on('change', listener);
  try {
    stopFirst();
    stopFirst();
    S.requestConvert('{"x":1}');
    assert.equal(calls, 1);
    assert.deepEqual(previous, [], 'fresh 释放上一轮的订阅');
  } finally {
    stopSecond();
  }
});

test('转换：单个对象成一行，非对象元素包成「值」列，空数组是"有数据但没有行"', () => {
  fresh();
  S.requestConvert('{"x":1}');
  assert.equal(S.state.rows.length, 1);
  S.requestConvert('[1, "a", null]');
  assert.deepEqual(plain(S.state.columns), ['值']);
  assert.equal(S.state.rows.length, 3);
  S.requestConvert('[]');
  assert.equal(S.state.hasData, true);
  assert.equal(S.state.rows.length, 0);
});

test('两个入口不能混用：用户触发会作废进行中的任务，过期的防抖回调什么都不做', () => {
  fresh();
  const stale = S.nextEpoch();
  S.requestConvert('[{"a":"新"}]');
  S.runConvert(stale, '[{"a":"旧"}]');          // 旧输入的防抖回调此时才触发
  assert.equal(S.state.rows[0].a, '新', '过期回调不应覆盖新数据');
  assert.equal(S.nextEpoch() > stale, true);
  S.runConvert(S.nextEpoch(), '[{"a":1}]');
  assert.equal(S.state.rows.length, 1);
});

test('JSON 出错：保留上一次的有效数据和视图状态，记下出错位置', () => {
  fresh();
  S.requestConvert('[{"a":1},{"a":2}]');
  S.state.sort = { col: 'a', dir: -1 };
  S.state.hiddenCols.add('a');
  const invalid = '\n\n  [\n  {"a": 1},\n  {"a": 2,}\n]';
  S.requestConvert(invalid);
  assert.equal(S.state.hasData, true, '出错时数据应保留');
  assert.equal(S.state.rows.length, 2);
  assert.deepEqual(plain(S.state.sort), { col: 'a', dir: -1 }, '排序等视图状态不应被重置');
  assert.match(S.state.error, /^JSON 解析失败：/);
  assert.equal(S.state.errorLine, 5);
  assert.equal(S.state.errorPos, invalid.lastIndexOf('}'));
  assert.ok(!/line \d+ column \d+.*第 \d+ 行/.test(S.state.error), '行列号不应重复');
  // 改正后恢复
  S.requestConvert('[{"a":1}]');
  assert.equal(S.state.error, null);
  assert.equal(S.state.errorLine, null);
  assert.equal(S.state.errorPos, null);
});

test('JSON 出错但之前没有数据：保持没有数据，并带上错误信息', () => {
  fresh();
  S.requestConvert('{"a": ');
  assert.equal(S.state.hasData, false);
  assert.equal(S.state.rows.length, 0);
  assert.ok(S.state.error);
});

test('清空输入：数据、错误、视图状态全部复位', () => {
  fresh();
  S.requestConvert('[{"a":1}]');
  S.state.sort = { col: 'a', dir: 1 };
  S.requestConvert('[{"a": ');
  S.requestConvert('');
  assert.equal(S.state.hasData, false);
  assert.equal(S.state.error, null);
  assert.equal(S.state.errorLine, null);
  assert.equal(S.state.errorPos, null);
  assert.deepEqual(plain(S.state.sort), { col: null, dir: 0 });
});

test('换了数据：排序、隐藏列、筛选、子表展开状态一并复位', () => {
  fresh();
  S.requestConvert('[{"a":1},{"a":2}]');
  S.state.sort = { col: 'a', dir: 1 };
  S.state.hiddenCols.add('a');
  S.state.colFilters = { a: { contains: '1', off: new Set() } };
  S.state.subOpen.add(JSON.stringify([0, 'x']));
  S.requestConvert('[{"a":1},{"a":2}]');
  assert.deepEqual(plain(S.state.sort), { col: null, dir: 0 });
  assert.equal(S.state.hiddenCols.size, 0);
  assert.equal(Object.keys(S.state.colFilters).length, 0);
  assert.equal(S.state.subOpen.size, 0);
});

test('视图计算：搜索、列筛选、排序（空值恒排最后）、隐藏列', () => {
  fresh();
  S.requestConvert('[{"n":"apple","v":10},{"n":"banana","v":2},{"n":"cherry","v":null}]');
  S.state.sort = { col: 'v', dir: 1 };
  assert.deepEqual(plain(Array.from(S.currentView().idxs)), [1, 0, 2], '升序：2、10、null');
  S.state.sort.dir = -1;
  assert.deepEqual(plain(Array.from(S.currentView().idxs)), [0, 1, 2], '降序：10、2、null——空值仍然在最后');
  S.state.sort = { col: null, dir: 0 };
  S.state.search = 'AN';
  assert.deepEqual(plain(Array.from(S.currentView().idxs)), [1], '只有 banana 含 an；大写查询也要能匹配');
  S.state.search = '';
  S.state.colFilters = { n: { contains: '', off: new Set(['apple']) } };
  assert.deepEqual(plain(Array.from(S.currentView().idxs)), [1, 2], '取消勾选的值被排除');
  S.state.hiddenCols.add('v');
  assert.deepEqual(plain(S.currentView().cols), ['n']);
  assert.deepEqual(plain(S.buildTsv(S.currentView()).split('\n')), ['n', 'banana', 'cherry']);
  assert.equal(S.isActiveFilter({ contains: '', off: new Set() }), false, '两个条件都为空等于没有筛选');
});

test('文本包含：主表和子表均跳过缺失值，真实字符串仍匹配', () => {
  fresh();
  const rows = [{}, { v: 'missing' }, { v: '\u0000missing' }, { v: null }, { v: 'other' }];
  S.requestConvert(JSON.stringify(rows));
  const scope = ['items'];
  const filter = { contains: '', off: new Set() };
  S.state.colFilters.v = filter;
  S.subFilterStore(scope).v = filter;
  for (const term of ['missing', 'm', 'MISSING']) {
    filter.contains = term;
    assert.deepEqual(plain(Array.from(S.filteredRowIdxs())), [1, 2]);
    assert.deepEqual(plain(S.matchingSubIndexes(rows, scope)), [1, 2]);
  }
  filter.contains = '';
  filter.off.add(C.MISSING_KEY);
  assert.deepEqual(plain(Array.from(S.filteredRowIdxs())), [1, 2, 3, 4]);
  assert.deepEqual(plain(S.matchingSubIndexes(rows, scope)), [1, 2, 3, 4]);
});

test('视图排序：混合类型沿用比较规则，每个对象或数组最多只序列化一次', () => {
  const ctx = loadContext();
  const store = ctx.window.JT.store;
  const rows = [{ v: [10] }, { v: { a: 2 } }, { v: -2 }, { v: 10 }, { v: 'v2' },
    { v: null }, {}, { v: 'v10' }, { v: [2] }, { v: false }, { v: -10 }, { v: { a: 2 } }];
  store.state.mode = 'badge';
  store.requestConvert(JSON.stringify(rows));
  const counter = vm.runInContext(`(() => {
    const stringify = JSON.stringify;
    const calls = new Map();
    JSON.stringify = value => {
      calls.set(value, (calls.get(value) || 0) + 1);
      return stringify(value);
    };
    return calls;
  })()`, ctx);
  for (const dir of [1, -1]) {
    counter.clear();
    store.state.sort = { col: 'v', dir };
    const expected = rows.map((_, i) => i).sort((i, j) => {
      const a = rows[i].v, b = rows[j].v;
      if (a == null || b == null) return Number(a == null) - Number(b == null);
      return dir * C.cmpValues(a, b);
    });
    assert.deepEqual(Array.from(store.currentView().idxs), expected);
    const counts = Array.from(counter.values());
    assert.ok(counts.every(n => n === 1), `dir=${dir} 每个复合值最多序列化一次，实际: ${JSON.stringify(counts)}`);
    if (dir === 1) assert.equal(counts.length, 4, '首次排序每个复合值各序列化一次');
    else assert.equal(counts.length, 0, '复用已建字典，反向排序无需再次序列化');
  }
});

test('相同显示文本的不同类型独立排序，真正的空值和缺失始终排在末尾', () => {
  fresh();
  for (const values of [[null, 'null', 'abc'], ['null', null, 'abc'], [2, '2', -3, -10, '10', null, 'null']]) {
    const rows = [...values.map(x => ({ x })), {}];
    S.requestConvert(JSON.stringify(rows));
    S.columnFacets('x'); // 模拟排序前打开过筛选面板。
    for (const dir of [1, -1, 1]) {
      S.state.sort = { col: 'x', dir };
      const expected = rows.map((_, i) => i).sort((i, j) => {
        const a = rows[i].x, b = rows[j].x;
        if (a == null || b == null) return Number(a == null) - Number(b == null);
        return dir * C.cmpValues(a, b);
      });
      assert.deepEqual(Array.from(S.currentView().idxs), expected);
    }
  }
});

test('空字符串列名支持升序、降序和取消排序', () => {
  fresh();
  S.requestConvert('[{"":3},{"":1},{"":2}]');
  for (const [dir, order] of [[1, [1, 2, 0]], [-1, [0, 2, 1]], [0, [0, 1, 2]]]) {
    S.state.sort = { col: '', dir };
    assert.deepEqual(Array.from(S.currentView().idxs), order);
  }
});

test('TSV 转义表头和数据，保留单元格内的回车、换行和制表符', () => {
  fresh();
  S.requestConvert(JSON.stringify([{ '列\t"名"': 'a\rb\r\nc\n\t"d"', plain: '普通' }]));
  assert.equal(S.buildTsv(S.currentView()), '"列\t""名"""\tplain\n"a\rb\r\nc\n\t""d"""\t普通');
});

test('子表筛选：值列表能找到嵌套在对象里、以及数组项里再嵌套的数组', () => {
  fresh();
  const text = JSON.stringify([{ o: [{ c: { d: ['p', 'q'] } }, { c: { d: ['q', 'r'] } }] }, { o: [] }]);
  S.requestConvert(text);
  assert.equal(S.state.hasData, true, '测试数据本身要是合法的 JSON');
  const scope = ['o', 'c', 'd'];
  assert.deepEqual(plain(S.subFilterBaseItems(scope).map(r => r['值'])), ['p', 'q', 'q', 'r']);
  assert.equal(S.hasSubFilter(scope), false);
  S.subFilterStore(scope)['值'] = { contains: 'q', off: new Set() };
  assert.equal(S.hasSubFilter(scope), true);
  assert.equal(S.hasSubFilter(['o']), false, '下级的条件不算在上级头上');
  const view = S.currentView();
  const filtered = JSON.stringify([{ c: { d: ['q'] } }, { c: { d: ['q'] } }]);
  assert.equal(S.buildTsv(view), 'o\n"' + filtered.replaceAll('"', '""') + '"\n[]');
  assert.equal(S.buildMarkdown(view), '| o |\n| --- |\n| ' + filtered + ' |\n| [] |');
  assert.equal(S.buildCsv(view), 'o\r\n"' + filtered.replaceAll('"', '""') + '"\r\n[]');
  assert.deepEqual(plain(S.state.rows[0].o[0].c.d), ['p', 'q'], '导出不改写源数据');
});

test('徽标子表的候选值使用原始列，直接嵌套的数组也可筛选和导出', () => {
  fresh();
  S.state.mode = 'badge';
  S.requestConvert('[{"items":[{"a":{"b":1}},{"a":{"b":2}},7],"matrix":[["x","y"],["z"]]}]');
  const rows = S.subFilterBaseItems(['items'], 'a');
  assert.deepEqual(plain(rows.map(row => row.a)), [{ b: 1 }, { b: 2 }, null]);
  const scope = ['matrix', null];
  assert.deepEqual(plain(S.subFilterBaseItems(scope, '值').map(row => row['值'])), ['x', 'y', 'z']);
  S.subFilterStore(scope)['值'] = { contains: '', off: new Set(['x']) };
  assert.equal(S.buildTsv(S.currentView()), 'items\tmatrix\n"[{""a"":{""b"":1}},{""a"":{""b"":2}},7]"\t"[[""y""],[""z""]]"');
});

test('columnFacets：支持未筛选缓存、级联筛选直方图、搜索与 >500 截断后的完整 allKeys()', () => {
  fresh();
  const rows = Array.from({ length: 505 }, (_, i) => ({
    dept: i % 2 === 0 ? 'A' : 'B',
    name: i < 501 ? '匹配-' + i : '保留-' + i,
  }));
  S.requestConvert(JSON.stringify(rows));

  const full = S.columnFacets('name', { query: '匹配', limit: 500 });
  assert.equal(full.total, 505);
  assert.equal(full.matched, 501);
  assert.equal(full.items.length, 500);
  assert.equal(full.allKeys().length, 501, 'allKeys() 必须返回完整 501 项而不被 limit 截断');

  // 级联：按 dept=A 筛选后，name 列的候选计数只含偶数行，但 dept 列自身不受自身条件影响
  S.state.colFilters = { dept: { contains: '', off: new Set(['B']) } };
  const cascaded = S.columnFacets('name', { query: '匹配', limit: 500 });
  assert.equal(cascaded.matched, 251, '偶数 0..500 共 251 项');
  assert.equal(cascaded.items.every(u => u.count === 1), true);
  const selfFacet = S.columnFacets('dept');
  assert.deepEqual(plain(selfFacet.items.map(u => [u.label, u.count])), [['A', 253], ['B', 252]]);
});

test('搜索语料与前缀缩窄：连续输入、回退及隐藏列均返回准确行集合', () => {
  fresh();
  S.requestConvert(JSON.stringify([
    { a: 'alpha', b: 'secret' },
    { a: 'alpine', b: 'normal' },
    { a: 'beta', b: 'secret' },
  ]));
  S.state.search = 'al';
  assert.deepEqual(plain(Array.from(S.filteredRowIdxs())), [0, 1]);
  S.state.search = 'alp';
  assert.deepEqual(plain(Array.from(S.filteredRowIdxs())), [0, 1]);
  S.state.search = 'alpi';
  assert.deepEqual(plain(Array.from(S.filteredRowIdxs())), [1]);
  S.state.search = 'secret';
  assert.deepEqual(plain(Array.from(S.filteredRowIdxs())), [0, 2]);
  S.state.hiddenCols.add('b');
  assert.deepEqual(plain(Array.from(S.filteredRowIdxs())), [], '隐藏列不再参与搜索');
});

test('增量搜索从全部命中缩窄到无匹配时，累计搜索范围不超过一份全文', () => {
  const ctx = loadContext(), store = ctx.window.JT.store;
  const n = 4000;
  const text = JSON.stringify(Array.from({ length: n }, (_, id) => ({ id, value: 'abcdefghijk1234567890' })));
  store.requestConvert(text);
  store.state.search = 'a';
  assert.equal(store.currentView().idxs.length, n);
  // 只在独立 VM 内统计无匹配查询的扫描上界，避免使用依赖机器速度的耗时阈值。
  vm.runInContext(`
    let scanned = 0;
    for (const name of ['indexOf', 'includes']) {
      const original = String.prototype[name];
      String.prototype[name] = function(term, start = 0) {
        if (term === 'az') scanned += this.length - start;
        return original.call(this, term, start);
      };
    }
  `, ctx);
  store.state.search = 'az';
  assert.equal(store.currentView().idxs.length, 0);
  assert.ok(vm.runInContext('scanned', ctx) <= text.length);
  store.state.search = 'a';
  assert.equal(store.currentView().idxs.length, n);
});

test('大表只出现一次的字段参与搜索、筛选和三种导出，切换视图后统计仍准确', () => {
  fresh();
  const rows = Array.from({ length: 4000 }, (_, id) => ({ id, items: [id] }));
  rows[129].rare = 'onlyHere';
  rows[130].nested = { list: [[], [1]] };
  S.requestConvert(JSON.stringify(rows));
  for (const mode of ['layered', 'badge', 'flatten', 'layered']) {
    S.state.mode = mode;
    S.resetSortAndCols();
    S.recomputeDerived();
    assert.deepEqual(plain(S.state.columns), ['id', 'items', 'rare', mode === 'badge' ? 'nested' : 'nested.list']);
    assert.equal(S.state.nestedTableCount, 4002);
    S.state.search = 'onlyHere';
    assert.deepEqual(Array.from(S.currentView().idxs), [129]);
    S.state.search = '';
    S.state.colFilters.rare = { contains: 'only', off: new Set() };
    const view = S.currentView();
    assert.deepEqual(Array.from(view.idxs), [129]);
    for (const build of [S.buildTsv, S.buildMarkdown, S.buildCsv]) {
      const output = build(view);
      assert.match(output, /rare/);
      assert.match(output, /onlyHere/);
    }
  }
});

test('同一路径交替出现普通值、对象和数组时，保留父列与子列的首次出现顺序', () => {
  fresh();
  const rows = [{ a: 1, b: { c: 2 } }, { a: { d: 3 }, b: [4] }, { a: 5, b: { c: 6 } }];
  S.requestConvert(JSON.stringify(rows));
  assert.deepEqual(plain(S.state.columns), ['a', 'b.c', 'a.d', 'b']);
  assert.equal(S.buildCsv(S.currentView()), 'a,b.c,a.d,b\r\n1,2,,\r\n,,3,[4]\r\n5,6,,');
  assert.equal(S.state.nestedTableCount, 1);
});

test('大文档同步转换即获得完整列和类型，混合类型和数值排序均正确', () => {
  const events = fresh();
  const N = 4000;
  const text = JSON.stringify(Array.from({ length: N }, (_, i) => ({ id: i, name: 'name-' + i, value: i * 1.5, flag: i % 2 === 0, tag: 't' + (i % 7) })));
  assert.ok(text.length >= 250000, '测试数据要超过 250KB，实际 ' + text.length);
  S.requestConvert(text);
  assert.equal(S.state.rows.length, N);
  assert.equal(S.state.columns.length, 5);
  assert.deepEqual(plain(events), ['convertStart', 'change']);

  // 此记录在旧版采样范围之外，转换完成时必须直接可用。
  const rows = Array.from({ length: 1500 }, (_, i) => (i === 500 ? { x: 'oops', late: 'yes' } : { x: i }));
  S.requestConvert(JSON.stringify(rows));
  assert.equal(S.state.schemaComplete, true);
  assert.ok(S.state.columns.includes('late'));
  assert.equal(S.isNumCol('x'), false);
  S.state.sort = { col: 'x', dir: 1 };
  const sorted = Array.from(S.currentView().idxs);
  const expected = rows.map((_, i) => i).sort((a, b) => C.cmpValues(rows[a].x, rows[b].x));
  assert.deepEqual(sorted, expected, '只有一行非数字时排序仍与 cmpValues 一致');
  assert.equal(S.ensureFullSchema(), false, '兼容入口无需补扫');

  // 数值列升降序翻转：O(N) 缓存翻转保持相等值原有顺序且空值仍在末尾
  S.requestConvert(JSON.stringify([
    { id: 0, v: 2 }, { id: 1, v: null }, { id: 2, v: 1 }, { id: 3, v: 2 }, { id: 4, v: 1 }, { id: 5 },
  ]));
  S.state.sort = { col: 'v', dir: 1 };
  assert.deepEqual(Array.from(S.currentView().idxs), [2, 4, 0, 3, 1, 5], '升序保留同值顺序，空值排最后');
  S.state.sort = { col: 'v', dir: -1 };
  assert.deepEqual(Array.from(S.currentView().idxs), [0, 3, 2, 4, 1, 5], '降序翻转仍保留同值顺序，空值排最后');
});
