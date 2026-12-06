// node tools/load_timeline.mjs <port> <url> <mbps> : where the first-load time goes (resource timings vs first frame)
const [port, url, mbps] = process.argv.slice(2);
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); const page = list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const wait = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.emulateNetworkConditions', +mbps ? { offline: false, latency: 20, downloadThroughput: mbps * 1e6 / 8, uploadThroughput: 20e6 / 8 } : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await send('Page.navigate', { url: 'about:blank' }); await sleep(1000); await send('Page.navigate', { url });
for (let i = 0; i < 1200; i++) { await sleep(250); if (await ev('!!(window.__allStatesAt || window.__error)').catch(() => false)) break; }
const r = await ev(`({ ready: Math.round(window.__readyAt), all: Math.round(window.__allStatesAt), res: performance.getEntriesByType('resource').filter(e => /data|assets|draco/.test(e.name)).map(e => [e.name.split('/').pop().slice(0, 28), Math.round(e.startTime), Math.round(e.responseEnd), Math.round(e.transferSize / 1e5) / 10]) })`);
console.log('ready', r.ready, 'all states', r.all); for (const x of r.res) console.log(x.join('\t'));
process.exit(0);
