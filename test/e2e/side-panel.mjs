// Run by hand after `npm run build`: node test/e2e/side-panel.mjs. A Chrome window appears; leave it in front.
// Opens the real side panel in the installed Chrome with a throwaway profile and checks when it closes.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { chromium } from 'playwright';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-hide-'));
const web = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<title>Page ${q.url}</title><body style="height:800px"><h1>made-up page</h1>`); }); await new Promise(r => web.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${web.address().port}`;
const ctx = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, viewport: null, ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1100,800'] });
try {
  const cdp = await ctx.browser().newBrowserCDPSession(); await cdp.send('Extensions.loadUnpacked', { path: path.join(import.meta.dirname, '../../dist/extension') });
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker'), id = new URL(sw.url()).host;
  const page = ctx.pages()[0]; await page.goto(`${base}/one`);
  const opener = await ctx.newPage(); await opener.goto(`chrome-extension://${id}/panel.html`);
  await opener.evaluate(() => { const b = document.createElement('button'); b.id = 'open-it'; b.textContent = 'open'; b.style = 'position:fixed;top:0;left:0;z-index:99'; document.body.append(b); chrome.windows.getCurrent().then(w => { b.onclick = () => chrome.sidePanel.open({ windowId: w.id }); }); });
  await opener.waitForTimeout(500);
  const all = async () => (await cdp.send('Target.getTargets', { filter: [{}] })).targetInfos.filter(t => t.url.endsWith('/panel.html') && t.type !== 'service_worker');
  const own = new Set((await all()).map(t => t.targetId));
  const side = async () => (await all()).find(t => !own.has(t.targetId));
  const wait = async (want, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (!!await side() === want) return +((Date.now() - t) / 1000).toFixed(1); await new Promise(r => setTimeout(r, 100)); } return null; };
  const open = async () => { await opener.bringToFront(); await opener.click('#open-it'); if (await wait(true, 5000) === null) throw new Error('side panel did not open'); await new Promise(r => setTimeout(r, 1200)); const t = await side(); const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: false });
    let n = 0; const call = (method, params = {}) => new Promise((ok, bad) => { const my = ++n; const on = e => { if (e.sessionId !== sessionId) return; const m = JSON.parse(e.message); if (m.id !== my) return; cdp.off('Target.receivedMessageFromTarget', on); m.error ? bad(new Error(m.error.message)) : ok(m.result); }; cdp.on('Target.receivedMessageFromTarget', on); cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: my, method, params }) }).catch(() => ok(null)); });
    const js = async expression => (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))?.result?.value;
    const click = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
    return { js, click }; };
  let p = await open();
  await p.click(120, 30); await new Promise(r => setTimeout(r, 300));
  console.log('panel has focus after a click in it:', await p.js('document.hasFocus()'), '| in a tab:', await p.js('chrome.tabs.getCurrent().then(t => !!t)'));
  const focused = () => opener.evaluate(async () => (await chrome.windows.getCurrent()).focused);
  console.log('test window in front:', await focused());
  const toPage = () => opener.bringToFront();   // really moves the focus to the page, which a simulated click does not
  await toPage();
  console.log('back to the page -> closed after', await wait(false, 5000), 's | window in front:', await focused());
  p = await open(); await p.click(120, 30);
  await p.js("chrome.storage.session.set({ job: { kind: 'organize', windowId: 1, at: 0 } })");
  await toPage();
  console.log('while working it stays:', await wait(false, 2500) === null);
  await opener.evaluate(() => chrome.storage.session.set({ job: null }));
  console.log('work done -> closed after', await wait(false, 8000), 's');
  p = await open();
  await p.js("[...document.querySelectorAll('.go')].find(b => b.title.includes('/one')).click()");
  console.log('open a tab from the panel -> closed after', await wait(false, 4000), 's');
  await opener.evaluate(() => chrome.storage.local.set({ settings: { auto: false, model: null, excluded: [], welcomed: true, autoOffered: true, stayOpen: true } }));
  p = await open(); await p.click(120, 30); await toPage();
  console.log('switched off -> stays open:', await wait(false, 2500) === null);
} catch (e) { console.error(String(e)); process.exitCode = 1; } finally { await ctx.close(); web.close(); fs.rmSync(dir, { recursive: true, force: true }); }
