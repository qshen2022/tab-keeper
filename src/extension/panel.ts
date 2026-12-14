import { LANGUAGES, LIMITS } from '../shared/grouping.ts';
import type { Language } from '../shared/grouping.ts';
import type { Model } from '../shared/protocol.ts';
import { deleteSet, listSets, toBookmarks, updateTabs } from './archive.ts';
import type { SavedSet } from './archive.ts';
import { extraCopies, findDuplicates, findSameTitle, whatDiffers } from './duplicates.ts';
import { hasGroupsBy, sortableEverywhere } from './groups.ts';
import { queryGroups } from './names.ts';
import type { Request } from './requests.ts';
import { search } from './search.ts';
import { editLocal, local, session, t } from './state.ts';
import type { Settings } from './state.ts';
import { parseSite, shortSite, siteOf, spellKeys } from './urls.ts';

const USAGE = 'https://chatgpt.com/settings/usage';
const RELEASE = 'https://github.com/qshen2022/tab-keeper/releases/latest/download';
const INSTALL: Partial<Record<chrome.runtime.PlatformInfo['os'], { app: string; command: string }>> = {
  mac: { app: 'Terminal', command: `curl -fsSL ${RELEASE}/install.sh | sh` },
  win: { app: 'PowerShell', command: `irm ${RELEASE}/install.ps1 | iex` },
};
const ABOUT_HELPER = 'https://github.com/qshen2022/tab-keeper#the-helper';
const install = INSTALL[(await chrome.runtime.getPlatformInfo()).os];
const CONFIRM_MS = 5000;

type Tab = chrome.tabs.Tab & { id: number };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const windowId = (await chrome.windows.getCurrent()).id!;
const send = async (r: Request): Promise<unknown> => (await chrome.runtime.sendMessage(r) as { result: unknown } | undefined)?.result;

// After an update on disk this page is new but the background worker can still be the old one. Load the extension again, once.
declare const BUILD: string;
if (await send({ do: 'build' }).catch(() => undefined) !== BUILD && localStorage.getItem('reloaded-for') !== BUILD) {
  localStorage.setItem('reloaded-for', BUILD);
  chrome.runtime.reload();
}

let view: 'open' | 'saved' = 'open';
const folded = new Set<string>();      // closed sections, by key
const unfolded = new Set<string>();    // opened sections that start closed
let armed: { key: string; timer: ReturnType<typeof setTimeout> } | null = null;

// ---- Small building blocks ----

type Child = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Record<string, unknown>> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.filter((c): c is Node | string => !!c));
  return el;
}

const GLYPHS = {
  spark: 'M8 3.5 9.4 7 13 8.5 9.4 10 8 13.5 6.6 10 3 8.5 6.6 7ZM14.5 11.5l.8 1.9 1.9.800-1.9.800-.8 1.9-.8-1.9-1.9-.8 1.9-.8Z',
  undo: 'M7.5 4.5 4 8l3.5 3.5M4.5 8h7a4 4 0 0 1 0 8H9',
  archive: 'M3.5 4.5h13v3h-13ZM4.8 7.5v8h10.4v-8M8 10.5h4',
  split: 'M4 10h4M8 10c3 0 2-5 5-5h3M8 10c3 0 2 5 5 5h3M14 3l2 2-2 2M14 13l2 2-2 2',
  chevron: 'm8 6 4 4-4 4',
};
function glyph(name: keyof typeof GLYPHS): SVGElement {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `glyph ${name}`);
  path.setAttribute('d', GLYPHS[name]);
  svg.append(path);
  return svg;
}

/** `key` lets the button keep the keyboard focus when the list is drawn again. */
const button = (key: string, text: string, run: (e: Event) => unknown, cls = '', more: Record<string, unknown> = {}) =>
  h('button', { class: cls, 'data-key': key, onclick: run, ...more }, text);
