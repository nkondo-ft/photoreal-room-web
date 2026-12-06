// node tools/compare.mjs <port> <label> <glb> [mbps,...]
// Drives a Chrome started with --remote-debugging-port (see tools/compare_chrome.ps1):
//   load time from navigation to the first frame (cache off; optional network throttling in Mbps),
//   GPU memory of that Chrome's GPU process (Windows "GPU Process Memory" counters, dedicated + shared),
//   frames per second at three views x two times of day after the quality watcher has settled.
import { execFileSync } from 'node:child_process';
const [port, label, glb, mbpsList = ''] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const wait = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 900000 })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const userDir = { 9334: 'chrome_igpu', 9335: 'chrome_dgpu' }[port];
function gpuMem() {
  const ps = `$p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${userDir}*' -and $_.CommandLine -like '*--type=gpu-process*' } | Select-Object -First 1;
if (-not $p) { 'none'; exit }
$c = Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage','\\GPU Process Memory(*)\\Shared Usage' -ErrorAction SilentlyContinue;
$d = ($c.CounterSamples | Where-Object { $_.Path -like "*pid_$($p.ProcessId)_*dedicated usage" } | Measure-Object CookedValue -Sum).Sum;
$s = ($c.CounterSamples | Where-Object { $_.Path -like "*pid_$($p.ProcessId)_*shared usage" } | Measure-Object CookedValue -Sum).Sum;
'{0} {1}' -f [math]::Round($d/1MB), [math]::Round($s/1MB)`;
  const out = execFileSync('powershell', ['-NoProfile', '-Command', ps]).toString().trim();
  const [d, s] = out.split(' ').map(Number); return { dedicatedMB: d, sharedMB: s };
}
await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true }); await send('Runtime.enable'); await send('Page.enable');
// BASE=http://localhost:5322/ : the built page (PNG-packed data, like the Artifact host) served by tools/static.mjs
const url = `${process.env.BASE || 'http://localhost:5320/'}?glb=${glb}`;
const res = { label, glb, load: {} };
async function loadOnce(mbps) {
  await send('Network.emulateNetworkConditions', mbps ? { offline: false, latency: 20, downloadThroughput: mbps * 1e6 / 8, uploadThroughput: 20e6 / 8 } : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await send('Page.navigate', { url: 'about:blank' }); await sleep(1500);
  const t0 = Date.now();
  await send('Page.navigate', { url });
  let ready = null;
  for (let i = 0; i < 2400; i++) { await sleep(250); ready = await evaluate('window.__readyAt ? Math.round(window.__readyAt) : (window.__error ? -1 : 0)').catch(() => 0); if (ready) break; }
  return { pageToFirstFrameMs: ready, wallMs: Date.now() - t0 };
}
for (const m of mbpsList.split(',').filter(Boolean).map(Number)) res.load[m + 'Mbps'] = await loadOnce(m);
res.load.local = await loadOnce(0);          // last: leaves the page loaded without throttling
await sleep(15000);                          // quality watcher settles, uploads finish
res.gpuMemory = gpuMem();
res.fps = await evaluate(`(async () => {
  const fps = async (ms) => { let n = 0, t0 = performance.now(), worst = 0, last = t0; await new Promise(res => { const f = (t) => { n++; worst = Math.max(worst, t - last); last = t; if (t - t0 < ms) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); }); return +(n * 1000 / (performance.now() - t0)).toFixed(1); };
  const out = {};
  for (const st of ['lowsun', 'night']) { window.__state(st); for (const v of ['desk', 'shelf', 'close']) { window.__view(v); await fps(3000); out[st + '_' + v] = await fps(4000); } }
  out.quality = window.__quality(); out.jsHeapMB = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null;
  const gl = window.__renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info'); out.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?';
  return out;
})()`);
console.log(JSON.stringify(res));
process.exit(0);
