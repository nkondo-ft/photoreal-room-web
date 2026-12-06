// node tools/mobile_test.mjs [glb] : phone-sized headless Chrome with touch. Checks that the page picks the phone data,
// the stick walks, the crouch button works, a one-finger drag turns, and reports memory (JS heap) and load time.
import puppeteer from 'puppeteer-core';
const glb = process.argv[2] || '';
const br = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const pg = await br.newPage(); pg.on('pageerror', (e) => console.log('PAGEERROR', e.message)); pg.on('console', (m) => { if (m.type() === 'error') console.log('[error]', m.text().slice(0, 200)); });
await pg.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true }); await pg.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1');
await pg.evaluateOnNewDocument(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /any-pointer: fine/.test(q) ? { matches: false, addEventListener() {}, removeEventListener() {} } : /pointer: coarse/.test(q) ? { matches: true, addEventListener() {}, removeEventListener() {} } : mm(q); });
const t0 = Date.now();
await pg.goto((process.env.BASE || 'http://localhost:5320/') + (glb ? '?glb=' + glb : ''), { waitUntil: 'load' });
await pg.waitForFunction('window.__ready || window.__error', { polling: 300, timeout: 300000 });
const pos = () => pg.evaluate(() => [...window.__camera.position.toArray().map((v) => +v.toFixed(3)), +window.__camera.rotation.y.toFixed(3)]);
const w = (ms) => new Promise((r) => setTimeout(r, ms));
const o = { readySec: +((Date.now() - t0) / 1000).toFixed(1), info: await pg.evaluate(() => ({ glb: performance.getEntriesByType('resource').map((e) => e.name.split('/').pop()).filter((n) => /glb/.test(n)), stick: !document.getElementById('stick').hidden, crouch: !document.getElementById('crouch').hidden, q: window.__quality() })) };
o.start = await pos();
const sb = await pg.evaluate(() => { const r = document.getElementById('stick').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
const cdp = await pg.target().createCDPSession();
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
await touch('touchStart', [sb]); await touch('touchMove', [[sb[0], sb[1] - 40]]); await w(1200); o.stickWalk = await pos(); await touch('touchEnd', []); await w(500);
await pg.tap('#crouch'); await w(800); o.crouched = await pos(); await pg.tap('#crouch'); await w(800); o.stood = await pos();
await touch('touchStart', [[250, 300]]); for (let i = 1; i <= 5; i++) await touch('touchMove', [[250 - i * 20, 300]]); await touch('touchEnd', []); await w(300); o.afterSwipe = await pos();
await w(4000);
await pg.evaluate(() => { window.gc && window.gc(); }); await w(500); o.held = await pg.evaluate(() => { const s = {}; window.__scene.traverse((m) => { if (!m.isMesh) return; const g = m.geometry; for (const [k, a] of Object.entries(g.attributes)) s[k] = (s[k] || 0) + (a.array ? a.array.byteLength : 0); if (g.index) s.index = (s.index || 0) + (g.index.array ? g.index.array.byteLength : 0); for (const [k, a] of Object.entries(g.userData.giState || {})) s['state_' + k] = (s['state_' + k] || 0) + a.byteLength; }); for (const k in s) s[k] = Math.round(s[k] / 1048576); return s; }); o.mem = await pg.evaluate(() => ({ jsHeapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, verts: window.__info().verts, textures: window.__info().textures, all: Math.round(window.__allStatesAt || 0) }));
console.log(JSON.stringify(o));
await br.close();
