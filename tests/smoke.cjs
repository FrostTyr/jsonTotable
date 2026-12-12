#!/usr/bin/env node
'use strict';
/* 冒烟测试的运行器：驱动无头 Chrome，以 file:// 打开 index.html?smoke=1（与双击打开是同一种情形），
   按真实时间等页面内的测试（tests/smoke.js）跑完，再用真实的按键 / 鼠标事件补几项页面内模拟不了的行为。
   零依赖：只需要 Node 22+（用到内置的 fetch 和 WebSocket）和 Chrome。
   全部通过时退出码为 0。
   用法：node tests/smoke.cjs [页面所在目录的地址，默认 file:// 项目目录] */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const base = (process.argv[2] || 'file://' + path.resolve(__dirname, '..')).replace(/\/$/, '');
const PAGE = base + '/index.html?smoke=1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const KEYS = { ArrowRight: 39, ArrowLeft: 37, Enter: 13, Escape: 27 };

(async () => {
  if (typeof fetch !== 'function' || typeof WebSocket !== 'function') {
    throw new Error('这个运行器需要 Node 22 或更高版本（用到内置的 fetch 和 WebSocket）');
  }
  if (!fs.existsSync(CHROME)) throw new Error('找不到 Chrome：' + CHROME + '（可用环境变量 CHROME 指定路径）');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jt-smoke-'));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1280,800',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  // 收尾：等 Chrome 退出再删临时目录（它可能还在往里写；偶尔删不掉也无妨，那本来就是临时目录）
  const finish = async code => {
    chrome.kill();
    await new Promise(res => { chrome.once('exit', res); setTimeout(res, 3000); });
    for (let i = 0; i < 5; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { await sleep(200); }
    }
    process.exit(code);
  };

  let failed = 0;
  const report = (ok, name, detail) => {
    if (!ok) failed++;
    console.log((ok ? '  ok    ' : '  FAIL  ') + name + (ok ? '' : '\n          ' + detail));
  };

  try {
    // Chrome 把实际用的调试端口写在这个文件的第一行
    const portFile = path.join(profile, 'DevToolsActivePort');
    let port = 0;
    for (let i = 0; i < 100 && !port; i++) {
      await sleep(100);
      try { port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch (e) { /* 还没写好 */ }
    }
    if (!port) throw new Error('Chrome 没有开出调试端口');
    const target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(t => t.type === 'page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('连不上调试通道')); });

    let seq = 0;
    const pending = new Map();
    const consoleErrors = [];
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'uncaught exception');
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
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
        throw new Error('页面内执行出错：' + ((d.exception && d.exception.description) || d.text));
      }
      return r.result.value;
    };
    const key = async k => {
      const event = { key: k, code: k, windowsVirtualKeyCode: KEYS[k] };
      await send('Input.dispatchKeyEvent', { ...event, type: 'keyDown', ...(k === 'Enter' ? { text: '\r' } : {}) });
      await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
    };
    // buttons 是"当前按着哪些键"：按下和拖动过程中必须如实带上，否则浏览器不认为鼠标处于按下状态，
    // 依赖"活动指针"的行为（比如拖动分隔条时的指针捕获）就不会发生
    const mouse = (type, x, y, pressed, extra) =>
      send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', buttons: pressed ? 1 : 0 }, extra || {}));
    const press = async (x, y, clickCount) => {
      await mouse('mousePressed', x, y, true, { clickCount });
      await mouse('mouseReleased', x, y, false, { clickCount });
    };
    const center = sel => evaluate('(() => { const r = document.querySelector(' + JSON.stringify(sel) + ').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()');
    const dividerPoint = () => center('#divider');

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: PAGE });

    // ① 页面内的测试。按真实时间等：Worker 解析、防抖定时器都按真实节奏进行
    let verdict = '';
    for (let i = 0; i < 600 && !verdict; i++) {
      await sleep(100);
      verdict = await evaluate('document.documentElement.dataset.smoke || ""').catch(() => '');
    }
    if (!verdict) throw new Error('60 秒内没有拿到测试结果：页面可能没有加载完整，或脚本出错了');
    const inPageFailed = await evaluate('(document.getElementById("smokeLog").textContent.match(/^  FAIL  /gm) || []).length');
    failed += inPageFailed;
    console.log(await evaluate('document.getElementById("smokeLog").textContent'));
    // 结果框留着会挡住后面的鼠标操作，记下结果后收起
    await evaluate('document.getElementById("smokeLog").remove()');

    // ② 真实输入：这些行为依赖浏览器的默认处理，页面内用 dispatchEvent 模拟不出来
    console.log('真实按键 / 鼠标：');
    await evaluate('document.querySelector(\'.seg input[value="layered"]\').focus()');
    await key('ArrowRight');
    report(await evaluate('JT.store.state.mode') === 'flatten', '方向键切换视图（分层 → 平铺）', 'mode 没有随方向键变化');
    await key('ArrowLeft');
    report(await evaluate('JT.store.state.mode') === 'layered', '方向键切换视图（平铺 → 分层）', 'mode 没有随方向键变化');

    await evaluate('document.getElementById("divider").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))');
    const divider = await dividerPoint();
    const width = await evaluate('document.getElementById("main").clientWidth');
    await mouse('mousePressed', divider.x, divider.y, true, { clickCount: 1 });
    await mouse('mouseMoved', divider.x + width * 0.14, divider.y, true);
    await mouse('mouseReleased', divider.x + width * 0.14, divider.y, false, { clickCount: 1 });
    const dragged = await evaluate('parseFloat(document.getElementById("paneSource").style.width)');
    report(Math.abs(dragged - 46) < 1.5, '鼠标拖动分隔条改变编辑区宽度', '宽度为 ' + dragged + '%');
    const divider2 = await dividerPoint();
    await press(divider2.x, divider2.y, 1);
    await press(divider2.x, divider2.y, 2);
    report(await evaluate('document.getElementById("paneSource").style.width') === '32%', '双击分隔条复位', '宽度没有回到 32%');

    // 双击单元格复制：剪贴板在无头环境里不可用，先把写入剪贴板的调用接到一个变量上
    await evaluate([
      'Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: t => { window.__copied = t; return Promise.resolve(); } } });',
      'window.__copied = null;',
      'document.getElementById("jsonInput").value = \'[{"城市":"北京","人口":21},{"城市":"上海","人口":24}]\';',
      'JT.store.requestConvert(document.getElementById("jsonInput").value);',
      'document.querySelector(\'#grid thead th[data-col] .th-sort\').focus();',
      '1',
    ].join('\n'));
    await key('Enter');
    report(await evaluate('document.activeElement.matches(".th-sort") && JT.store.state.sort.dir === 1'),
      '键盘升序后保留原列焦点', '排序或焦点不正确');
    await key('Enter');
    report(await evaluate('document.activeElement.matches(".th-sort") && JT.store.state.sort.dir === -1'),
      '连续按回车切换同列降序', '排序或焦点不正确');
    const cell = await center('#grid tbody tr:not(.tw-gap) td:nth-child(2)');
    await press(cell.x, cell.y, 1);
    await press(cell.x, cell.y, 2);
    const copied = await evaluate('window.__copied');
    report(copied === '上海', '双击单元格复制内容（降序后首行是「上海」）', '复制到的是 ' + JSON.stringify(copied));
    const clickSelector = async selector => {
      const point = await center(selector);
      await press(point.x, point.y, 1);
    };
    await clickSelector('#btnExpandPane');
    await clickSelector('#grid tbody tr.rec td:last-child');
    await clickSelector('#btnExpandPane');
    report(await evaluate('document.querySelector("#hl .j-source")?.textContent === "24" && document.getElementById("sourceLocation").textContent === "第 2 行 · 人口"'),
      '收起输入区时选中单元格，再用鼠标展开仍能定位', '展开时丢失原文定位');
    report(consoleErrors.length === 0, '全程零控制台错误与未捕获异常', consoleErrors.join(' | '));

    console.log(failed ? '\n共 ' + failed + ' 项失败' : '\n全部通过');
    await finish(failed ? 1 : 0);
  } catch (e) {
    console.error('运行失败：' + e.message);
    await finish(2);
  }
})();
