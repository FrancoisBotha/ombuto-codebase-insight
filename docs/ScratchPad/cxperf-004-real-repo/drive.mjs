// CXPERF-004: drive the running app over the DevTools protocol.
// Opens Complexity, switches presets, asks the Help context, and measures
// how long the main process stalls (IPC round trip of a trivial call).
import fs from 'node:fs';
const PORT = process.argv[2] ?? '9333';
const [FNS, OW1020, OW1530] = (process.argv[3] ?? '22,985/1,894/1,123').split('/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let targets;
for (let i = 0; i < 120; i++) {
  try {
    targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    if (targets.some((t) => t.type === 'page' && t.url.includes('index.html'))) break;
  } catch {}
  await sleep(500);
}
const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expression) => {
  const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 500));
  return m.result?.result?.value;
};
const shot = async (file) => {
  const m = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(file, Buffer.from(m.result.data, 'base64'));
};

// In-page helpers: a probe that pings main every 5 ms and records the worst
// round trip, plus a renderer frame-gap probe.
await evaluate(`(() => {
  window.__cx = {
    probe(ms) {
      let stop = false, maxIpc = 0, maxFrame = 0, last = performance.now(), n = 0;
      const ipc = (async () => { while (!stop) { const t = performance.now(); await window.insight.getAppInfo(); maxIpc = Math.max(maxIpc, performance.now() - t); n++; await new Promise(r => setTimeout(r, 5)); } })();
      const raf = () => { const t = performance.now(); maxFrame = Math.max(maxFrame, t - last); last = t; if (!stop) requestAnimationFrame(raf); };
      requestAnimationFrame(raf);
      return { async end() { stop = true; await ipc; return { maxIpcMs: +maxIpc.toFixed(1), maxFrameGapMs: +maxFrame.toFixed(1), pings: n }; } };
    },
    async waitFor(pred, timeout = 300000) { const t0 = performance.now(); while (!pred()) { if (performance.now() - t0 > timeout) throw new Error('timeout'); await new Promise(r => setTimeout(r, 2)); } return performance.now() - t0; },
    text: () => document.body.innerText,
  };
  return true;
})()`);

// Wait for the repo to be open and ready (sidebar enabled, not indexing).
const ready = await evaluate(`(async () => {
  await window.__cx.waitFor(() => [...document.querySelectorAll('.om-board-item')].some(e => e.textContent.trim().startsWith('Complexity')), 600000);
  await new Promise(r => setTimeout(r, 4000));
  return document.title + ' | ' + document.body.innerText.slice(0, 300);
})()`);
console.log('ready:', ready.replace(/\s+/g, ' '));

const results = {};
// 1. Open Complexity.
results.open = await evaluate(`(async () => {
  const el = [...document.querySelectorAll('.om-board-item')].find(e => e.textContent.trim().startsWith('Complexity'));
  const p = window.__cx.probe();
  const t0 = performance.now();
  el.click();
  await window.__cx.waitFor(() => /Loading…/.test(document.body.innerText) || document.body.innerText.includes(${JSON.stringify(FNS)}));
  await window.__cx.waitFor(() => !/Loading…/.test(document.body.innerText) && document.body.innerText.includes(${JSON.stringify(FNS)}));
  const ms = performance.now() - t0;
  await new Promise(r => setTimeout(r, 300));
  return { msToFullScreen: +ms.toFixed(1), ...(await p.end()) };
})()`);
console.log('open Complexity:', results.open);
await shot('C:/tmp/cxperf004/complexity-10-20.png');
results.text1020 = await evaluate('window.__cx.text()');

// 2. Switch presets: 15 / 30 then back to 10 / 20, twice.
const switchTo = async (label, expect) => evaluate(`(async () => {
  const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)});
  const p = window.__cx.probe();
  const t0 = performance.now();
  btn.click();
  await window.__cx.waitFor(() => document.body.innerText.includes(${JSON.stringify(expect)}) && !/Loading…/.test(document.body.innerText));
  const ms = performance.now() - t0;
  await new Promise(r => setTimeout(r, 300));
  return { label: ${JSON.stringify(label)}, msToUpdated: +ms.toFixed(1), ...(await p.end()) };
})()`);
results.switches = [];
results.switches.push(await switchTo('15 / 30', OW1530));
await shot('C:/tmp/cxperf004/complexity-15-30.png');
results.text1530 = await evaluate('window.__cx.text()');
results.switches.push(await switchTo('10 / 20', OW1020));
results.switches.push(await switchTo('15 / 30', OW1530));
results.switches.push(await switchTo('10 / 20', OW1020));
for (const s of results.switches) console.log('switch:', s);

// 3. Help context for the Complexity screen (what Help builds before asking the model).
results.help = await evaluate(`(async () => {
  const p = window.__cx.probe();
  const runs = [];
  let ctx;
  for (let i = 0; i < 3; i++) { const t0 = performance.now(); ctx = await window.insight.help.context({ screen: 'complexity' }); runs.push(+(performance.now() - t0).toFixed(1)); }
  await new Promise(r => setTimeout(r, 200));
  return { runsMs: runs, facts: ctx?.facts, textChars: ctx?.text?.length ?? 0, ...(await p.end()) };
})()`);
console.log('help context:', JSON.stringify(results.help));

fs.writeFileSync('C:/tmp/cxperf004/app-results.json', JSON.stringify(results, null, 2));
ws.close();