/** A button that shows a picture; its name is read out and shown on hover. */
const tool = (key: string, picture: keyof typeof GLYPHS, text: string, run: (e: Event) => unknown, cls = '', more: Record<string, unknown> = {}) =>
  h('button', { class: `tool ${cls}`, 'data-key': key, 'aria-label': text, title: text, onclick: run, ...more }, glyph(picture));

/** Asks for a second click before doing something that closes or deletes. */
function askingButton(key: string, text: string, sure: string, run: () => unknown, cls = '', picture?: keyof typeof GLYPHS) {
  const isArmed = armed?.key === key;
  const click = () => {
    if (armed) clearTimeout(armed.timer);
    if (isArmed) { armed = null; void run(); } else armed = { key, timer: setTimeout(() => { armed = null; draw(); }, CONFIRM_MS) };
    draw();
  };
  return picture && !isArmed ? tool(key, picture, text, click, cls) : button(key, isArmed ? sure : text, click, `${cls} ${isArmed ? 'sure' : ''}`);
}

const icon = (url: string) => h('img', { src: `/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`, alt: '', loading: 'lazy' });

function section(key: string, o: { name: string; note: string; color?: string | undefined; startClosed?: boolean; actions?: Child[]; rows: () => Child[]; peek?: Tab[] }) {
  const shown = o.startClosed ? unfolded.has(key) : !folded.has(key);
  const flip = () => {
    const set = o.startClosed ? unfolded : folded;
    if (!set.delete(key)) set.add(key);
    draw();
  };
  return h('section', { class: `set ${o.color ? 'colored' : ''}`, style: o.color && `--color: var(--${o.color})` },
    h('div', { class: 'head' },
      h('button', { class: 'name', 'data-key': key, 'aria-expanded': String(shown), onclick: flip }, glyph('chevron'), h('span', { class: 'label' }, o.name), h('span', { class: 'quiet' }, o.note),
        !shown && o.peek && h('span', { class: 'peek' }, ...[...new Map(o.peek.map(x => [siteOf(x.url ?? ''), x])).values()].slice(0, 5).map(x => icon(x.url ?? '')))),
      ...(o.actions ?? [])),
    shown && h('ul', {}, ...o.rows()));
}

// ---- Hiding when not in use ----

const RESULT_MS = 4000;
const inTab = !!await chrome.tabs.getCurrent();   // opened as an ordinary tab, not as the side panel
let keepUntil = 0, hiding = false;

/** Closes the side panel. Waits for running work and shows its result for a moment; stops if the person comes back. */
async function hide(): Promise<void> {
  if (inTab || hiding || (await local('settings')).stayOpen) return;
  if ((await session('job'))?.kind === 'sign-in' || document.querySelector('dialog[open]')) return;   // signing in happens on another page
  hiding = true;
  const left = () => !document.hasFocus();
  try {
    if (await session('job')) {
      while (await session('job')) await new Promise(r => setTimeout(r, 300));
      keepUntil = Math.max(keepUntil, Date.now() + RESULT_MS);
    }
    const waited = keepUntil > Date.now();
    while (Date.now() < keepUntil) await new Promise(r => setTimeout(r, 200));
    if (waited && !left()) return;
    if ((await session('notice'))?.error && waited) return;   // an error should not disappear unread
    window.close();
  } finally {
    hiding = false;
  }
}
/** Only when the person is in this Chrome window but not in the panel. Going to another app and back does not count. */
const hideIfLeft = () => setTimeout(async () => {
  if (used && !document.hasFocus() && (await chrome.windows.get(windowId)).focused) void hide();
}, 150);
let used = document.hasFocus();
window.addEventListener('focus', () => { used = true; });
window.addEventListener('blur', hideIfLeft);

// ---- Rows ----

async function goTo(tab: Tab) {
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  void hide();
}
const shelve = (tabs: Tab[]) => send({ do: 'shelve', windowId, tabIds: tabs.map(x => x.id) });

