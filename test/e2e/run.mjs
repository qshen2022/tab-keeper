// Drives the real extension and helper in a real Chrome with a throwaway profile and made-up tabs.
// Every website name leads to a page server in this test, and OpenAI is the fake one, so nothing leaves this computer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { fakeOpenAI } from '../fake-openai.ts';

const windows = process.platform === 'win32';

const root = path.join(import.meta.dirname, '../..'), data = path.join(import.meta.dirname, 'data');
const shots = process.env.SHOTS;
const load = f => JSON.parse(fs.readFileSync(path.join(data, f), 'utf8'));
const tabs = load('tabs_hard.json'), truth = load('truth_hard.json');
const GMAIL = ['https://mail.google.com/mail/u/0/#inbox/AAA', 'https://mail.google.com/mail/u/0/#inbox/BBB'];
const titles = { ...Object.fromEntries(tabs.map(t => [t.url, t.title])), [GMAIL[0]]: '周五聚餐 - Gmail', [GMAIL[1]]: '发票 - Gmail', 'https://new.example/ranking': 'Ranking offline eval notes', 'https://new.example/lone': 'Weather', 'https://secret-bank.example/a': 'Balance 12345', 'https://notes.example/kitchen-41': 'quick note', 'https://notes.example/taxes-87': 'quick note' };
const taskOf = new Map(tabs.map(t => [t.title, truth[t.id].task]));
taskOf.set('Ranking offline eval notes', 'search_rank');
const NAMES = { search_rank: '搜索排序', homepage_recs: 'Homepage recs', hiring: '招聘', sell_condo: 'Sell condo', rent_house: 'Rent house', hearing_aid: '助听器', bread: 'Bread', headphones: 'Headphones', visa: 'Visa' };
const known = task => task in NAMES;

// Answers from the answer key: this test is about moving tabs correctly, not about how clever the model is.
let merge = false;
const answer = ask => {
  const out = { existing: [], groups: [], other: [] }, byTask = Map.groupBy(ask.tabs, t => taskOf.get(t.title) ?? 'misc');
  for (const [task, members] of byTask) {
    const ids = members.map(t => t.id), home = ask.groups.find(g => g.name === NAMES[task] || g.name === 'Work' && ['search_rank', 'homepage_recs'].includes(task));
    if (!known(task)) out.other.push(...ids);
    else if (home) out.existing.push({ key: home.key, ids });
    else out.groups.push({ name: merge && ask.mode !== 'split' && ['search_rank', 'homepage_recs'].includes(task) ? 'Work' : NAMES[task], ids });
  }
  return out;
};

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-keeper-e2e-')), profile = path.join(temp, 'chrome'), appDir = path.join(temp, 'app dir 100% & 助手');
const ai = await fakeOpenAI({ answer });

