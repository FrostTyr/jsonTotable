'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');
const D = require('../js/data-source.js');
const X = require('../js/excel.js');
const { createLocator } = require('../js/json-source.js');
const state = E.state;
function convert(text, mode = 'layered') {
  Object.assign(state, { mode, search: '', keepParent: true, keepEmpty: true });
  E.requestConvert(text);
  assert.equal(state.error, null);
}
const sample = '{"code":200,"data":{"total":2,"list":[{"id":9007199254740993,"items":[{"sku":"a"},{"sku":"b"}]},{"id":2,"items":[]}]}}';

test('自动定位接口记录、根数组和空列表，忽略普通标签', () => {
  for (const [data, label] of [
    [[{ items: [{}] }], '$'], [{ data: [{ list: [{}] }] }, '$.data'],
    [{ result: { rows: [{ name: 'n' }] } }, '$.result.rows'],
    [{ data: { records: [] } }, '$.data.records'], [{ list: [1,2,3] }, '$.list'],
    [{ tags: ['a','b'] }, '$'], [{ pages: { products: [{ id: 1 }] } }, '$.pages.products'],
  ]) {
    const { sources, selected } = D.discover(data);
    assert.equal(sources[selected].label, label);
  }
});

test('并列候选不擅自选择，切换数据源会重置上一个视图的条件', () => {
  convert('{"orders":[{"n":1}],"packages":[{"p":2}]}');
  assert.equal(state.ambiguous, true);
  assert.equal(state.sourceIndex, 0);
  state.search = 'missing'; state.hiddenCols.add('p');
  E.switchSource(2);
  assert.equal(state.ambiguous, false);
  assert.equal(E.buildCsv(E.currentView()), 'p\r\n2');
  E.switchSource(1);
  assert.equal(E.buildTsv(E.currentView()), 'n\n1');
});

test('分页列表保留外层信息、精确数字和原始路径，解析出错时保留上一次数据', () => {
  convert(sample);
  assert.deepEqual(state.outer, [['$.code', 200], ['$.data.total', 2]]);
  assert.equal(state.rows.length, 2);
  assert.equal(E.getVal(0,'id'), '9007199254740993');
  assert.equal(E.getVal(1,'id'), 2);
  assert.equal(E.buildCsv(E.currentView()).split('\r\n')[0], 'id,items');
  const source = state.sources[state.sourceIndex];
  assert.equal(source.label, '$.data.list');
  E.requestConvert('{"bad":}');
  assert.ok(state.error);
  assert.equal(state.sources[state.sourceIndex], source);
  assert.equal(state.sourceText, sample);
});

test('长数字在转换之前保留，字符串、常规小数和非法输入仍按原语义处理', () => {
  const parsed = D.parse('{"n":1234567890123456,"d":12345678901234.56,"e":1e400,"x":-12.45,"code":"00123456789012345678"}');
  assert.deepEqual(parsed, { n:'1234567890123456', d:'12345678901234.56', e:'1e400', x:-12.45, code:'00123456789012345678' });
  assert.throws(() => D.parse('{"n":01234567890123456789}'), SyntaxError);
});

test('平铺保留父子关系，原文定位不受排序或隐藏父字段影响', () => {
  convert(sample, 'flatten');
  assert.equal(state.rows.length, 3);
  assert.deepEqual(state.columns, ['id','items.sku']);
  state.sort = { col:'items.sku', dir:-1 };
  const row = E.currentView().idxs[0];
  const { index, path } = E.sourceCell(row, 'items.sku');
  const locate = createLocator(sample, ['data','list']);
  const range = locate(index, path, 'items.sku');
  assert.equal(sample.slice(range.from,range.to), '"b"');
  assert.equal(E.getVal(row, 'id'), '9007199254740993');
  state.keepParent = state.keepEmpty = false; E.recomputeDerived();
  assert.deepEqual(state.columns, ['items.sku']);
  assert.equal(state.rows.length, 2);
  assert.equal(state.baseRows[0].items.length, 2);
});

