// node tools/walk_test.mjs : headless check of the controls (WASD walk, C crouch, no turning without a drag, no Q/E)
import puppeteer from 'puppeteer-core';
const br = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--window-size=1280,720'], defaultViewport: { width: 1280, height: 720 } });
const pg = await br.newPage(); pg.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await pg.goto('http://localhost:5320/', { waitUntil: 'load' }); await pg.waitForFunction('window.__ready || window.__error', { polling: 300, timeout: 300000 });
const pos = () => pg.evaluate(() => [...window.__camera.position.toArray().map((v) => +v.toFixed(3)), +window.__camera.rotation.y.toFixed(3)]);
const w = (ms) => new Promise((r) => setTimeout(r, ms));
const o = { start: await pos() };
await pg.mouse.move(400, 300); await pg.mouse.move(800, 300); await w(300); o.hoverNoTurn = await pos();
await pg.keyboard.down('KeyW'); await w(400); o.walking = await pos(); await w(600); await pg.keyboard.up('KeyW'); await w(600); o.afterW = await pos();
await pg.keyboard.down('KeyC'); await w(800); o.crouch = await pos(); await pg.keyboard.up('KeyC'); await w(800); o.stand = await pos();
await pg.keyboard.down('KeyQ'); await w(500); await pg.keyboard.up('KeyQ'); o.afterQ = await pos();
await pg.mouse.move(600, 360); await pg.mouse.down(); await pg.mouse.move(700, 360, { steps: 5 }); await pg.mouse.up(); await w(200); o.afterDrag = await pos();
o.lock = await pg.evaluate(() => !!document.pointerLockElement);
// a state click while the others may still load
await pg.click('#ui button[data-state="night"]'); await w(2500); o.night = await pg.evaluate(() => document.querySelector('#ui [aria-pressed="true"]').textContent);
console.log(JSON.stringify(o, null, 1));
await br.close();