/** `list` keeps the buttons apart when one tab is shown in two places. */
const openRow = (tab: Tab, where = '', list = where) => h('li', { class: `tab ${tab.active && tab.windowId === windowId ? 'here' : ''}` },
  h('button', { class: 'go', 'data-key': `go${list}${tab.id}`, title: `${tab.title}\n${tab.url}`, onclick: () => goTo(tab) }, icon(tab.url ?? ''), h('span', { class: 'title' }, tab.title || tab.url || ''), where ? h('span', { class: 'quiet' }, where) : null),
  askingButton(`shelve${list}${tab.id}`, t('shelve'), t('confirm_close', 1), () => shelve([tab]), 'act', 'archive'));

const savedRow = (set: SavedSet, tab: SavedSet['tabs'][number], where = '') => h('li', { class: 'tab' },
  h('button', { class: 'go', 'data-key': `saved${tab.id}`, title: `${tab.title}\n${tab.url}`, onclick: () => send({ do: 'unshelve', windowId, setId: set.id, tabId: tab.id }) }, icon(tab.url), h('span', { class: 'title' }, tab.title || tab.url), where ? h('span', { class: 'quiet' }, where) : null),
  askingButton(`drop${tab.id}`, t('delete'), t('confirm_delete'), () => updateTabs(set.id, x => x.id === tab.id ? null : x), 'act'));

// ---- The three things the main area can show ----

function searchResults(query: string, tabs: Tab[], groups: Map<number, chrome.tabGroups.TabGroup>, saved: SavedSet[]): Child[] {
  const name = (title: string | undefined) => title || '';
  const items = [
    ...tabs.map(tab => ({ title: tab.title ?? '', url: tab.url ?? '', group: name(groups.get(tab.groupId)?.title), at: tab.lastAccessed ?? 0, row: () => openRow(tab, name(groups.get(tab.groupId)?.title) || shortSite(siteOf(tab.url ?? '') ?? '') || t('view_open')) })),
    ...saved.flatMap(set => set.tabs.map(tab => ({ title: tab.title, url: tab.url, group: name(set.group?.title), at: -1 / set.savedAt, row: () => savedRow(set, tab, t('saved_badge')) }))),
  ];
  const found = search(items, query).slice(0, 200);
  return found.length ? [h('ul', { id: 'results' }, ...found.map(f => f.row()))] : [h('p', { class: 'quiet' }, t('search_none'))];
}

