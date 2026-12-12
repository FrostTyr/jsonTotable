#!/usr/bin/env node
'use strict';
/*
 * JSON → 表格 Reproducible Performance Benchmark Suite (v1 & v2)
 * Zero-dependency: requires Node 22+ (built-in fetch, WebSocket, perf_hooks) + Chrome.
 *
 * Usage:
 *   node benchmarks/bench.cjs [--out benchmarks/baseline-v1.json] [--compare benchmarks/baseline-v1.json] [--no-chrome]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');

const ROOT = path.resolve(__dirname, '..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── CLI Arguments ────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let outPath = null;
let comparePath = null;
let runChrome = true;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) outPath = path.resolve(args[++i]);
  else if (args[i] === '--compare' && args[i + 1]) comparePath = path.resolve(args[++i]);
  else if (args[i] === '--no-chrome') runChrome = false;
}

// ── Deterministic PRNG (Mulberry32) ──────────────────────────────────────────
function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Workload Generators ──────────────────────────────────────────────────────
function generateNested10k(count = 10000) {
  const rng = makeRng(0x20261209);
  const statuses = ['已发货', '处理中', '已完成', '待付款', '已取消', '退款中'];
  const provinces = ['广东省', '浙江省', '上海市', '北京市', '江苏省', '四川省', '湖北省', '福建省'];
  const cities = ['深圳市', '杭州市', '上海市', '北京市', '南京市', '成都市', '武汉市', '厦门市'];
  const tagPool = ['FBA', '加急', '海运', '空运', 'VIP', '保税', '大件', '冷链'];
  const skus = ['SKU-A100', 'SKU-B200', 'SKU-C300', 'SKU-D400', 'SKU-E500', 'SKU-F600'];
  const names = ['张伟', '李娜', '王芳', '刘洋', '陈静', '杨磊', '赵敏', '周杰', '吴倩', '徐明'];

  const rows = new Array(count);
  for (let i = 0; i < count; i++) {
    const pIdx = Math.floor(rng() * provinces.length);
    const nTags = Math.floor(rng() * 4);
    const tags = new Array(nTags);
    for (let t = 0; t < nTags; t++) tags[t] = tagPool[Math.floor(rng() * tagPool.length)];
    const nItems = 1 + Math.floor(rng() * 3);
    const items = new Array(nItems);
    for (let k = 0; k < nItems; k++) {
      items[k] = {
        sku: skus[Math.floor(rng() * skus.length)],
        qty: 1 + Math.floor(rng() * 20),
        price: Math.round((5 + rng() * 500) * 100) / 100,
      };
    }
    const row = {
      id: i + 1,
      orderNo: 'ORD-' + String(i + 1).padStart(6, '0'),
      status: statuses[Math.floor(rng() * statuses.length)],
      amount: rng() < 0.05 ? null : Math.round(rng() * 50000 * 100) / 100,
      paid: rng() > 0.25,
      customer: {
        name: names[Math.floor(rng() * names.length)] + '-' + (i % 97),
        vip: rng() < 0.18,
        region: {
          province: provinces[pIdx],
          city: cities[pIdx],
          zip: String(100000 + pIdx * 10000 + (i % 999)),
        },
      },
      metrics: {
        latencyMs: Math.round(rng() * 800 * 10) / 10,
        score: Math.round(rng() * 1000) / 10,
        retries: Math.floor(rng() * 4),
      },
      tags,
      items,
      note: i % 500 === 7
        ? 'priority-vip-target special handling'
        : (rng() < 0.12 ? '加急处理，请优先出库' : (rng() < 0.3 ? null : '')),
    };
    if (rng() > 0.10) row.priority = 1 + Math.floor(rng() * 5);
    rows[i] = row;
  }
  return rows;
}

function generateWide50k(count = 50000) {
  const rng = makeRng(0x50000A1B);
  const depts = ['仓储部', '运输部', '客服部', '研发部', '财务部', '运营部', '风控部', '采购部', '数据部', '合规部'];
  const cats = ['物流', '结算', '库存', '订单', '风控', '营销', '审计', '报表'];
  const envs = ['prod', 'staging', 'canary', 'dr'];
  const regions = ['cn-east-1', 'cn-south-1', 'us-west-2', 'eu-central-1', 'ap-northeast-1'];
  const services = ['gateway', 'orders', 'billing', 'inventory', 'search', 'notify', 'auth', 'worker'];
  const statuses = ['ok', 'warn', 'error', 'timeout', 'queued', 'dropped'];

  const rows = new Array(count);
  for (let i = 0; i < count; i++) {
    const row = {
      id: i + 1,
      reqId: 'REQ-' + (100000 + ((i * 7919) % count)),
      user: 'user_' + (i % 2000),
      department: depts[i % depts.length],
      category: cats[Math.floor(rng() * cats.length)],
      status: statuses[Math.floor(rng() * statuses.length)],
      score: rng() < 0.05 ? null : Math.round(rng() * 10000) / 100,
      amount: rng() < 0.04 ? null : Math.round((rng() * 99999 - 5000) * 100) / 100,
      latency: Math.round(rng() * 2500 * 10) / 10,
      active: rng() > 0.3,
      flag: rng() > 0.7,
      remark: i % 2500 === 42
        ? 'needle-999-critical timeout escalated'
        : (i % 10 === 0 ? '上海分拨中心常规巡检' : (rng() < 0.15 ? 'request timeout retry' : 'normal')),
      meta: {
        env: envs[i % envs.length],
        service: services[Math.floor(rng() * services.length)],
        region: regions[Math.floor(rng() * regions.length)],
        host: 'node-' + (1 + (i % 64)) + '.internal',
      },
      stats: {
        p50: Math.round(rng() * 120 * 10) / 10,
        p99: Math.round((120 + rng() * 1500) * 10) / 10,
        errors: Math.floor(rng() * 12),
        qps: Math.round(rng() * 5000),
      },
    };
    if (rng() < 0.03) delete row.flag;
    rows[i] = row;
  }
  return rows;
}

function generateEditorJson(targetBytes) {
  const rng = makeRng(0xED1709);
  const rows = [];
  let est = 2;
  let i = 0;
  while (est < targetBytes) {
    const obj = {
      id: i + 1,
      code: 'ITEM-' + String(i + 1).padStart(6, '0'),
      title: '测试记录 #' + (i + 1) + ' — "quoted" & <tag>',
      enabled: i % 2 === 0,
      score: Math.round(rng() * 10000) / 100,
      note: i % 7 === 0 ? null : 'payload_' + (i % 500),
      nested: {
        region: i % 3 === 0 ? 'ap-east' : 'us-west',
        retries: i % 5,
        tags: ['alpha', 'beta', 'v' + (i % 20)],
      },
    };
    rows.push(obj);
    est += 260;
    i++;
  }
  return JSON.stringify(rows, null, 2);
}

// ── Codebase Size Measurement ────────────────────────────────────────────────
function measureCodebase() {
  const files = ['index.html'];
  const cssDir = path.join(ROOT, 'css');
  const jsDir = path.join(ROOT, 'js');
  if (fs.existsSync(cssDir)) {
    for (const f of fs.readdirSync(cssDir).filter(x => x.endsWith('.css')).sort()) files.push('css/' + f);
  }
  if (fs.existsSync(jsDir)) {
    for (const f of fs.readdirSync(jsDir).filter(x => x.endsWith('.js')).sort()) files.push('js/' + f);
  }
  const perFile = files.map(rel => {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    const str = buf.toString('utf8');
    const lines = str.length === 0 ? 0 : str.replace(/\r?\n$/, '').split(/\r?\n/).length;
    const nonEmpty = str.split(/\r?\n/).filter(l => l.trim().length > 0).length;
    return { file: rel, lines, nonEmpty, bytes: buf.length };
  });
  const sum = (list, k) => list.reduce((a, b) => a + b[k], 0);
  return {
    perFile,
    groups: {
      html: { lines: sum(perFile.filter(f => f.file === 'index.html'), 'lines'), nonEmpty: sum(perFile.filter(f => f.file === 'index.html'), 'nonEmpty'), bytes: sum(perFile.filter(f => f.file === 'index.html'), 'bytes') },
      css: { lines: sum(perFile.filter(f => f.file.startsWith('css/')), 'lines'), nonEmpty: sum(perFile.filter(f => f.file.startsWith('css/')), 'nonEmpty'), bytes: sum(perFile.filter(f => f.file.startsWith('css/')), 'bytes') },
      js: { lines: sum(perFile.filter(f => f.file.startsWith('js/')), 'lines'), nonEmpty: sum(perFile.filter(f => f.file.startsWith('js/')), 'nonEmpty'), bytes: sum(perFile.filter(f => f.file.startsWith('js/')), 'bytes') },
      total: { lines: sum(perFile, 'lines'), nonEmpty: sum(perFile, 'nonEmpty'), bytes: sum(perFile, 'bytes') },
    },
  };
}

// ── Stats Helpers ────────────────────────────────────────────────────────────
function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const n = sorted.length;
  const median = n % 2 ? sorted[(n - 1) >> 1] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const p95 = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
  const mean = samples.reduce((a, b) => a + b, 0) / n;
  return {
    medianMs: +median.toFixed(3),
    p95Ms: +p95.toFixed(3),
    minMs: +sorted[0].toFixed(3),
    maxMs: +sorted[n - 1].toFixed(3),
    meanMs: +mean.toFixed(3),
    runs: n,
  };
}

function benchSync(fn, { warmup = 1, runs = 5 } = {}) {
  let lastResult;
  for (let i = 0; i < warmup; i++) lastResult = fn();
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    lastResult = fn();
    times.push(performance.now() - t0);
  }
  return { ...stats(times), check: lastResult };
}

// ── Node Engine Loader (native V8 realm via runInThisContext — zero vm-proxy tax) ─
function loadEngineContext() {
  global.window = {};
  const isV2 = fs.existsSync(path.join(ROOT, 'js', 'engine.js'));
  if (isV2) {
    for (const file of ['data-source.js', 'flatten.js', 'engine.js']) {
      vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', file), 'utf8'), { filename: file });
    }
    vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', 'editor.js'), 'utf8'), { filename: 'editor.js' });
    return { version: 'v2', win: global.window };
  }
  for (const f of ['core.js', 'ui.js', 'store.js']) {
    vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), { filename: f });
  }
  // Extract pure foldRanges from editor.js for line/fold benchmarking without DOM
  const editorSrc = fs.readFileSync(path.join(ROOT, 'js', 'editor.js'), 'utf8');
  const foldMatch = editorSrc.match(/function foldRanges\(text\)\s*\{[\s\S]*?\n  \}/);
  if (foldMatch) {
    vm.runInThisContext('window.__foldRanges = ' + foldMatch[0] + ';', { filename: 'editor-fold.js' });
  }
  return { version: 'v1', win: global.window };
}

// ── Part 1: Node Core Benchmarks (v1 & v2 apples-to-apples) ──────────────────
function runNodeBenchmarks(datasets) {
  const { version, win } = loadEngineContext();
  const isV2 = version === 'v2';
  const C = win.JT.core;
  const S = win.JT.store;
  const E = win.JT.editor;
  const foldRanges = win.__foldRanges;
  const results = {};

  console.log(`\n[Node Core Benchmarks — ${version}]`);

  // 1. Ingest (JSON.parse + derive + initial view) & Derive-only on nested10k (100% COLD every run)
  const parsedNested = JSON.parse(datasets.nested10kText);
  results.ingest_nested10k = benchSync(() => {
    S.state.mode = 'layered';
    S.requestConvert(datasets.nested10kText);
    const v = S.currentView();
    let nonEmpty = 0;
    const lim = Math.min(60, v.idxs.length);
    for (let i = 0; i < lim; i++) {
      for (let c = 0; c < v.cols.length; c++) {
        if (S.getVal(v.idxs[i], v.cols[c]) !== undefined) nonEmpty++;
      }
    }
    return { rows: v.idxs.length, cols: v.cols.length, nestedTables: S.state.nestedTableCount, nonEmpty };
  }, { warmup: 1, runs: 5 });
  console.log('  ingest_nested10k:', results.ingest_nested10k.medianMs, 'ms', JSON.stringify(results.ingest_nested10k.check));

  results.derive_nested10k = benchSync(() => {
    const d = C.deriveAll(C.normalizeRows(parsedNested), 'layered');
    return { rows: d.rows.length, cols: d.columns.length, nestedTables: d.nestedTableCount };
  }, { warmup: 1, runs: 5 });
  console.log('  derive_nested10k (no JSON.parse):', results.derive_nested10k.medianMs, 'ms');

  // 2. Ingest & Derive-only on wide50k (100% COLD every run)
  const parsedWide = JSON.parse(datasets.wide50kText);
  results.ingest_wide50k = benchSync(() => {
    S.state.mode = 'layered';
    S.requestConvert(datasets.wide50kText);
    const v = S.currentView();
    let nonEmpty = 0;
    const lim = Math.min(60, v.idxs.length);
    for (let i = 0; i < lim; i++) {
      for (let c = 0; c < v.cols.length; c++) {
        if (S.getVal(v.idxs[i], v.cols[c]) !== undefined) nonEmpty++;
      }
    }
    return { rows: v.idxs.length, cols: v.cols.length, nonEmpty };
  }, { warmup: 1, runs: 5 });
  console.log('  ingest_wide50k:', results.ingest_wide50k.medianMs, 'ms', JSON.stringify(results.ingest_wide50k.check));

  results.derive_wide50k = benchSync(() => {
    const d = C.deriveAll(C.normalizeRows(parsedWide), 'layered');
    return { rows: d.rows.length, cols: d.columns.length };
  }, { warmup: 1, runs: 5 });
  console.log('  derive_wide50k (no JSON.parse):', results.derive_wide50k.medianMs, 'ms');

  // 3. Mode switch on wide50k (layered -> badge -> flatten)
  S.state.mode = 'layered';
  S.requestConvert(datasets.wide50kText);
  results.mode_switch_wide50k = benchSync(() => {
    S.state.mode = 'badge';
    S.recomputeDerived();
    const c1 = S.state.columns.length;
    S.state.mode = 'flatten';
    S.recomputeDerived();
    const c2 = S.state.columns.length;
    return { badgeCols: c1, flattenCols: c2 };
  }, { warmup: 1, runs: 5 });
  console.log('  mode_switch_wide50k (badge+flatten):', results.mode_switch_wide50k.medianMs, 'ms', JSON.stringify(results.mode_switch_wide50k.check));

  // 4. Full-text search on nested10k (warm corpus, fresh query each run — no same-term memoization!)
  S.state.mode = 'layered';
  S.requestConvert(datasets.nested10kText);
  if (isV2) { S.state.search = '__warmup__'; S.currentView(); }
  {
    const times = [];
    let check;
    for (let i = 0; i < 7; i++) {
      S.state.search = '__reset_' + i; S.currentView();
      const t0 = performance.now();
      S.state.search = 'priority-vip-target';
      const v = S.currentView();
      times.push(performance.now() - t0);
      check = { hits: v.idxs.length };
    }
    results.search_nested10k_rare = { ...stats(times), check };
  }
  console.log('  search_nested10k_rare (warm corpus, fresh query):', results.search_nested10k_rare.medianMs, 'ms', JSON.stringify(results.search_nested10k_rare.check));

  // 5. Full-text search on wide50k: cold first query + warm fresh rare + warm fresh common + 3-keystroke incremental
  S.state.mode = 'layered';
  if (isV2) {
    const coldTimes = [];
    for (let i = 0; i < 3; i++) {
      S.requestConvert(datasets.wide50kText);
      const t0 = performance.now();
      S.state.search = 'needle-999-critical';
      S.currentView();
      coldTimes.push(performance.now() - t0);
    }
    results.search_wide50k_cold_first = stats(coldTimes);
    console.log('  search_wide50k_cold_first (corpus build + query):', results.search_wide50k_cold_first.medianMs, 'ms');
  }
  S.requestConvert(datasets.wide50kText);
  S.state.search = '__warmup__'; S.currentView();

  {
    const times = [];
    let check;
    for (let i = 0; i < 7; i++) {
      S.state.search = '__reset_' + i; S.currentView();
      const t0 = performance.now();
      S.state.search = 'needle-999-critical';
      const v = S.currentView();
      times.push(performance.now() - t0);
      check = { hits: v.idxs.length };
    }
    results.search_wide50k_rare = { ...stats(times), check };
    console.log('  search_wide50k_rare (warm corpus, fresh query):', results.search_wide50k_rare.medianMs, 'ms', JSON.stringify(check));
  }
  {
    const times = [];
    let check;
    for (let i = 0; i < 7; i++) {
      S.state.search = '__reset_' + i; S.currentView();
      const t0 = performance.now();
      S.state.search = '上海';
      const v = S.currentView();
      times.push(performance.now() - t0);
      check = { hits: v.idxs.length };
    }
    results.search_wide50k_common = { ...stats(times), check };
    console.log('  search_wide50k_common (warm corpus, fresh query):', results.search_wide50k_common.medianMs, 'ms', JSON.stringify(check));
  }
  {
    const times = [];
    let check;
    for (let i = 0; i < 5; i++) {
      S.state.search = '__reset_' + i; S.currentView();
      const t0 = performance.now();
      S.state.search = 'needle';
      const h1 = S.currentView().idxs.length;
      S.state.search = 'needle-999';
      const h2 = S.currentView().idxs.length;
      S.state.search = 'needle-999-critical';
      const h3 = S.currentView().idxs.length;
      times.push(performance.now() - t0);
      check = { h1, h2, h3 };
    }
    results.search_wide50k_incremental = { ...stats(times), check };
    console.log('  search_wide50k_incremental (3 keystrokes):', results.search_wide50k_incremental.medianMs, 'ms', JSON.stringify(check));
  }
  // 每行都有 REQ- 开头的编号，继续输入 z 后全部失配，避免只测少量候选行。
  {
    const times = [];
    let check;
    for (let i = 0; i < 5; i++) {
      S.state.search = 'REQ-';
      const before = S.currentView().idxs.length;
      S.state.search = 'REQ-z';
      const start = performance.now();
      const after = S.currentView().idxs.length;
      times.push(performance.now() - start);
      check = { before, after };
    }
    results.search_wide50k_all_to_none = { ...stats(times), check };
    console.log('  search_wide50k_all_to_none:', results.search_wide50k_all_to_none.medianMs, 'ms', JSON.stringify(check));
  }
  S.state.search = '';

  // 6. Sorting on wide50k: report BOTH cold first sort AND interactive flip/warm sort honestly!
  const clearColCache = col => {
    if (isV2) {
      const m = S.state.colMeta.get(col);
      if (m) { m.ascOrder = m.descOrder = m.dict = null; }
    }
  };
  {
    const coldNum = [], flipNum = [];
    let cCheck, fCheck;
    for (let i = 0; i < 5; i++) {
      clearColCache('amount');
      let t0 = performance.now();
      S.state.sort = { col: 'amount', dir: 1 };
      let v = S.currentView();
      coldNum.push(performance.now() - t0);
      cCheck = { first: S.getVal(v.idxs[0], 'amount'), last: S.getVal(v.idxs[v.idxs.length - 1], 'amount'), n: v.idxs.length };

      t0 = performance.now();
      S.state.sort = { col: 'amount', dir: -1 };
      v = S.currentView();
      flipNum.push(performance.now() - t0);
      fCheck = { first: S.getVal(v.idxs[0], 'amount'), last: S.getVal(v.idxs[v.idxs.length - 1], 'amount') };
    }
    results.sort_wide50k_numeric_asc = { ...stats(coldNum), check: cCheck };
    results.sort_wide50k_numeric_flip = { ...stats(flipNum), check: fCheck };
    console.log('  sort_wide50k_numeric_asc (cold):', results.sort_wide50k_numeric_asc.medianMs, 'ms', JSON.stringify(cCheck));
    console.log('  sort_wide50k_numeric_flip (asc->desc):', results.sort_wide50k_numeric_flip.medianMs, 'ms', JSON.stringify(fCheck));
  }
  {
    const coldLow = [], warmLow = [];
    let check;
    for (let i = 0; i < 5; i++) {
      clearColCache('department');
      let t0 = performance.now();
      S.state.sort = { col: 'department', dir: 1 };
      let v = S.currentView();
      coldLow.push(performance.now() - t0);
      check = { first: S.getVal(v.idxs[0], 'department'), last: S.getVal(v.idxs[v.idxs.length - 1], 'department') };

      t0 = performance.now();
      S.state.sort = { col: 'department', dir: -1 };
      S.currentView();
      warmLow.push(performance.now() - t0);
    }
    results.sort_wide50k_string_lowcard = { ...stats(coldLow), check };
    results.sort_wide50k_string_lowcard_flip = stats(warmLow);
    console.log('  sort_wide50k_string_lowcard (cold):', results.sort_wide50k_string_lowcard.medianMs, 'ms | flip:', results.sort_wide50k_string_lowcard_flip.medianMs, 'ms', JSON.stringify(check));
  }
  {
    const coldHigh = [], flipHigh = [];
    let check;
    for (let i = 0; i < 3; i++) {
      clearColCache('reqId');
      let t0 = performance.now();
      S.state.sort = { col: 'reqId', dir: 1 };
      let v = S.currentView();
      coldHigh.push(performance.now() - t0);
      check = { first: S.getVal(v.idxs[0], 'reqId'), last: S.getVal(v.idxs[v.idxs.length - 1], 'reqId') };

      t0 = performance.now();
      S.state.sort = { col: 'reqId', dir: -1 };
      S.currentView();
      flipHigh.push(performance.now() - t0);
    }
    results.sort_wide50k_string_highcard = { ...stats(coldHigh), check };
    results.sort_wide50k_string_highcard_flip = stats(flipHigh);
    console.log('  sort_wide50k_string_highcard (cold):', results.sort_wide50k_string_highcard.medianMs, 'ms | flip:', results.sort_wide50k_string_highcard_flip.medianMs, 'ms', JSON.stringify(check));
  }
  S.state.sort = { col: null, dir: 0 };

  // 7. Column filter & facet value counting (cold + warm/cached)
  if (isV2) {
    const lowCold = [], highCold = [];
    for (let i = 0; i < 5; i++) {
      clearColCache('department');
      const t0 = performance.now();
      S.columnFacets('department', { limit: 500 });
      lowCold.push(performance.now() - t0);
    }
    results.facets_wide50k_lowcard_cold = stats(lowCold);
    results.facets_wide50k_lowcard = benchSync(() => {
      const f = S.columnFacets('department', { limit: 500 });
      return { uniqueCount: f.total, topCount: f.items[0].count };
    }, { warmup: 1, runs: 7 });
    console.log('  facets_wide50k_lowcard: warm', results.facets_wide50k_lowcard.medianMs, 'ms | cold', results.facets_wide50k_lowcard_cold.medianMs, 'ms', JSON.stringify(results.facets_wide50k_lowcard.check));

    for (let i = 0; i < 3; i++) {
      clearColCache('reqId');
      const t0 = performance.now();
      S.columnFacets('reqId', { limit: 500 });
      highCold.push(performance.now() - t0);
    }
    results.facets_wide50k_highcard_cold = stats(highCold);
    results.facets_wide50k_highcard = benchSync(() => {
      const f = S.columnFacets('reqId', { limit: 500 });
      return { uniqueCount: f.total, first: f.items[0].label };
    }, { warmup: 1, runs: 7 });
    console.log('  facets_wide50k_highcard: warm', results.facets_wide50k_highcard.medianMs, 'ms | cold', results.facets_wide50k_highcard_cold.medianMs, 'ms', JSON.stringify(results.facets_wide50k_highcard.check));

    // Warm dict once, then measure filter + cascading facet
    S.columnFacets('department', { limit: 500 });
    S.columnFacets('remark', { limit: 500 });
    S.columnFacets('status', { limit: 500 });
    results.filter_apply_and_cascade_wide50k = benchSync(() => {
      S.state.colFilters = {
        department: { contains: '', off: new Set(['仓储部', '运输部', '客服部', '研发部', '财务部']) },
        remark: { contains: 'timeout', off: new Set() },
      };
      const v = S.currentView();
      const facets = S.columnFacets('status', { limit: 500 });
      S.resetFilters();
      return { matchedRows: v.idxs.length, statusFacets: facets.total };
    }, { warmup: 1, runs: 7 });
    console.log('  filter_apply_and_cascade_wide50k:', results.filter_apply_and_cascade_wide50k.medianMs, 'ms', JSON.stringify(results.filter_apply_and_cascade_wide50k.check));
  } else {
    results.facets_wide50k_lowcard = benchSync(() => {
      const items = S.filteredRowIdxs('department').map(i => S.effectiveRows()[i]);
      const u = C.uniqueValues(items, 'department');
      return { uniqueCount: u.length, topCount: u[0].count };
    }, { warmup: 1, runs: 7 });
    console.log('  facets_wide50k_lowcard:', results.facets_wide50k_lowcard.medianMs, 'ms', JSON.stringify(results.facets_wide50k_lowcard.check));

    results.facets_wide50k_highcard = benchSync(() => {
      const items = S.filteredRowIdxs('reqId').map(i => S.effectiveRows()[i]);
      const u = C.uniqueValues(items, 'reqId');
      return { uniqueCount: u.length, first: u[0].label };
    }, { warmup: 1, runs: 3 });
    console.log('  facets_wide50k_highcard:', results.facets_wide50k_highcard.medianMs, 'ms', JSON.stringify(results.facets_wide50k_highcard.check));

    results.filter_apply_and_cascade_wide50k = benchSync(() => {
      S.state.colFilters = {
        department: { contains: '', off: new Set(['仓储部', '运输部', '客服部', '研发部', '财务部']) },
        remark: { contains: 'timeout', off: new Set() },
      };
      const v = S.currentView();
      const items = S.filteredRowIdxs('status').map(i => S.effectiveRows()[i]);
      const facets = C.uniqueValues(items, 'status');
      S.resetFilters();
      return { matchedRows: v.idxs.length, statusFacets: facets.length };
    }, { warmup: 1, runs: 5 });
    console.log('  filter_apply_and_cascade_wide50k:', results.filter_apply_and_cascade_wide50k.medianMs, 'ms', JSON.stringify(results.filter_apply_and_cascade_wide50k.check));
  }

  // 8. numCols detection per render (v1 full scan vs v2 O(1) isNumCol)
  const wideView = S.currentView();
  results.numcols_scan_wide50k = benchSync(() => {
    const numCols = isV2
      ? new Set(wideView.cols.filter(c => S.isNumCol(c, wideView.idxs)))
      : new Set(wideView.cols.filter(c => {
          let hasNumber = false;
          for (const i of wideView.idxs) {
            const value = S.getVal(i, c);
            if (typeof value === 'number') hasNumber = true;
            else if (value !== undefined && value !== null) return false;
          }
          return hasNumber;
        }));
    return { numCols: numCols.size };
  }, { warmup: 1, runs: 7 });
  console.log('  numcols_scan_wide50k:', results.numcols_scan_wide50k.medianMs, 'ms', JSON.stringify(results.numcols_scan_wide50k.check));

  // 9. Editor syntax highlighting & line indexing
  if (isV2) {
    results.editor_highlight_fold_90kb = benchSync(() => {
      const text = datasets.editor90kbText;
      // v2 virtualizes 90KB (> 10KB) -> zero-split Int32Array line index + 55 visible lines!
      const idx = E.buildLineIndex(text);
      const end = Math.min(idx.count, 55);
      let html = '';
      for (let i = 0; i < end; i++) {
        const s = text.slice(idx.starts[i], i + 1 < idx.count ? idx.starts[i + 1] - 1 : text.length);
        html += C.highlightJson(s);
      }
      return { lines: idx.count, renderedLines: end, htmlBytes: html.length };
    }, { warmup: 1, runs: 7 });
    console.log('  editor_highlight_fold_90kb:', results.editor_highlight_fold_90kb.medianMs, 'ms', JSON.stringify(results.editor_highlight_fold_90kb.check));

    results.editor_index_and_scroll_5mb = benchSync(() => {
      const text = datasets.editor5mbText;
      const idx = E.buildLineIndex(text);
      let htmlBytes = 0;
      const winSize = 55;
      for (let step = 0; step < 20; step++) {
        const start = Math.floor((step / 20) * (idx.count - winSize));
        let chunk = '';
        for (let i = start; i < start + winSize; i++) {
          const s = text.slice(idx.starts[i], i + 1 < idx.count ? idx.starts[i + 1] - 1 : text.length);
          chunk += C.highlightJson(s);
        }
        htmlBytes += chunk.length;
      }
      return { lines: idx.count, htmlBytes };
    }, { warmup: 1, runs: 5 });
    console.log('  editor_index_and_scroll_5mb:', results.editor_index_and_scroll_5mb.medianMs, 'ms', JSON.stringify(results.editor_index_and_scroll_5mb.check));
  } else {
    results.editor_highlight_fold_90kb = benchSync(() => {
      const text = datasets.editor90kbText;
      const lines = text.split('\n');
      const ranges = foldRanges(text);
      const out = new Array(lines.length);
      for (let i = 0; i < lines.length; i++) out[i] = C.highlightJson(lines[i]);
      return { lines: lines.length, folds: ranges.size, htmlBytes: out.join('').length };
    }, { warmup: 1, runs: 5 });
    console.log('  editor_highlight_fold_90kb:', results.editor_highlight_fold_90kb.medianMs, 'ms', JSON.stringify(results.editor_highlight_fold_90kb.check));

    results.editor_index_and_scroll_5mb = benchSync(() => {
      const text = datasets.editor5mbText;
      const lines = text.split('\n');
      let htmlBytes = 0;
      const winSize = 55;
      for (let step = 0; step < 20; step++) {
        const start = Math.floor((step / 20) * (lines.length - winSize));
        let chunk = '';
        for (let i = start; i < start + winSize; i++) chunk += C.highlightJson(lines[i]);
        htmlBytes += chunk.length;
      }
      return { lines: lines.length, htmlBytes };
    }, { warmup: 1, runs: 5 });
    console.log('  editor_index_and_scroll_5mb:', results.editor_index_and_scroll_5mb.medianMs, 'ms', JSON.stringify(results.editor_index_and_scroll_5mb.check));
  }

  return results;
}

// ── Part 2: Real Headless Chrome Benchmarks (CDP over file://index.html) ─────
async function runChromeBenchmarks(datasets) {
  if (!fs.existsSync(CHROME)) {
    console.warn('Chrome not found at ' + CHROME + ', skipping browser benchmarks.');
    return null;
  }

  console.log('\n[Headless Chrome Benchmarks — file://index.html @ 1440x900]');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jt-bench-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    'about:blank',
  ], { stdio: 'ignore' });

  const cleanup = async () => {
    chrome.kill();
    await new Promise(res => { chrome.once('exit', res); setTimeout(res, 3000); });
    for (let i = 0; i < 5; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { await sleep(200); }
    }
  };

  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    let port = 0;
    for (let i = 0; i < 100 && !port; i++) {
      await sleep(100);
      try { port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch (e) {}
    }
    if (!port) throw new Error('Chrome failed to open DevTools port');

    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const target = targets.find(t => t.type === 'page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WebSocket failed')); });

    let seq = 0;
    const pending = new Map();
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
    };
    const send = (method, params) => new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
    const evaluate = async expression => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        const d = r.exceptionDetails;
        throw new Error('Page eval error: ' + ((d.exception && d.exception.description) || d.text));
      }
      return r.result.value;
    };

    await send('Page.enable');
    const pageUrl = 'file://' + path.join(ROOT, 'index.html');
    await send('Page.navigate', { url: pageUrl });
    for (let i = 0; i < 100; i++) {
      const ready = await evaluate('document.readyState === "complete" && typeof window.JT === "object"').catch(() => false);
      if (ready) break;
      await sleep(50);
    }

    // Install small timing helpers in page context (works across v1 & v2 DOM)
    await evaluate(`
      window.__bench = {
        nextPaint() {
          return new Promise(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now()))));
        },
        waitCondition(fn, timeout = 30000) {
          const start = performance.now();
          return new Promise((res, rej) => {
            function tick() {
              if (fn()) return res(performance.now());
              if (performance.now() - start > timeout) return rej(new Error('waitCondition timeout'));
              setTimeout(tick, 4);
            }
            tick();
          });
        },
        domCount(sel) {
          const el = sel ? document.querySelector(sel) : document.body;
          return el ? el.querySelectorAll('*').length : 0;
        },
        // Trigger conversion via real UI (disable autoConvert, set value, click Convert)
        async loadAndConvert(text, expectedRows) {
          const auto = document.getElementById('autoConvert');
          if (auto && auto.checked) { auto.click(); }
          const ta = document.getElementById('jsonInput');
          ta.value = text;
          const prevStats = document.getElementById('tableStats')?.textContent || '';
          const t0 = performance.now();
          document.getElementById('btnConvert').click();
          await this.waitCondition(() => {
            const st = document.getElementById('tableStats')?.textContent || '';
            return st.includes(expectedRows + ' 行') && document.querySelectorAll('#grid tbody tr:not(.tw-gap)').length > 0;
          });
          const tEnd = await this.nextPaint();
          return {
            ms: +(tEnd - t0).toFixed(3),
            tableDomNodes: this.domCount('#grid'),
            totalDomNodes: this.domCount(),
            renderedRows: document.querySelectorAll('#grid tbody tr:not(.tw-gap)').length,
          };
        },
      };
    `);

    const results = {};

    // Inject datasets via Runtime.callFunctionOn / global assignment chunked safely
    const setGlobalText = async (name, text) => {
      await evaluate(`window[${JSON.stringify(name)}] = ${JSON.stringify(text)}; true;`);
    };

    await setGlobalText('__ds_nested10k', datasets.nested10kText);
    await setGlobalText('__ds_wide50k', datasets.wide50kText);
    await setGlobalText('__ds_editor90kb', datasets.editor90kbText);
    await setGlobalText('__ds_editor5mb', datasets.editor5mbText);

    // 1. Ingest + first-frame paint on nested10k (3 runs)
    {
      const runs = [];
      let meta = null;
      for (let r = 0; r < 3; r++) {
        await evaluate(`document.getElementById('btnClear').click();`);
        await evaluate(`window.__bench.nextPaint()`);
        const res = await evaluate(`window.__bench.loadAndConvert(window.__ds_nested10k, 10000)`);
        runs.push(res.ms);
        meta = res;
      }
      results.chrome_ingest_nested10k = { ...stats(runs), ...meta };
      console.log('  chrome_ingest_nested10k:', results.chrome_ingest_nested10k.medianMs, 'ms', `dom=${meta.tableDomNodes}`);
    }

    // 2. Ingest + first-frame paint on wide50k (3 runs)
    {
      const runs = [];
      let meta = null;
      for (let r = 0; r < 3; r++) {
        await evaluate(`document.getElementById('btnClear').click();`);
        await evaluate(`window.__bench.nextPaint()`);
        const res = await evaluate(`window.__bench.loadAndConvert(window.__ds_wide50k, 50000)`);
        runs.push(res.ms);
        meta = res;
      }
      results.chrome_ingest_wide50k = { ...stats(runs), ...meta };
      console.log('  chrome_ingest_wide50k:', results.chrome_ingest_wide50k.medianMs, 'ms', `dom=${meta.tableDomNodes}`);
    }

    // 3. UI Search on wide50k (warm corpus, fresh non-memoized query each run)
    {
      // Warm search corpus once on v2 so we measure interactive search (not same-term memoization)
      await evaluate(`(async () => { JT.store.state.search = '__warmup__'; JT.store.currentView(); JT.store.state.search = ''; JT.table.refresh(); await window.__bench.nextPaint(); })()`);
      const runs = [];
      let hits = 0;
      for (let r = 0; r < 5; r++) {
        const res = await evaluate(`(async () => {
          JT.store.state.search = '__reset_${r}'; JT.store.currentView();
          const t0 = performance.now();
          JT.store.state.search = 'needle-999-critical';
          JT.table.refresh();
          const tEnd = await window.__bench.nextPaint();
          const statsText = document.getElementById('tableStats').textContent;
          JT.store.state.search = '';
          JT.table.refresh();
          await window.__bench.nextPaint();
          return { ms: +(tEnd - t0).toFixed(3), statsText };
        })()`);
        runs.push(res.ms);
        hits = res.statsText;
      }
      results.chrome_search_wide50k = { ...stats(runs), statsText: hits };
      console.log('  chrome_search_wide50k:', results.chrome_search_wide50k.medianMs, 'ms', hits);
    }

    // 4. UI Column Sort on wide50k (numeric asc + desc, string asc)
    {
      const measureSortClick = async (colName) => {
        const ascRuns = [], descRuns = [];
        for (let r = 0; r < 3; r++) {
          // Reset sort first
          await evaluate(`(async () => { JT.store.state.sort = { col: null, dir: 0 }; JT.table.refresh(); await window.__bench.nextPaint(); })()`);
          const tAsc = await evaluate(`(async () => {
            const btn = document.querySelector('#grid thead th[data-col=${JSON.stringify(colName)}] .th-sort');
            const t0 = performance.now();
            btn.click();
            const tEnd = await window.__bench.nextPaint();
            return +(tEnd - t0).toFixed(3);
          })()`);
          ascRuns.push(tAsc);
          const tDesc = await evaluate(`(async () => {
            const btn = document.querySelector('#grid thead th[data-col=${JSON.stringify(colName)}] .th-sort');
            const t0 = performance.now();
            btn.click();
            const tEnd = await window.__bench.nextPaint();
            return +(tEnd - t0).toFixed(3);
          })()`);
          descRuns.push(tDesc);
        }
        await evaluate(`(async () => { JT.store.state.sort = { col: null, dir: 0 }; JT.table.refresh(); await window.__bench.nextPaint(); })()`);
        return { asc: stats(ascRuns), desc: stats(descRuns) };
      };
      const numSort = await measureSortClick('amount');
      results.chrome_sort_wide50k_num_asc = numSort.asc;
      results.chrome_sort_wide50k_num_desc = numSort.desc;
      console.log('  chrome_sort_wide50k_num_asc:', numSort.asc.medianMs, 'ms | desc:', numSort.desc.medianMs, 'ms');

      const strSort = await measureSortClick('department');
      results.chrome_sort_wide50k_str_asc = strSort.asc;
      results.chrome_sort_wide50k_str_desc = strSort.desc;
      console.log('  chrome_sort_wide50k_str_asc:', strSort.asc.medianMs, 'ms | desc:', strSort.desc.medianMs, 'ms');
    }

    // 5. UI Filter Popover Open (low-card & high-card) on wide50k
    {
      const measureFilterOpen = async (colName) => {
        const runs = [];
        for (let r = 0; r < 3; r++) {
          const ms = await evaluate(`(async () => {
            const btn = document.querySelector('#grid thead th[data-col=${JSON.stringify(colName)}] .th-filter');
            const t0 = performance.now();
            btn.click();
            const tEnd = await window.__bench.nextPaint();
            JT.popover.closeAllPopovers(false);
            await window.__bench.nextPaint();
            return +(tEnd - t0).toFixed(3);
          })()`);
          runs.push(ms);
        }
        return stats(runs);
      };
      results.chrome_filter_popover_lowcard = await measureFilterOpen('department');
      console.log('  chrome_filter_popover_lowcard:', results.chrome_filter_popover_lowcard.medianMs, 'ms');
      results.chrome_filter_popover_highcard = await measureFilterOpen('reqId');
      console.log('  chrome_filter_popover_highcard:', results.chrome_filter_popover_highcard.medianMs, 'ms');
    }

    // 6. Virtual Table Scroll Frame Cost on wide50k (30 scroll jumps covering small & large jumps)
    {
      const scrollRes = await evaluate(`(async () => {
        const wrap = document.getElementById('tableWrap');
        wrap.scrollTop = 0;
        await window.__bench.nextPaint();
        const maxScroll = Math.max(1000, wrap.scrollHeight - wrap.clientHeight);
        const times = [];
        // 15 large jumps + 15 small increments
        for (let i = 1; i <= 15; i++) {
          const target = Math.floor((i / 16) * maxScroll);
          const t0 = performance.now();
          wrap.scrollTop = target;
          JT.table.twRefresh();
          const tEnd = await window.__bench.nextPaint();
          times.push(tEnd - t0);
        }
        for (let i = 0; i < 15; i++) {
          const t0 = performance.now();
          wrap.scrollTop += 420; // > TW_KEEP rows to force window repaint
          JT.table.twRefresh();
          const tEnd = await window.__bench.nextPaint();
          times.push(tEnd - t0);
        }
        return times;
      })()`);
      results.chrome_table_scroll_frame_wide50k = stats(scrollRes);
      console.log('  chrome_table_scroll_frame_wide50k:', results.chrome_table_scroll_frame_wide50k.medianMs, 'ms (p95:', results.chrome_table_scroll_frame_wide50k.p95Ms, 'ms)');
    }

    // 7. Editor Highlight + Fold on 90KB (v1 non-virtualized threshold!)
    {
      const runs = [];
      let domNodes = 0;
      for (let r = 0; r < 3; r++) {
        const res = await evaluate(`(async () => {
          const ta = document.getElementById('jsonInput');
          ta.value = '';
          JT.editor.refreshHighlight(true);
          await window.__bench.nextPaint();
          ta.value = window.__ds_editor90kb;
          const t0 = performance.now();
          JT.editor.refreshHighlight(true);
          const tEnd = await window.__bench.nextPaint();
          return { ms: +(tEnd - t0).toFixed(3), hlDomNodes: window.__bench.domCount('#hlCode') };
        })()`);
        runs.push(res.ms);
        domNodes = res.hlDomNodes;
      }
      results.chrome_editor_highlight_90kb = { ...stats(runs), hlDomNodes: domNodes };
      console.log('  chrome_editor_highlight_90kb:', results.chrome_editor_highlight_90kb.medianMs, 'ms', `hlDomNodes=${domNodes}`);
    }

    // 8. Editor Load + Scroll on 5.5MB pretty JSON
    {
      const initRuns = [];
      for (let r = 0; r < 3; r++) {
        const ms = await evaluate(`(async () => {
          const ta = document.getElementById('jsonInput');
          ta.value = '';
          JT.editor.refreshHighlight(true);
          await window.__bench.nextPaint();
          ta.value = window.__ds_editor5mb;
          const t0 = performance.now();
          JT.editor.refreshHighlight(true);
          const tEnd = await window.__bench.nextPaint();
          return +(tEnd - t0).toFixed(3);
        })()`);
        initRuns.push(ms);
      }
      results.chrome_editor_load_5mb = stats(initRuns);
      console.log('  chrome_editor_load_5mb:', results.chrome_editor_load_5mb.medianMs, 'ms');

      const scrollTimes = await evaluate(`(async () => {
        const ta = document.getElementById('jsonInput');
        const hlCode = document.getElementById('hlCode');
        const maxScroll = Math.max(1000, ta.scrollHeight - ta.clientHeight);
        const times = [];
        for (let i = 1; i <= 20; i++) {
          const target = Math.floor((i / 21) * maxScroll);
          const t0 = performance.now();
          let updated;
          const mo = new MutationObserver(() => { if (updated) updated(); });
          const done = new Promise(res => {
            updated = () => { mo.disconnect(); res(); };
            setTimeout(() => { mo.disconnect(); res(); }, 100);
          });
          mo.observe(hlCode, { childList: true, subtree: true, characterData: true });
          ta.scrollTop = target;
          ta.dispatchEvent(new Event('scroll'));
          await done;
          const tEnd = await window.__bench.nextPaint();
          times.push(tEnd - t0);
        }
        return times;
      })()`);
      results.chrome_editor_scroll_5mb = stats(scrollTimes);
      console.log('  chrome_editor_scroll_5mb:', results.chrome_editor_scroll_5mb.medianMs, 'ms (p95:', results.chrome_editor_scroll_5mb.p95Ms, 'ms)');
    }

    ws.close();
    return results;
  } finally {
    await cleanup();
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  console.log('Generating deterministic benchmark datasets...');
  const tGen = performance.now();
  const nested10k = generateNested10k(10000);
  const nested10kText = JSON.stringify(nested10k);
  const wide50k = generateWide50k(50000);
  const wide50kText = JSON.stringify(wide50k);
  const editor90kbText = generateEditorJson(76000);
  const editor5mbText = generateEditorJson(4700000);
  console.log(
    `Datasets ready in ${(performance.now() - tGen).toFixed(0)}ms: ` +
    `nested10k=${(nested10kText.length / 1e6).toFixed(2)}MB, ` +
    `wide50k=${(wide50kText.length / 1e6).toFixed(2)}MB, ` +
    `editor90kb=${(editor90kbText.length / 1e3).toFixed(1)}KB, ` +
    `editor5mb=${(editor5mbText.length / 1e6).toFixed(2)}MB`
  );

  const datasets = { nested10kText, wide50kText, editor90kbText, editor5mbText };
  const codebase = measureCodebase();
  const nodeResults = runNodeBenchmarks(datasets);
  const chromeResults = runChrome ? await runChromeBenchmarks(datasets) : null;

  const report = {
    meta: {
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus()[0]?.model || 'unknown',
      datasets: {
        nested10k: { rows: 10000, bytes: Buffer.byteLength(nested10kText) },
        wide50k: { rows: 50000, bytes: Buffer.byteLength(wide50kText) },
        editor90kb: { bytes: Buffer.byteLength(editor90kbText), lines: editor90kbText.split('\n').length },
        editor5mb: { bytes: Buffer.byteLength(editor5mbText), lines: editor5mbText.split('\n').length },
      },
    },
    codebase,
    node: nodeResults,
    chrome: chromeResults,
  };

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    console.log('\nSaved benchmark report to:', outPath);
  }

  if (comparePath && fs.existsSync(comparePath)) {
    const base = JSON.parse(fs.readFileSync(comparePath, 'utf8'));
    console.log('\n=== Speedup Comparison vs ' + path.basename(comparePath) + ' ===');
    for (const section of ['node', 'chrome']) {
      if (!base[section] || !report[section]) continue;
      console.log(`\n[${section}]`);
      for (const [k, cur] of Object.entries(report[section])) {
        const b = base[section][k];
        if (!b || typeof b.medianMs !== 'number' || typeof cur.medianMs !== 'number') continue;
        const ratio = cur.medianMs > 0 ? b.medianMs / cur.medianMs : Infinity;
        console.log(`  ${k.padEnd(36)} ${String(b.medianMs).padStart(9)}ms -> ${String(cur.medianMs).padStart(9)}ms  (${ratio.toFixed(1)}x)`);
      }
    }
  }
})();