// Every website name leads to this one page server on this computer.
const pem = f => path.join(temp, f);
execFileSync(windows ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe' : 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test', '-keyout', pem('key.pem'), '-out', pem('cert.pem')], { stdio: 'ignore' });
const web = https.createServer({ key: fs.readFileSync(pem('key.pem')), cert: fs.readFileSync(pem('cert.pem')) }, (req, res) => {
  res.writeHead(req.url === '/favicon.ico' ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><script>document.title = ${JSON.stringify(titles).replaceAll('<', '\\u003c')}[location.href] ?? location.hostname</script>`);
});
await new Promise(ready => web.listen(0, '127.0.0.1', ready));
execFileSync(process.execPath, [path.join(root, 'scripts/build.mjs')]);
const extension = path.join(root, 'dist/extension');

// Windows has one registry entry for all profiles, so this test borrows it and puts back what was there.
const KEY = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.tabkeeper.helper';
const reg = (...args) => { try { return execFileSync('reg', args, { encoding: 'utf8', stdio: 'pipe' }); } catch { return null; } };
const mine = windows ? reg('query', KEY, '/ve')?.match(/REG_SZ\s+(.+?)\r?\n/)?.[1] ?? null : null;
if (windows) reg('delete', KEY, '/f');
const putBack = () => { if (windows) { if (mine) reg('add', KEY, '/ve', '/t', 'REG_SZ', '/d', mine, '/f'); else reg('delete', KEY, '/f'); } };
process.on('exit', putBack);
process.on('SIGINT', () => process.exit(1));

const installed = process.argv.includes('--installed-chrome');   // test in the Chrome on this computer, still with a throwaway profile
async function launch() {
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: installed ? 'chrome' : 'chromium', ignoreDefaultArgs: installed ? ['--disable-extensions'] : [], headless: !process.env.HEADED, viewport: { width: 380, height: 900 },
    args: [...(installed ? ['--enable-unsafe-extension-debugging'] : [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]), `--host-resolver-rules=MAP * 127.0.0.1:${web.address().port}, EXCLUDE 127.0.0.1`, '--ignore-certificate-errors', '--lang=en-US', '--restore-last-session'],
    env: windows ? process.env : { HOME: os.homedir(), USER: os.userInfo().username, TMPDIR: os.tmpdir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
  });
  if (installed && !ctx.serviceWorkers().length) {   // the Chrome people use ignores --load-extension, so load it the way the extensions page does
    const cdp = await ctx.browser().newBrowserCDPSession();
    await cdp.send('Extensions.loadUnpacked', { path: extension });
  }
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  console.log(`--  Chrome ${ctx.browser().version()}`);
  const id = new URL(sw.url()).host;
  const panel = await ctx.newPage();
  panel.on('pageerror', e => { console.error('PANEL ERROR', e); process.exitCode = 1; });
  await panel.goto(`chrome-extension://${id}/panel.html`);
  return { ctx, sw, id, panel };
}
let { ctx, sw, id, panel } = await launch();

const strip = () => sw.evaluate(async () => {
  const groups = new Map((await chrome.tabGroups.query({})).map(g => [g.id, g]));
  return (await chrome.tabs.query({})).filter(t => !t.url.startsWith('chrome-extension:') && t.url !== 'about:blank').map(t => ({ id: t.id, url: t.url, title: t.title, pinned: t.pinned, group: groups.get(t.groupId)?.title.replace(/\u00a0\(\d+\)/, '') ?? null, color: groups.get(t.groupId)?.color ?? null }));
});
const until = async (what, test) => { for (let i = 0; i < 150; i++) { const v = await test(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error(`timed out: ${what}`); };
let lastBad;
const open = async urls => { for (let i = 0; i < urls.length; i += 10) await sw.evaluate(async list => { for (const url of list) await chrome.tabs.create({ url, active: false }); }, urls.slice(i, i + 10)); await until('titles', async () => { const bad = (await strip()).filter(t => titles[t.url] !== t.title); lastBad = bad.slice(0, 5); return !bad.length; }); };
const click = (text, scope = panel) => scope.getByRole('button', { name: text }).first().click();
const note = text => panel.locator('.note', { hasText: text }).first().waitFor({ timeout: 20000 });
const shot = async name => { if (shots) await panel.screenshot({ path: path.join(shots, `${name}.png`) }); };
const shape = s => s.map(({ id, group, color }) => [id, group, color]);
const step = name => console.log(`ok  ${name}`);

try {
  // ---- Without the helper ----
  await open([...tabs.map(t => t.url), ...GMAIL, 'https://secret-bank.example/a']);
  await panel.getByText(windows ? 'install.ps1' : 'install.sh').waitFor();
  await shot('1-no-helper');
  const first = await strip();
  assert.equal(first.length, 106);
  const userTabs = first.filter(t => t.url.includes('reddit.com')).slice(0, 2).map(t => t.id), pinnedId = first[10].id;
  await sw.evaluate(async ([ids, pin]) => { await chrome.tabs.update(pin, { pinned: true }); await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: ids }), { title: 'My own', color: 'grey' }); }, [userTabs, pinnedId]);
  const start = await strip();

  await click('Group by website');
  await note('website groups');
  let now = await strip();
  assert.ok(now.filter(t => t.group === 'docs.google.com').length > 2);
  assert.deepEqual(now.filter(t => t.group === 'My own').map(t => t.id), userTabs);
  await click('Undo');
  await note('Undone');
  assert.deepEqual(shape(await strip()), shape(start));
  step('no helper: groups by website, undo puts every tab back');
  await click('Group by website');
  await note('website groups');

  await panel.locator('#query').fill('助听器');
  await panel.locator('#results .tab').first().waitFor();
  assert.ok((await panel.locator('#results .title').allTextContents()).every(x => x.includes('助听器')));
  await panel.locator('#query').fill('');
  const dup = () => panel.getByRole('button', { name: /duplicate tabs?/ });
  assert.equal(await dup().count(), 0);
  step('no helper: Chinese search works, two Gmail messages are not duplicates');

  // ---- Install and sign in ----
  execFileSync(process.execPath, [path.join(root, 'scripts/install.mjs'), '--app-dir', appDir, '--chrome-dir', profile], { env: { ...process.env, PATH: `/opt/homebrew/bin:${process.env.PATH}` } });
  await build({ entryPoints: [path.join(import.meta.dirname, 'helper-entry.ts')], outfile: path.join(appDir, 'helper.mjs'), bundle: true, format: 'esm', platform: 'node', target: 'node22', define: { ENDPOINTS: JSON.stringify(ai.endpoints) } });
  await click('Check again');
  await panel.getByText('When you group tabs, their titles').waitFor();
  await shot('2-sign-in');
  await click('Continue with ChatGPT');
  await panel.locator('#welcome[open]').waitFor();
  await shot('3-welcome');
  await click('Got it', panel.locator('#welcome'));
  const callback = ctx.pages().find(p => p.url().startsWith('http://127.0.0.1'));
  assert.match(await callback.textContent('body'), /close this tab/);
  await callback.close();
  step('installs, finds the helper by itself, signs in');

  // ---- Group by task ----
  await panel.getByRole('button', { name: 'Group', exact: true }).waitFor();   // website groups do not count as sorted
  await click('Undo');
  await note('Undone');
  assert.deepEqual(shape(await strip()), shape(start));
  await panel.locator('#open-settings').click();
  await panel.locator('#exclude-site').fill('secret-bank.example');
  await click('Add', panel.locator('#settings'));
  await panel.locator('#excluded li').waitFor();
  assert.deepEqual(await panel.locator('#model option').allTextContents(), ['Recommended', 'GPT-6-Luna', 'GPT-6.1-Sol']);
  await shot('4-settings');
  await click('Back');
  merge = true;
  const before = await strip();
  ai.behavior.delayMs = 1500;
  await click(/^Group$/);
  await panel.locator('.busy').waitFor();
  await note('Put ');
  ai.behavior.delayMs = 0;
  const sorted = await strip();
  for (const t of sorted) {
    const task = taskOf.get(t.title);
    if (t.id === pinnedId) assert.ok(t.pinned && !t.group);
    else if (userTabs.includes(t.id)) assert.equal(t.group, 'My own');
    else assert.equal(t.group, !known(task) ? null : ['search_rank', 'homepage_recs'].includes(task) ? 'Work' : NAMES[task], t.title);
  }
  const looseLast = async () => { const all = await panel.evaluate(async () => (await chrome.tabs.query({ currentWindow: true })).filter(t => !t.pinned).map(t => t.groupId !== -1)); assert.ok(all.includes(true) && all.includes(false) && !all.slice(all.indexOf(false)).includes(true), 'ungrouped tabs are at the far right'); };
  await looseLast();
  const ask = ai.seen.asks.at(-1), sent = JSON.stringify(ai.seen.responses.at(-1));
  assert.deepEqual(Object.keys(ask.tabs[0]).sort(), ['id', 'site', 'title']);
  for (const secret of ['Balance 12345', 'secret-bank', '/d/1xPrEd', 'My own']) assert.ok(!sent.includes(secret), secret);
  await shot('5-grouped');
  step(`groups ${sorted.filter(t => t.group).length} of 106 tabs; pinned tabs, the person's own group and an excluded site are left alone`);
  await click('Undo');
  await note('Undone');
  assert.deepEqual(shape(await strip()), shape(before));
  step('undo puts every tab and group back exactly');
  await click(/^Group$/);
  await note('Put ');

  // ---- Split ----
  const work = panel.locator('section.set', { has: panel.getByRole('button', { name: /^Work/ }) });
  await click('Split', work);
  await note('Split into 2');
  now = await strip();
  assert.equal(now.filter(t => t.group === NAMES.search_rank).length, now.filter(t => taskOf.get(t.title) === 'search_rank' && !t.pinned).length);
  assert.ok(!now.some(t => t.group === 'Work'));
  await click('Undo');
  await note('Undone');
  assert.equal((await strip()).filter(t => t.group === 'Work').length, sorted.filter(t => t.group === 'Work').length);
  await click('Split', work);
  await note('Split into 2');
  step('splits a group, undo joins it again');

  // ---- New tabs on their own ----
  const draggedOut = (await strip()).find(t => t.group === NAMES.visa);
  await sw.evaluate(tab => chrome.tabs.ungroup(tab), draggedOut.id);
  await click('Turn on');
  const asksBefore = ai.seen.asks.length;
  await open(['https://new.example/ranking', 'https://new.example/lone']);
  const fire = () => sw.evaluate(() => chrome.alarms.create('place-new-tabs', { when: Date.now() + 50 }));
  await note('Placed 1 new tab');   // by itself, within seconds
  now = await strip();
  assert.equal(now.find(t => t.url.endsWith('/ranking')).group, NAMES.search_rank);
  assert.equal(now.find(t => t.url.endsWith('/lone')).group, null);
  assert.equal(now.find(t => t.id === draggedOut.id).group, null);
  assert.ok(!ai.seen.asks.at(-1).tabs.some(t => t.id === draggedOut.id));
  assert.ok(!ai.seen.asks.at(-1).groups.some(g => g.name === 'My own'));
  await fire();
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(ai.seen.asks.length, asksBefore + 1);
  // The page being read goes into a folded group: that group opens. A second question waits until a minute has passed.
  const rank = NAMES.search_rank, isFolded = () => sw.evaluate(async title => (await chrome.tabGroups.query({ title: `${title}*` }))[0].collapsed, rank);
  titles['https://new.example/ranking?2'] = 'Ranking offline eval notes';
  await sw.evaluate(async title => chrome.tabGroups.update((await chrome.tabGroups.query({ title: `${title}*` }))[0].id, { collapsed: true }), rank);
  assert.ok(await isFolded());
  const reading = await sw.evaluate(async windowId => (await chrome.tabs.create({ windowId, url: 'https://new.example/ranking?2' })).id, await panel.evaluate(async () => (await chrome.windows.getCurrent()).id));
  await new Promise(r => setTimeout(r, 6000));
  assert.equal(ai.seen.asks.length, asksBefore + 1);
  await sw.evaluate(() => chrome.storage.session.set({ autoLast: 0 }));
  await fire();
  await until('second', async () => (await strip()).find(t => t.id === reading).group === rank);
  await until('unfolded', async () => !await isFolded());
  await sw.evaluate(async id => { await chrome.tabs.remove(id); const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, auto: false } }); await chrome.alarms.clear('place-new-tabs'); }, reading);
  await panel.bringToFront();
  step('places a new tab by itself; does not touch a tab taken out by hand; does not ask again when nothing is new');

  // ---- Folding the groups that are not in use ----
  const openGroups = () => sw.evaluate(async () => (await chrome.tabGroups.query({ collapsed: false })).map(g => g.title.replace(/\u00a0\(\d+\)/, '')).sort());
  const goTo = title => sw.evaluate(async title => { const [g] = await chrome.tabGroups.query({ title: `${title}*` }); await chrome.tabs.update((await chrome.tabs.query({ groupId: g.id }))[0].id, { active: true }); }, title);
  const foldAll = collapsed => sw.evaluate(async collapsed => { for (const g of await chrome.tabGroups.query({})) await chrome.tabGroups.update(g.id, { collapsed }); }, collapsed);
  const pause = () => new Promise(r => setTimeout(r, 1000));
  await foldAll(false);
  assert.ok((await openGroups()).length > 3);
  await goTo(rank);
  await until('others folded', async () => (await openGroups()).join() === rank);
  await goTo('My own');
  await until('only the next one open', async () => (await openGroups()).join() === 'My own');
  await sw.evaluate(async title => chrome.tabGroups.update((await chrome.tabGroups.query({ title: `${title}*` }))[0].id, { collapsed: false }), rank);
  await pause();
  assert.deepEqual(await openGroups(), ['My own', rank].sort());   // opened by hand to look inside: stays open
  await panel.bringToFront();   // a tab in no group
  await until('all folded', async () => !(await openGroups()).length);
  // Folded groups show how many tabs they have; the panel, the search and the records keep the plain name.
  const named = () => sw.evaluate(async () => Promise.all((await chrome.tabGroups.query({})).map(async g => [g.title, g.collapsed, (await chrome.tabs.query({ groupId: g.id })).length])));
  const nbsp = '\u00a0', counted = async () => (await named()).every(([title, folded, n]) => folded ? title.endsWith(`${nbsp}(${n})`) && title.split(nbsp).length === 2 : !title.includes(nbsp));
  await until('numbers shown', counted);
  const [mine] = (await named()).filter(([title]) => title.startsWith('My own'));
  assert.deepEqual(mine, [`My own${nbsp}(2)`, true, 2]);
  const extra = await sw.evaluate(async () => { const [g] = await chrome.tabGroups.query({ title: 'My own*' }); const t = await chrome.tabs.create({ url: 'https://new.example/lone', active: false, windowId: g.windowId }); await chrome.tabs.group({ groupId: g.id, tabIds: t.id }); return t.id; });
  await until('one more', async () => (await named()).some(([title]) => title === `My own${nbsp}(3)`));
  await sw.evaluate(tab => chrome.tabs.remove(tab), extra);
  await until('one less', async () => (await named()).some(([title]) => title === `My own${nbsp}(2)`));
  assert.ok(!(await panel.locator('main').textContent()).includes(`${nbsp}(`));
  assert.ok((await panel.evaluate(async () => (await chrome.storage.local.get('own')).own)).every(o => !o.title.includes(nbsp)));
  await panel.locator('#open-settings').click();
  assert.ok(await panel.locator('#fold').isChecked());
  await panel.locator('#fold').scrollIntoViewIfNeeded();
  await shot('5b-fold-setting');
  await panel.locator('#count').uncheck();
  await until('numbers gone', async () => (await named()).every(([title]) => !title.includes(nbsp)));
  await panel.locator('#count').check();
  await until('numbers back', counted);
  await panel.locator('#fold').uncheck();
  await click('Back');
  await foldAll(false);
  const opened = await openGroups();
  await goTo(rank);
  await pause();
  assert.deepEqual(await openGroups(), opened);
  await panel.locator('#open-settings').click();
  await panel.locator('#fold').check();
  await click('Back');
  await panel.bringToFront();
  await until('all folded again', async () => !(await openGroups()).length);
  await until('numbers again', counted);
  step('switching to a tab folds every other group; a group opened by hand stays open; can be turned off');
  step('a folded group shows its number of tabs, which follows along and goes away when it opens');

  // ---- Failure changes nothing ----
  await open(['https://docs.google.com/document/d/another/edit'].map(u => (titles[u] = 'Another', u)));
  const calm = shape(await strip());
  ai.behavior.stream = () => [{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }];
  await click('Regroup');
  await note('usage limit');
  await shot('6-limit');
  assert.deepEqual(shape(await strip()), calm);
  ai.behavior.stream = null;
  merge = false;
  step('at the usage limit nothing moves, and the panel says why');

  // ---- Duplicates ----
  const copy = tabs.find(t => taskOf.get(t.title) === 'bread').url;
  const copied = `${copy}${copy.includes('?') ? '&' : '?'}utm_source=x`;
  titles[copied] = titles[copy];
  await open([copied]);
  await dup().waitFor();
  await until('badge', async () => (await sw.evaluate(() => chrome.action.getBadgeText({}))) === '1');
  const notes = ['https://notes.example/kitchen-41', 'https://notes.example/taxes-87'];
  await open(notes);
  const copies = panel.locator('section.set', { has: dup() }).locator('.tab'), sameTitle = panel.locator('section.set', { has: panel.getByRole('button', { name: /^Same title/ }) });
  assert.deepEqual(await copies.locator('.quiet').allTextContents(), ['Keep', 'Duplicate']);   // shown without opening anything
  await click(/^Same title/);
  await until('same title', async () => (await sameTitle.locator('.tab').count()) === 2);
  assert.deepEqual(await sameTitle.locator('.tab .quiet').allTextContents(), ['/kitchen-41', '/taxes-87']);
  await shot('7-duplicates');
  const n = (await strip()).length;
  await click('Close duplicates');
  await note('Closed 1 duplicate');
  assert.equal((await strip()).length, n - 1);
  assert.equal((await strip()).filter(t => t.url.startsWith(copy)).length, 1);
  assert.equal((await strip()).filter(t => notes.includes(t.url)).length, 2);
  await sw.evaluate(async urls => chrome.tabs.remove((await chrome.tabs.query({})).filter(t => urls.includes(t.url)).map(t => t.id)), notes);
  step('shows which copy stays and closes the other; only points out pages that share a title');

  // ---- Several windows ----
  const layout = () => panel.evaluate(async () => {
    const groups = new Map((await chrome.tabGroups.query({})).map(g => [g.id, g]));
    return (await chrome.windows.getAll({ populate: true })).map(w => w.tabs.filter(t => t.url !== 'chrome://newtab/').map(t => [t.url, t.pinned, groups.get(t.groupId)?.title.replace(/\u00a0\(\d+\)/, '') ?? null, groups.get(t.groupId)?.color ?? null].join(' '))).map(w => w.sort()).sort((a, b) => b.length - a.length);
  });
  const W = { rank: 'https://two.example/rank', pin: 'https://two.example/pin', mine1: 'https://two.example/mine1', mine2: 'https://two.example/mine2', odd: 'https://three.example/odd' };
  Object.assign(titles, { [W.rank]: 'Ranking offline eval notes', [W.pin]: 'Radio', [W.mine1]: 'Mine 1', [W.mine2]: 'Mine 2', [W.odd]: 'Odd one' });
  await panel.evaluate(async ([W, copy, headphones]) => {
    const two = await chrome.windows.create({ url: [W.pin, W.rank, W.mine1, W.mine2, copy], focused: false }), three = await chrome.windows.create({ url: [W.odd, copy], focused: false });
    await chrome.tabs.create({ windowId: three.id, active: false });
    const all = async () => [...await chrome.tabs.query({ windowId: two.id }), ...await chrome.tabs.query({ windowId: three.id })];
    while ((await all()).some(t => !t.url || t.pendingUrl || t.status !== 'complete')) await new Promise(r => setTimeout(r, 100));
    const idOf = async url => (await all()).find(t => t.url === url).id;
    await chrome.tabs.update(await idOf(W.pin), { pinned: true });
    await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: [await idOf(W.mine1), await idOf(W.mine2)], createProperties: { windowId: two.id } }), { title: 'Keep me', color: 'grey' });
    await chrome.tabGroups.move((await chrome.tabGroups.query({ title: `${headphones}*` }))[0].id, { windowId: two.id, index: -1 });
  }, [W, copy, NAMES.headphones]);
  const apart = await layout();
  assert.equal(apart.length, 3);
  const copiesOpen = async () => (await layout()).flat().filter(x => x.startsWith(`${copy} `)).length;
  assert.equal(await copiesOpen(), 3);
  ai.behavior.stream = () => [{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }];
  await click('Regroup');
  await note('Closed 2 duplicates (kept in Saved). You have reached a ChatGPT usage limit');
  assert.equal((await layout()).length, 3);       // a failed question moves nothing; the copies are closed all the same
  assert.equal(await copiesOpen(), 1);
  await click('Undo');
  await note('Undone');
  assert.deepEqual(await layout(), apart);
  ai.behavior.stream = null;
  await click('Regroup');
  await note('Closed 2 duplicates');
  await note('Brought 3 windows together');
  await shot('9-merged');
  await looseLast();
  const together = await layout(), find = url => together[0].find(x => x.startsWith(`${url} `));
  assert.equal(together.length, 1);
  assert.equal(await copiesOpen(), 1);
  assert.match(find(W.pin), / true /);
  assert.ok(find(W.rank).includes(` ${NAMES.search_rank} `) && find(W.mine1).includes(' Keep me grey') && find(W.mine2).includes(' Keep me grey'));
  assert.equal(together[0].filter(x => x.includes(` ${NAMES.headphones} `)).length, apart.flat().filter(x => x.includes(` ${NAMES.headphones} `)).length);
  await click('Undo');
  await note('Undone');
  assert.deepEqual(await layout(), apart);
  step('one click closes copies and brings 3 windows together; one undo puts all of it back');
  await click('Regroup');
  await note('Brought 3 windows together');
  const draws = await panel.evaluate(async () => { let n = 0; const o = new MutationObserver(() => n++); o.observe(document.querySelector('main'), { childList: true }); await new Promise(r => setTimeout(r, 1500)); return n; });
  assert.ok(draws < 4, `the panel keeps drawing: ${draws}`);

  // ---- Save, close, restart Chrome, open again ----
  const aid = (await strip()).filter(t => t.group === NAMES.hearing_aid);
  const section = panel.locator('section.set', { has: panel.getByRole('button', { name: new RegExp(`^${NAMES.hearing_aid}`) }) });
  await click('Save and close', section);
  await click(`Close ${aid.length} tabs?`, section);
  await note(`Saved and closed ${aid.length} tabs`);
  assert.ok(!(await strip()).some(t => t.group === NAMES.hearing_aid));
  const left = await strip();
  await new Promise(r => setTimeout(r, 1500));
  await ctx.close();
  ({ ctx, sw, id, panel } = await launch());
  await until('session restored', async () => (await strip()).length >= left.length);
  await panel.evaluate(async () => {   // Chrome also brought back the old panel page
    const me = (await chrome.tabs.getCurrent()).id;
    await chrome.tabs.remove((await chrome.tabs.query({})).filter(t => (t.url || t.pendingUrl) === location.href && t.id !== me).map(t => t.id));
  });
  step(`closed and started Chrome again: ${(await strip()).length} tabs came back`);

  const own = await panel.evaluate(async () => (await chrome.storage.local.get('own')).own.length);
  assert.ok(own > 0);
  await click('Regroup');
  await note(/Put|None of these/);
  const again = new Set(ai.seen.asks.at(-1).tabs.map(t => t.title)), rest = await strip();
  assert.ok(rest.filter(t => t.group === NAMES.search_rank).every(t => again.has(t.title)) && !rest.filter(t => t.group === 'My own').some(t => again.has(t.title)));
  assert.equal(new Set(rest.filter(t => t.group).map(t => t.group)).size, rest.reduce((ids, t) => t.group ? ids.add(`${t.group} ${t.color}`) : ids, new Set()).size);   // no second group with the same name
  const folded = await sw.evaluate(async () => (await chrome.tabGroups.query({})).filter(g => !/^(My own|Keep me)/.test(g.title)).map(g => g.collapsed));
  assert.ok(folded.length > 3 && folded.every(Boolean));
  // Choices in Settings: language, own rules, and grouping by website.
  assert.match(ai.seen.responses.at(-1).instructions, /always in English/);
  await panel.locator('#open-settings').click();
  await panel.locator('#language').selectOption('zh-CN');
  await panel.locator('#advanced summary').click();
  await panel.locator('#size').selectOption('few');
  await panel.locator('#rules').fill('Keep each client apart');
  await panel.locator('#rules').blur();
  await shot('10-advanced');
  await click('Back');
  const earlier = ai.seen.asks.length;
  await click('Regroup');
  await until('asked again', () => ai.seen.asks.length > earlier);
  await until('finished', async () => !await sw.evaluate(async () => (await chrome.storage.session.get('job')).job));   // the panel may not have drawn the start yet
  await note(/Put|None of these/);
  for (const part of ['always in 简体中文', 'few, big groups', 'Keep each client apart']) assert.ok(ai.seen.responses.at(-1).instructions.includes(part), part);
  const asked = ai.seen.asks.length, beforeSites = shape(await strip());
  await panel.locator('#open-settings').click();
  await panel.locator('#by').selectOption('site');
  await panel.locator('#rules').waitFor({ state: 'hidden' });
  await click('Back');
  await click(/^Group$/);
  await note('website groups');
  const bySite = await strip();
  assert.equal(ai.seen.asks.length, asked);
  assert.ok(bySite.some(t => t.group === 'docs.google.com') && !bySite.some(t => t.group === NAMES.search_rank) && bySite.some(t => t.group === 'My own'));
  await click('Undo');
  await note('Undone');
  assert.deepEqual(shape(await strip()).map(x => x[1]), beforeSites.map(x => x[1]));
  await panel.locator('#open-settings').click();
  await panel.locator('#by').selectOption('task');
  await click('Back');
  step('uses the chosen language, size and own rules; groups by website without asking the AI');
  step('after the restart it still knows its own groups, sorts them again, and folds them');

  await panel.locator('#query').fill('助听器');
  await panel.locator('#results .tab').first().waitFor();
  assert.ok((await panel.locator('#results .quiet').allTextContents()).includes('Saved'));
  await shot('7-search');
  await panel.locator('#query').fill('');
  await panel.locator('#view-saved').click();
  await panel.getByRole('button', { name: 'Export' }).waitFor();
  await shot('8-saved');
  const [download] = await Promise.all([panel.waitForEvent('download'), click('Export')]);
  const exported = fs.readFileSync(await download.path(), 'utf8');
  assert.ok(aid.every(t => exported.includes(t.title.replaceAll('&', '&#38;'))));
  const saved = panel.locator('section.set', { has: panel.getByRole('button', { name: new RegExp(`^${NAMES.hearing_aid}`) }) });
  await click('Open all', saved);
  await until('restored', async () => { const x = (await strip()).filter(t => t.group === NAMES.hearing_aid); return x.length === aid.length && x.every(t => t.url); });
  assert.deepEqual((await strip()).filter(t => t.group === NAMES.hearing_aid).map(t => t.url), aid.map(t => t.url));
  await saved.waitFor({ state: 'detached' });
  step(`opened the saved group again: ${aid.length} of ${aid.length} tabs, same order, same group`);

  // ---- Closing every tab of a window ----
  const closed = await panel.evaluate(async () => {
    const w = await chrome.windows.create({ url: ['https://new.example/lone', 'https://mail.google.com/mail/u/0/#inbox/AAA'], focused: false });
    let all = [];
    while (all.length < 2 || all.some(t => !t.url || t.pendingUrl || t.status !== 'complete')) all = await chrome.tabs.query({ windowId: w.id });
    await chrome.runtime.sendMessage({ do: 'shelve', windowId: w.id, tabIds: all.map(t => t.id) });
    const left = await chrome.tabs.query({ windowId: w.id });
    await chrome.runtime.sendMessage({ do: 'undo', windowId: w.id });
    const back = await chrome.tabs.query({ windowId: w.id });
    await chrome.windows.remove(w.id);
    return [left.length, left[0].pendingUrl || left[0].url, back.length];
  });
  assert.deepEqual(closed, [1, 'chrome://newtab/', 3]);
  step('closing every tab leaves a window with one new tab, and undo opens them again');

  await panel.locator('#view-open').click();
  await panel.locator('#open-settings').click();
  await click('Sign out', panel.locator('#settings'));
  await panel.locator('#settings').getByRole('button', { name: 'Continue with ChatGPT' }).waitFor();
  assert.equal(ai.seen.revoked.length, 1);
  step('signs out and ends the session');

  execFileSync(process.execPath, [path.join(root, 'scripts/uninstall.mjs'), '--app-dir', path.join(temp, 'nowhere'), '--chrome-dir', profile]);
  await click('Back');
  await panel.evaluate(() => chrome.runtime.sendMessage({ do: 'refresh' }));
  await panel.getByText(windows ? 'install.ps1' : 'install.sh').waitFor();
  step('uninstalling brings back the install instructions');
  assert.deepEqual(ai.seen.problems, []);
} catch (e) {
  console.error(e, lastBad);
  process.exitCode = 1;
  await shot('failure');
} finally {
  await ctx.close();
  ai.close();
  web.closeAllConnections();
  web.close();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