async function openView(tabs: Tab[], groups: Map<number, chrome.tabGroups.TabGroup>): Promise<Child[]> {
  const [settings, helper, job, notice, undo, loose, byTask, bySite] = await Promise.all([local('settings'), session('helper'), session('job'), session('notice'), session('undo'), sortableEverywhere(windowId), hasGroupsBy(windowId, 'task'), hasGroupsBy(windowId, 'site')]);
  const here = tabs.filter(x => x.windowId === windowId);
  const ready = helper.state === 'ready' && !!helper.status?.planEnabled;
  const busy = !!job && job.kind !== 'sign-in';
  const out: Child[] = [];
  const duplicates = findDuplicates(tabs);
  const extras = extraCopies(duplicates), isExtra = new Set(extras);
  const windows = new Set(tabs.map(x => x.windowId)).size;

  const sorted = settings.by === 'site' ? bySite : byTask;
  const label = t(!ready && settings.by !== 'site' ? 'by_site' : sorted ? 'regroup' : 'organize');
  const canUndo = undo.some(u => u.windowId === windowId);
  out.push(h('div', { class: 'hero' },
    h('button', { class: `main ${ready ? 'primary' : ''} ${busy ? 'busy' : ''}`, 'data-key': 'organize', disabled: busy || (!loose.length && windows < 2 && !extras.length), onclick: () => send({ do: 'organize', windowId }) },
      !busy && glyph('spark'), busy ? t(`job_${job.kind}`) : label),
    canUndo && tool('undo', 'undo', t('undo'), () => send({ do: 'undo', windowId }), 'square', { disabled: busy })));
  if (job?.kind === 'sign-in') out.push(h('p', { class: 'note', role: 'status' }, t('job_sign_in'), ' ', button('cancel', t('cancel'), () => send({ do: 'cancel-sign-in' }), 'link')));
  else if (!job && notice && (notice.windowId === null || notice.windowId === windowId)) out.push(h('p', { class: `note ${notice.error ? 'error' : ''}`, role: notice.error ? 'alert' : 'status' },
    notice.text, notice.detail && h('span', { class: 'quiet' }, ` (${notice.detail})`),
    notice.error === 'usage-limit' && h('span', {}, ' ', h('a', { href: USAGE, target: '_blank' }, t('manage_usage')))));

  if (!ready && job?.kind !== 'sign-in') out.push(setupCard(helper.state, helper.status));
  if (ready && settings.by !== 'site' && sorted && !settings.auto && !settings.autoAsked) out.push(h('div', { class: 'card' }, h('h2', {}, t('auto_title')), h('p', { class: 'quiet' }, t('auto_text')),
    h('div', { class: 'row' }, button('auto-on', t('turn_on'), () => save({ auto: true, autoAsked: true }), 'primary'), button('auto-off', t('not_now'), () => save({ autoAsked: true })))));
  if (extras.length) out.push(section('duplicates', {
    name: t('duplicates', extras.length), note: '',
    actions: [button('close-extras', t('duplicates_close'), () => send({ do: 'close-duplicates', windowId }), '', { disabled: busy })],
    rows: () => duplicates.flatMap(set => set.map(x => openRow(x, t(isExtra.has(x) ? 'copy_extra' : 'copy_keep'), 'copy'))),
  }));
  const sameTitle = findSameTitle(tabs);
  if (sameTitle.length) out.push(section('same-title', {
    name: t('same_title'), note: String(sameTitle.flat().length), startClosed: true,
    rows: () => [h('li', { class: 'quiet hint' }, t('same_title_hint')), ...sameTitle.flatMap(set => {
      const parts = whatDiffers(set.map(x => x.url!));
      return set.map((x, i) => openRow(x, parts[i], 'same-title'));
    })],
  }));

  const list = (key: string, name: string, members: Tab[], group?: chrome.tabGroups.TabGroup) => members.length > 0 && section(key, {
    name, note: String(members.length), color: group?.color, peek: members,
    actions: [
      group && ready && members.length > 2 && tool(`split${key}`, 'split', t('split'), () => send({ do: 'split', windowId, groupId: group.id }), '', { disabled: busy, title: t('split_hint') }),
      key !== 'pinned' && askingButton(`close${key}`, t('shelve'), t('confirm_close', members.length), () => shelve(members), '', 'archive'),
    ],
    rows: () => members.map(x => openRow(x, isExtra.has(x) ? t('copy_extra') : '', '')),
  });
  out.push(list('pinned', t('pinned'), here.filter(x => x.pinned)));
  for (const id of new Set(here.map(x => x.groupId))) if (id !== -1) out.push(list(`g${id}`, groups.get(id)?.title || t('untitled_group'), here.filter(x => x.groupId === id), groups.get(id)));
  out.push(list('loose', t('loose'), here.filter(x => x.groupId === -1 && !x.pinned)));
  const elsewhere = tabs.filter(x => x.windowId !== windowId);
  if (elsewhere.length) out.push(section('elsewhere', { name: t('other_windows'), note: String(elsewhere.length), startClosed: true, peek: elsewhere, rows: () => elsewhere.map(x => openRow(x, isExtra.has(x) ? t('copy_extra') : '', '')) }));
  if (!await shortcut()) out.push(h('p', { class: 'foot' }, `${t('shortcut_none')} `, changeShortcut(t('shortcut_set'))));
  if (ready) out.push(h('p', { class: 'foot' }, `${t('using_plan')} · `, h('a', { href: USAGE, target: '_blank' }, t('manage_usage'))));
  return out;
}

