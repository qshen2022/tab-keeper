import { TabKeeperError } from '../shared/protocol.ts';
import { forgetOldRestored } from './archive.ts';
import { extraCopies, findDuplicates } from './duplicates.ts';
import { clearUndone, countTabs, foldOthers, groupChanged, markConsidered, mergeWindows, notConsidered, ownGroups, place, placeBySite, regroup, regroupBySite, sortable, sortableEverywhere, split, tabChangedGroup, undoArrange, undoMerge } from './groups.ts';
import { callHelper } from './helper.ts';
import { plain } from './names.ts';
import type { Request } from './requests.ts';
import { shelve, unshelve } from './shelf.ts';
import { editSession, local, queue, session, setSession, t } from './state.ts';
import type { JobKind, Undo } from './state.ts';

declare const BUILD: string;
const AUTO = 'place-new-tabs';
const AUTO_QUIET_MS = 4000;       // wait until pages stop loading, so several new tabs make one question
const AUTO_GAP_MS = 60_000;       // at most one question a minute, to go easy on the person's ChatGPT plan
const AUTO_ALARM_MS = 30_000;     // Chrome's shortest alarm; it takes over if this worker was stopped in between
const AUTO_PAUSE_MS = 30 * 60_000;
const FOLD_AFTER_MS = 250;        // lets a click end first, so the tab does not slide away under the pointer

const ask = queue();   // one question to the AI at a time
let signingIn: AbortController | null = null;

