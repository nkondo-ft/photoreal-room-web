// node tools/cap.mjs <url> <outdir> <prefix> view1,view2,...  [setupJs]
// Headless Chrome on the real GPU; each view: window.__view(name) (or a setup expression), screenshot 1920x1080.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const [url, outdir, prefix, views, setup] = process.argv.slice(2);
fs.mkdirSync(outdir, { recursive: true });
const br = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, protocolTimeout: 600000,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=1920,1080', '--hide-scrollbars'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 } });
const pg = await br.newPage();
pg.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warn') console.log('  [' + m.type() + '] ' + m.text().slice(0, 300)); });
pg.on('pageerror', (e) => console.log('  PAGEERROR ' + e.message));
const t0 = Date.now();
await pg.goto(url, { waitUntil: 'load', timeout: 300000 });
await pg.waitForFunction('window.__ready || window.__error', { timeout: 600000, polling: 300 });
const err = await pg.evaluate('window.__error'); if (err) { console.log('ERROR', err); await br.close(); process.exit(1); }
console.log('ready', ((Date.now() - t0) / 1000).toFixed(1) + 's');
if (setup) { const r = await pg.evaluate(setup); if (r !== undefined) console.log('setup', JSON.stringify(r)); }
for (const v of views.split(',')) {
  await pg.evaluate((v) => window.__capView(v), v).catch(async () => { await pg.evaluate((v) => window.__view(v), v); });
  await pg.evaluate(() => new Promise((r) => setTimeout(r, 50)));
  const f = `${outdir}/${prefix}_${v}.png`;
  await pg.screenshot({ path: f, type: 'png' });
  console.log('shot', f);
}
if (await pg.evaluate('typeof window.__info')) console.log(JSON.stringify(await pg.evaluate('window.__info && window.__info()')));
await br.close();