/** Chrome leaves the shortcut empty, without a word, when another extension already has it. */
const shortcut = async () => spellKeys((await chrome.commands.getAll()).find(c => c.name === '_execute_action')?.shortcut ?? '');
const changeShortcut = (text: string) => button('shortcut', text, () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }), 'link');

function setupCard(state: 'unknown' | 'missing' | 'ready', status: { signedIn: boolean; email: string | null } | null): Child {
  if (state === 'unknown') return null;
  if (state === 'missing' && !install) return h('div', { class: 'card' }, h('h2', {}, t('setup_title')), h('p', {}, t('setup_unsupported')), h('p', { class: 'quiet' }, t('setup_works_without')));
  if (state === 'missing') return h('div', { class: 'card' }, h('h2', {}, t('setup_title')), h('p', {}, t('setup_why')),
    h('p', {}, t('setup_install', install!.app)), h('code', {}, install!.command),
    h('div', { class: 'row' },
      button('copy', t('copy'), async e => { await navigator.clipboard.writeText(install!.command); (e.target as HTMLElement).textContent = t('copied'); }, 'primary'),
      button('check', t('setup_check'), () => send({ do: 'refresh' }))),
    h('p', { class: 'quiet' }, h('a', { href: ABOUT_HELPER, target: '_blank' }, t('setup_about'))),
    h('p', { class: 'quiet' }, t('setup_works_without')));
  const other = status?.email && button('other-account', t('use_other_account'), () => send({ do: 'sign-in', newAccount: true }), 'link');
  const main = (text: string) => button('sign-in', text, () => send({ do: 'sign-in', newAccount: false }), 'chatgpt', { 'data-oai-siwc-button': true });
  return h('div', { class: 'card' }, h('h2', {}, t('setup_title')),
    status?.signedIn ? h('p', {}, t('plan_off')) : h('p', {}, t('disclosure')),
    status?.email && h('p', { class: 'quiet' }, status.email),
    h('div', { class: 'row' }, main(t(status?.signedIn ? 'plan_allow' : 'continue_with_chatgpt')), other),
    h('p', { class: 'quiet' }, t('setup_works_without')));
}

function savedView(saved: SavedSet[]): Child[] {
  if (!saved.length) return [h('p', {}, t('saved_empty')), h('p', { class: 'quiet' }, t('saved_note'))];
  const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  return [
    h('div', { class: 'row' }, button('export', t('export'), () => exportAll(saved))),
    ...saved.map(set => section(set.id, {
      name: set.group ? set.group.title || t('untitled_group') : t('loose'), note: `${set.tabs.length} · ${day.format(set.savedAt)}`, color: set.group?.color, startClosed: true,
      actions: [button(`open${set.id}`, t('restore_all'), () => send({ do: 'unshelve', windowId, setId: set.id, tabId: null })), askingButton(`delete${set.id}`, t('delete'), t('confirm_delete'), () => deleteSet(set.id))],
      rows: () => set.tabs.map(tab => savedRow(set, tab)),
    })),
    h('p', { class: 'note quiet' }, t('saved_note')),
  ];
}