/** After an update on disk, load it while the side panel is closed. Doing it when the panel opens would close the panel again. */
let checked = 0;
async function loadUpdate(): Promise<void> {
  if (Date.now() - checked < 1000) return;
  checked = Date.now();
  const onDisk = await fetch(chrome.runtime.getURL('build.txt')).then(r => r.ok ? r.text() : BUILD, () => BUILD);
  if (onDisk === BUILD || await session('job') || (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL', 'TAB'] })).length) return;
  if ((await chrome.storage.local.get('reloadedFor')).reloadedFor === onDisk) return;   // once for each version, never in a loop
  await chrome.storage.local.set({ reloadedFor: onDisk });
  chrome.runtime.reload();
}
void loadUpdate();
chrome.tabs.onActivated.addListener(() => void loadUpdate());

// ---- What the panel shows ----

const tell = (windowId: number | null, text: string) => setSession({ notice: { text, error: null, detail: null, windowId, at: Date.now() } });

async function tellError(windowId: number | null, e: unknown): Promise<void> {
  console.error('tab-keeper:', e instanceof TabKeeperError ? e.message : e);
  const error = e instanceof TabKeeperError ? e.code : 'failed';
  if (error === 'cancelled') return;
  await setSession({ notice: { text: t(`error_${error.replaceAll('-', '_')}`), error, detail: e instanceof TabKeeperError ? e.detail ?? null : String(e), windowId, at: Date.now() } });
  if (['not-installed', 'not-signed-in', 'plan-not-enabled'].includes(error)) await refreshHelper();
}

async function during(kind: JobKind, windowId: number | null, work: () => Promise<void>): Promise<void> {
  await setSession({ job: { kind, windowId, at: Date.now() }, ...(kind === 'auto' ? {} : { notice: null }) });
  try {
    await work();
  } catch (e) {
    await tellError(windowId, e);
    if (kind === 'auto') throw e;
  } finally {
    await setSession({ job: null });
  }
}

async function refreshHelper(): Promise<void> {
  try {
    await setSession({ helper: { state: 'ready', status: await callHelper('status', {}) } });
  } catch (e) {
    await setSession({ helper: { state: 'missing', status: null } });
    if (!(e instanceof TabKeeperError && e.code === 'not-installed')) console.error('tab-keeper:', e);
  }
}

// ---- Actions from the panel ----

/** Saves and closes every copy but one, in all windows. Returns how many were closed. */
async function closeDuplicates(windowId: number, run: string): Promise<number> {
  const extras = extraCopies(findDuplicates(await chrome.tabs.query({ windowType: 'normal' })));
  let closed = 0;
  for (const [from, tabs] of Map.groupBy(extras, x => x.windowId)) closed += (await shelve(windowId, tabs.map(x => x.id!), { run, from })).closed;
  return closed;
}

const windowCount = async () => (await chrome.windows.getAll({ windowTypes: ['normal'] })).length;
/** "Closed 3 duplicates. Brought 2 windows together. ..." */
const summary = (closed: number, windows: number, rest: string) => [closed && t('closed_duplicates', closed), windows > 1 && t('merged', windows), rest].filter(Boolean).join(' ');

/** Closes copies, brings all windows into this one and sorts every tab again, in the way chosen in Settings. */
async function organizeAll(windowId: number): Promise<void> {
  const bySite = (await local('settings')).by === 'site' || !(await session('helper')).status?.planEnabled;
  const run = crypto.randomUUID(), closed = await closeDuplicates(windowId, run), windows = await windowCount();
  const tabs = await sortableEverywhere(windowId);
  if (!tabs.length) {
    await mergeWindows(windowId, run);
    return tell(windowId, summary(closed, windows, closed || windows > 1 ? '' : t('nothing_to_sort')));
  }
  const r = await (bySite ? regroupBySite : regroup)(windowId, tabs, run).catch(async e => {
    await tellError(windowId, e);
    if (closed) await editSession('notice', n => n && { ...n, text: `${t('closed_duplicates', closed)} ${n.text}` });
    return null;
  });
  if (!r) return;
  await clearUndone(tabs);
  await markConsidered(tabs);
  await tell(windowId, summary(closed, windows, !r.tabs ? t('nothing_fits') : bySite ? t('sorted_by_site', r.tabs, r.groups) : t('sorted', r.tabs, r.groups, r.left)));
}

async function splitGroup(groupId: number): Promise<void> {
  const { windowId } = await chrome.tabGroups.get(groupId);
  const r = await split(groupId);
  await tell(windowId, r?.tabs ? t('split_done', r.groups) : t('split_none'));
}

async function undo(windowId: number): Promise<void> {
  const step = (await session('undo')).findLast(s => s.windowId === windowId);
  if (!step) return;
  const all = (await session('undo')).filter(s => step.run ? s.run === step.run : same(s, step)).reverse();
  await editSession('undo', steps => steps.filter(s => !all.some(x => same(x, s))));
  let reopened = new Map<number, number>();
  for (const s of all) {
    if (s.type === 'arrange') await undoArrange(s);
    else if (s.type === 'merge') reopened = await undoMerge(s);
    else {
      const from = s.from === undefined ? windowId : reopened.get(s.from) ?? s.from;
      const home = await chrome.windows.get(from).then(() => from, () => windowId);
      for (const id of s.setIds) await unshelve(home, id, null);
    }
  }
  await tell(windowId, t('undone'));
}
const same = (a: Undo, b: Undo) => JSON.stringify(a) === JSON.stringify(b);

async function signIn(newAccount: boolean): Promise<void> {
  signingIn?.abort();
  signingIn = new AbortController();
  const status = await callHelper('signIn', { newAccount }, { url: url => void chrome.tabs.create({ url }), cancel: signingIn.signal });
  await setSession({ helper: { state: 'ready', status }, autoPausedUntil: 0 });
  if (!status.planEnabled) throw new TabKeeperError('plan-not-enabled');
}

async function handle(r: Request): Promise<unknown> {
  switch (r.do) {
    case 'build': return BUILD;
    case 'refresh': return refreshHelper();
    case 'organize': return ask(() => during('organize', r.windowId, () => organizeAll(r.windowId)));
    case 'split': return ask(() => during('split', r.windowId, () => splitGroup(r.groupId)));
    case 'close-duplicates': return tell(r.windowId, t('closed_duplicates', await closeDuplicates(r.windowId, crypto.randomUUID())));
    case 'undo': return undo(r.windowId);
    case 'shelve': {
      const done = await shelve(r.windowId, r.tabIds);
      return tell(r.windowId, done.kept ? t('shelved_some', done.closed, done.kept) : t('shelved', done.closed));
    }
    case 'unshelve': {
      const done = await unshelve(r.windowId, r.setId, r.tabId);
      return done.failed ? tell(r.windowId, t('unshelved_some', done.opened, done.failed)) : undefined;
    }
    case 'sign-in': return during('sign-in', null, () => signIn(r.newAccount));
    case 'cancel-sign-in': return signingIn?.abort();
    case 'sign-out': {
      const { revoked, ...status } = await callHelper('signOut', {});
      await setSession({ helper: { state: 'ready', status } });
      return revoked ? undefined : tell(null, t('sign_out_not_confirmed'));
    }
    case 'models': return (await callHelper('models', {})).models;
  }
}

chrome.runtime.onMessage.addListener((message: Request, _sender, reply) => {
  handle(message).then(result => reply({ result }), async e => {
    await tellError('windowId' in message ? message.windowId : null, e);
    reply({ result: undefined });
  });
  return true;   // the reply comes later
});

// ---- Placing new tabs on its own, only after the person turned it on ----

let quiet: ReturnType<typeof setTimeout> | undefined;
async function expectNewTabs(): Promise<void> {
  if (!(await local('settings')).auto) return;
  clearTimeout(quiet);
  quiet = setTimeout(runAuto, AUTO_QUIET_MS);
  if (!(await chrome.alarms.get(AUTO))) await chrome.alarms.create(AUTO, { when: Date.now() + AUTO_ALARM_MS });
}
const runAuto = () => void ask(placeNewTabs).catch(() => setSession({ autoPausedUntil: Date.now() + AUTO_PAUSE_MS }));

async function placeNewTabs(): Promise<void> {
  const { state, status } = await session('helper');
  const { auto, by } = await local('settings'), bySite = by === 'site';
  if (!auto || !bySite && (Date.now() < await session('autoPausedUntil') || state === 'missing' || (status && !status.planEnabled))) return;
  for (const { id } of await chrome.windows.getAll({ windowTypes: ['normal'] })) {
    if (id === undefined || !(await ownGroups(id)).some(g => (g.by === 'site') === bySite)) continue;
    const tabs = (await sortable(id, false)).filter(tab => tab.status === 'complete');
    if (!(await notConsidered(tabs)).length) continue;
    const next = await session('autoLast') + AUTO_GAP_MS;
    if (!bySite && Date.now() < next) return void await chrome.alarms.create(AUTO, { when: Math.max(next, Date.now() + AUTO_ALARM_MS) });
    await setSession({ autoLast: Date.now() });
    await during('auto', id, async () => {
      const r = await (bySite ? placeBySite : place)(id, tabs);
      await markConsidered(tabs);
      if (r.tabs) await tell(id, t('auto_placed', r.tabs));
    });
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === AUTO) runAuto();
});

// ---- Watching the tab strip ----

let counting: ReturnType<typeof setTimeout> | undefined;
function countDuplicates(): void {
  clearTimeout(counting);
  counting = setTimeout(async () => {
    const extra = extraCopies(findDuplicates(await chrome.tabs.query({ windowType: 'normal' }))).length;
    await chrome.action.setBadgeText({ text: extra ? String(extra) : '' });
    await chrome.action.setTitle({ title: extra ? t('badge_title', extra) : t('name') });
  }, 500);
}

let naming: ReturnType<typeof setTimeout> | undefined;
function countSoon(): void {
  clearTimeout(naming);
  naming = setTimeout(() => void countTabs().catch(e => console.error('tab-keeper:', e)), 200);
}
chrome.tabs.onAttached.addListener(countSoon);
chrome.storage.local.onChanged.addListener(change => { if (change.settings) countSoon(); });

chrome.tabs.onCreated.addListener(() => { countDuplicates(); void expectNewTabs(); });
chrome.tabs.onRemoved.addListener(() => { countDuplicates(); countSoon(); });
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url || change.pinned !== undefined) countDuplicates();
  if (change.status === 'complete') void expectNewTabs();
  if (change.groupId !== undefined) { void tabChangedGroup(id, change.groupId, tab.windowId); countSoon(); }
});
chrome.tabGroups.onUpdated.addListener(g => { void groupChanged(plain(g)); countSoon(); });

/** Only after a switch to another tab, so a group the person opens to look inside stays open until they pick something. */
chrome.tabs.onActivated.addListener(({ windowId }) => void setTimeout(async () => {
  if ((await local('settings')).foldOthers) await foldOthers(windowId).catch(() => {});   // the window may be gone, or a tab still being dragged
}, FOLD_AFTER_MS));

chrome.runtime.onInstalled.addListener(() => { countDuplicates(); countSoon(); });
chrome.runtime.onStartup.addListener(() => { countDuplicates(); countSoon(); void forgetOldRestored(); });
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
void chrome.action.setBadgeBackgroundColor({ color: '#5f6368' });
void setSession({ job: null });   // a job cannot outlive the worker that ran it

