'use strict';
/* store.js 的单元测试：数据层不碰页面，所以不需要浏览器就能测整条"转换 → 状态 → 视图"的流程。
   运行：node --test tests/ */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

// 按页面里的顺序加载 core → ui → store。没有 document、没有 Worker（大文档会走同步解析的兜底路径）
const ctx = vm.createContext({ window: {}, setTimeout, clearTimeout });
for (const f of ['core.js', 'ui.js', 'store.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8'), ctx, { filename: f });
}
const S = ctx.window.JT.store;
const plain = x => JSON.parse(JSON.stringify(x));

// 每个用例都从干净的状态开始，并记录数据层发出的事件
function fresh() {
  const events = [];
  for (const name of ['change', 'convertStart', 'parsePending']) S.on(name, () => events.push(name));
  S.state.mode = 'layered';
  S.requestConvert('');
  events.length = 0;
  return events;
}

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
  // 这正是当初"转换按钮失效"的根源：把别的东西（事件对象）当成 epoch 传进来
  const stale = S.nextEpoch();
  S.requestConvert('[{"a":"新"}]');
  S.runConvert(stale, '[{"a":"旧"}]');          // 旧输入的防抖回调此时才触发
  assert.equal(S.state.rows[0].a, '新', '过期回调不应覆盖新数据');
  assert.equal(S.nextEpoch() > stale, true);
  // 没有传文本的 requestConvert 等于清空——所以调用方必须传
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
  assert.deepEqual(plain(S.currentView().idxs), [1, 0, 2], '升序：2、10、null');
  S.state.sort.dir = -1;
  assert.deepEqual(plain(S.currentView().idxs), [0, 1, 2], '降序：10、2、null——空值仍然在最后');
  S.state.sort = { col: null, dir: 0 };
  S.state.search = 'AN';
  assert.deepEqual(plain(S.currentView().idxs), [1], '只有 banana 含 an；大写查询也要能匹配');
  S.state.search = '';
  S.state.colFilters = { n: { contains: '', off: new Set(['apple']) } };
  assert.deepEqual(plain(S.currentView().idxs), [1, 2], '取消勾选的值被排除');
  S.state.hiddenCols.add('v');
  assert.deepEqual(plain(S.currentView().cols), ['n']);
  assert.deepEqual(plain(S.buildTsv(S.currentView()).split('\n')), ['n', 'banana', 'cherry']);
  assert.equal(S.isActiveFilter({ contains: '', off: new Set() }), false, '两个条件都为空等于没有筛选');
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
  assert.equal(S.buildTsv(view), 'o\n' + filtered + '\n[]');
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
  assert.equal(S.buildTsv(S.currentView()), 'items\tmatrix\n[{"a":{"b":1}},{"a":{"b":2}},7]\t[["y"],["z"]]');
});

test('没有 Worker 时，大文档走同步解析的兜底路径', () => {
  fresh();
  const events = fresh();
  const N = 4000;
  const text = JSON.stringify(Array.from({ length: N }, (_, i) => ({ id: i, name: 'name-' + i, value: i * 1.5, flag: i % 2 === 0, tag: 't' + (i % 7) })));
  assert.ok(text.length >= 250000, '测试数据要超过 Worker 的阈值，实际 ' + text.length);
  S.requestConvert(text);
  assert.equal(S.state.rows.length, N);
  assert.equal(S.state.columns.length, 5);
  assert.deepEqual(plain(events), ['convertStart', 'change']);
});