function exportAll(saved: SavedSet[]) {
  keepUntil = Date.now() + 10_000;   // the file comes from this page
  const url = URL.createObjectURL(new Blob([toBookmarks(saved, t('loose'))], { type: 'text/html' }));
  h('a', { href: url, download: `tab-keeper-${new Date().toISOString().slice(0, 10)}.html` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- Drawing ----

let drawing = false, again = false, soon: ReturnType<typeof setTimeout> | undefined;
/** Tab events come in bursts; drawing once after each burst is enough. */
const drawSoon = () => { clearTimeout(soon); soon = setTimeout(draw, 80); };

async function draw(): Promise<void> {
  if (drawing) { again = true; return; }
  drawing = true;
  try {
    const query = $<HTMLInputElement>('query').value.trim();
    const [allTabs, allGroups, saved] = await Promise.all([chrome.tabs.query({ windowType: 'normal' }), queryGroups({}), listSets()]);
    const tabs = allTabs as Tab[], groups = new Map(allGroups.map(g => [g.id, g]));
    const content = query ? searchResults(query, tabs, groups, saved) : view === 'open' ? await openView(tabs, groups) : savedView(saved);
    const focused = document.activeElement?.getAttribute('data-key');
    $('main').replaceChildren(...content.filter((c): c is Node => c instanceof Node));
    if (focused) $('main').querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    $('views').hidden = !!query || !!$('main').hidden;
    for (const [id, name, count] of [['open', 'view_open', tabs.length], ['saved', 'view_saved', saved.reduce((n, s) => n + s.tabs.length, 0)]] as const) {
      $(`view-${id}`).textContent = `${t(name)} ${count || ''}`;
      $(`view-${id}`).setAttribute('aria-pressed', String(view === id));
    }
    await drawSettings();
  } finally {
    drawing = false;
    if (again) { again = false; drawSoon(); }
  }
}

// ---- Settings ----

const save = (change: Partial<Settings>) => editLocal('settings', s => ({ ...s, ...change }));
let models: Model[] | null = null;

async function drawSettings(): Promise<void> {
  const [settings, helper] = await Promise.all([local('settings'), session('helper')]);
  const ready = !!helper.status?.planEnabled;
  if (ready && !settings.welcomed) {
    await save({ welcomed: true });
    $<HTMLDialogElement>('welcome').showModal();
  }
  if ($('settings').hidden) return;
  $('account').replaceChildren(...[
    helper.status?.signedIn ? h('div', { class: 'row' }, h('span', {}, helper.status.email ?? ''), button('sign-out', t('sign_out'), () => send({ do: 'sign-out' }))) : setupCard(helper.state, helper.status),
  ].filter((c): c is HTMLElement => c instanceof Node));
  $<HTMLSelectElement>('model').replaceChildren(h('option', { value: '' }, t('model_default')), ...(models ?? []).map(m => h('option', { value: m.slug }, m.name)));
  $<HTMLSelectElement>('model').value = settings.model ?? '';
  $<HTMLSelectElement>('model').disabled = !models;
  $<HTMLInputElement>('auto').checked = settings.auto;
  $<HTMLSelectElement>('language').value = settings.language;
  $<HTMLSelectElement>('by').value = settings.by;
  $<HTMLSelectElement>('size').value = settings.size;
  for (const id of ['language', 'size', 'rules', 'model']) $(id).closest<HTMLElement>('.field')!.hidden = settings.by === 'site';
  if (document.activeElement !== $('rules')) $<HTMLTextAreaElement>('rules').value = settings.rules;
  $<HTMLInputElement>('fold').checked = settings.foldOthers;
  $<HTMLInputElement>('count').checked = settings.countTabs;
  $<HTMLInputElement>('hide').checked = !settings.stayOpen;
  const keys = await shortcut();
  $('shortcut').replaceChildren(h('span', {}, keys || t('shortcut_none')), changeShortcut(t(keys ? 'shortcut_change' : 'shortcut_set')));
  $('excluded').replaceChildren(...settings.excluded.map(site => h('li', {}, site, button(`keep${site}`, t('remove'), () => save({ excluded: settings.excluded.filter(x => x !== site) }), 'link'))));
}

async function showSettings(shown: boolean) {
  $('settings').hidden = !shown;
  $('main').hidden = shown;
  await draw();
  if (shown && (await session('helper')).status?.planEnabled && !models) {
    models = (await send({ do: 'models' }) as Model[] | undefined) ?? null;
    await drawSettings();
  }
}

// ---- Start ----

for (const el of document.querySelectorAll<HTMLElement>('[data-t]')) el.textContent = t(el.dataset.t!);
for (const el of document.querySelectorAll<HTMLElement>('[data-t-label]')) {
  el.setAttribute('aria-label', t(el.dataset.tLabel!));
  if (el.id === 'query') el.setAttribute('placeholder', t(el.dataset.tLabel!));
}
document.documentElement.lang = chrome.i18n.getUILanguage();

$('view-open').onclick = () => { view = 'open'; void draw(); };
$('view-saved').onclick = () => { view = 'saved'; void draw(); };
$('open-settings').onclick = () => showSettings(!!$('settings').hidden);
$('close-settings').onclick = () => showSettings(false);
$('query').oninput = () => { if (!$('settings').hidden) void showSettings(false); else void draw(); };
$('query').onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing) document.querySelector<HTMLElement>('#results .go')?.click();   // Enter also confirms Chinese input; that must not open a tab
  if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector<HTMLElement>('#results .go')?.focus(); }
};
$('main').onkeydown = e => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const all = [...document.querySelectorAll<HTMLElement>('main .go')], at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  const next = at + (e.key === 'ArrowDown' ? 1 : -1);
  (next < 0 ? $('query') : all[next])?.focus();
};
$<HTMLSelectElement>('model').onchange = e => save({ model: (e.target as HTMLSelectElement).value || null });
$('language').append(...Object.entries(LANGUAGES).map(([code, name]) => h('option', { value: code }, name || t('language_tabs'))));
$('by').append(...(['task', 'topic', 'site'] as const).map(x => h('option', { value: x }, t(`by_${x}_option`))));
$('size').append(...(['few', 'normal', 'many'] as const).map(x => h('option', { value: x }, t(`size_${x}`))));
const chosen = (e: Event) => (e.target as HTMLSelectElement).value;
$('language').onchange = e => save({ language: chosen(e) as Language });
$('by').onchange = e => save({ by: chosen(e) as Settings['by'] });
$('size').onchange = e => save({ size: chosen(e) as Settings['size'] });
$<HTMLTextAreaElement>('rules').maxLength = LIMITS.rules;
$('rules').setAttribute('placeholder', t('rules_example'));
$('rules').oninput = () => { clearTimeout(typing); typing = setTimeout(saveRules, 400); };
$('rules').onblur = () => void saveRules();
let typing: ReturnType<typeof setTimeout> | undefined;
const saveRules = () => save({ rules: $<HTMLTextAreaElement>('rules').value });
$<HTMLInputElement>('auto').onchange = e => save({ auto: (e.target as HTMLInputElement).checked, autoAsked: true });
$<HTMLInputElement>('fold').onchange = e => save({ foldOthers: (e.target as HTMLInputElement).checked });
$<HTMLInputElement>('count').onchange = e => save({ countTabs: (e.target as HTMLInputElement).checked });
$<HTMLInputElement>('hide').onchange = e => save({ stayOpen: !(e.target as HTMLInputElement).checked });
$<HTMLFormElement>('exclude').onsubmit = async e => {
  e.preventDefault();
  const box = $<HTMLInputElement>('exclude-site'), site = parseSite(box.value);
  $('exclude-error').textContent = site ? '' : t('excluded_bad');
  if (!site) return;
  box.value = '';
  await editLocal('settings', s => ({ ...s, excluded: [...new Set([...s.excluded, site])].sort() }));
};

for (const event of [chrome.tabs.onCreated, chrome.tabs.onUpdated, chrome.tabs.onRemoved, chrome.tabs.onMoved, chrome.tabs.onActivated, chrome.tabs.onAttached, chrome.tabGroups.onUpdated, chrome.tabGroups.onRemoved, chrome.storage.onChanged]) {
  (event as unknown as chrome.events.Event<() => void>).addListener(drawSoon);
}
await draw();
$('query').focus();
void send({ do: 'refresh' });