test('并列数组按指定列展开，大表可按原始行访问、筛选、排序和导出', () => {
  convert(JSON.stringify([{ id:1, items: Array.from({length:10002},(_,i)=>({i})), logs:[{id:1},{id:2}] }]),'flatten');
  assert.equal(state.flatField,null);
  state.flatField = state.arrayFields[0]; E.recomputeDerived();
  assert.equal(state.rows.length,10002);
  assert.equal(E.getVal(10001, 'items.i'),10001);
  state.sort={col:'items.i',dir:-1}; state.search='10001';
  assert.equal(E.buildCsv(E.currentView()).split('\r\n').length,2);
  assert.equal(E.currentView().idxs[0],10001);
  state.search=''; state.flatField=state.arrayFields[1]; E.recomputeDerived();
  assert.equal(state.rows.length,2);
});

test('可见列、全量行、排序及子表条件共用视图投影', () => {
  convert(sample);
  state.hiddenCols.add('items');
  state.search='900719';
  assert.deepEqual(E.currentView().cols,['id']);
  assert.equal(E.currentView().idxs.length,1);
  E.subFilterStore(['items']).sku={contains:'a',off:new Set()};
  const view=E.currentView({all:true,allColumns:true,sorted:false});
  assert.equal(view.idxs.length,2);
  assert.deepEqual(E.project(view)(0)[1],[{sku:'a'}]);
  assert.deepEqual(E.project(view,true)(0)[1],[{sku:'a'},{sku:'b'}]);
});

function job(strategy) {
  return {
    name: '订单', columns:['id','items','tags'],
    rows:[['0012',[{sku:'A',logs:[1,2]},{sku:'B'}],['红','蓝']],['0023',[],[]]],
    outer:[['$.code',200]], options:{strategy, detail:'items', includeEmpty:true, includeParent:true, withOuter:true,
      autoWidth:true, freeze:true, autoFilter:true},
  };
}
test('Excel 当前表格、平铺和多工作表保留真实记录与父子 ID', () => {
  const [current]=X.sheetsFor(job('current'));
  assert.equal(current.rows[0][2],'红、蓝');
  const [flat]=X.sheetsFor(job('flat'));
  assert.equal(flat.rows.length,3);
  assert.equal(flat.rows[1][flat.indices.get('items.sku')],'B');
  assert.equal(flat.rows[1][0],'0012');
  const [main,items,logs,tags,info]=X.sheetsFor(job('multi'));
  assert.deepEqual(main.rows,[[1,'0012'],[2,'0023']]);
  assert.deepEqual(items.rows,[[1,1,'A'],[2,1,'B']]);
  assert.deepEqual(logs.rows,[[1,1,1],[2,1,2]]);
  assert.deepEqual(tags.rows,[[1,1,'红'],[2,1,'蓝']]);
  assert.deepEqual(info.rows,[['$.code',200]]);
});

test('实际写入和回读 XLSX，分卷、冻结、筛选、长编号和公式样式文本均正确',async()=>{
  require('../assets/vendor/exceljs.min.js');
  globalThis.JT.loadExcelJS();
  const ExcelJS = require('../assets/vendor/exceljs.min.js');
  const data=job('multi');
  data.rows[0][0]='=1+2'; data.rows[1][0]='999999999999999999';
  const buffer=await X.writeWorkbook(ExcelJS,data,()=>{},1);
  const wb=new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const first=wb.getWorksheet('订单'), second=wb.getWorksheet('订单_2');
  assert.equal(first.getCell('B2').value,'=1+2');
  assert.equal(second.getCell('B2').value,'999999999999999999');
  assert.equal(second.getCell('A2').value,2);
  assert.equal(first.views[0].ySplit,1);
  assert.equal(first.autoFilter,'A1:B2');
  assert.equal(wb.getWorksheet('items_2').getCell('B2').value,1);
});
