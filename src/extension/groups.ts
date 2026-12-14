// Sorting tabs into Chrome's own tab groups, and undoing it.
import { checkAnswer, cleanText, LIMITS } from '../shared/grouping.ts';
import type { Grouping, GroupingRequest, TabInput } from '../shared/grouping.ts';
import { TabKeeperError } from '../shared/protocol.ts';
import { callHelper } from './helper.ts';
import { getGroup, newName, queryGroups } from './names.ts';
import { editLocal, editSession, local, queue, session, setSession } from './state.ts';
import type { GroupLook, Left, MadeBy, OwnGroup, Undo } from './state.ts';
import { isExcluded, pageKey, shortSite, siteOf } from './urls.ts';

type Tab = chrome.tabs.Tab & { id: number; url: string };
export type Outcome = { groups: number; tabs: number; left: number };

const COLORS = ['blue', 'green', 'purple', 'orange', 'cyan', 'pink', 'yellow', 'red'] as const;
const UNDO_STEPS = 20;
const NO_GROUP = -1;

/** Changes to the tab strip happen one at a time. Waiting for the AI does not hold this up. */
export const edit = queue();

const usable = (tab: chrome.tabs.Tab): tab is Tab => tab.id !== undefined && !!tab.url;
export const windowTabs = async (windowId: number) => (await chrome.tabs.query({ windowId })).filter(usable);

/** Chrome refuses changes while the person is dragging a tab. Wait for them to let go. */
async function whenCalm<T>(work: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await work();
    } catch (e) {
      if (tries >= 20 || !/dragging|cannot be edited/i.test(String(e))) throw e;
      await new Promise(r => setTimeout(r, 250));
    }
  }
}

/** Folds every group except the one being read, also groups the person made. */
export const foldOthers = (windowId: number) => edit(async () => {
  for (const { id } of await queryGroups({ windowId, collapsed: false })) {
    await whenCalm(async () => {
      const [active] = await chrome.tabs.query({ windowId, active: true });   // asked each time: folding the group you are in would switch tabs
      if (active && active.groupId !== id) await chrome.tabGroups.update(id, { collapsed: true });
    });
  }
});

/** Puts the number of tabs after the name of every folded group, and takes it away when the group opens. */
export const countTabs = () => edit(async () => {
  const on = (await local('settings')).countTabs, before = await session('counted'), counted: Record<number, number> = {};
  const sizes = Map.groupBy(await chrome.tabs.query({ windowType: 'normal' }), t => t.groupId);
  for (const g of await chrome.tabGroups.query({})) {
    const tabs = on && g.collapsed && !g.shared ? sizes.get(g.id)?.length ?? 0 : 0;   // other people see the name of a shared group
    const title = newName(g.title, tabs, before[g.id]);
    const done = title === null || await whenCalm(() => chrome.tabGroups.update(g.id, { title })).then(() => true, () => false);   // the group may be gone by now
    if (done) counted[g.id] = tabs;
  }
  if (JSON.stringify(counted) !== JSON.stringify(before)) await setSession({ counted });
});

// ---- Which groups are ours. Groups the person made are never changed. ----

async function sessionId(): Promise<string> {
  const id = await session('id');
  if (id) return id;
  await editSession('id', now => now || crypto.randomUUID());
  return session('id');
}

/** Group numbers change when Chrome restarts, so a restored group is recognised by its name and color. */
const recordOf = (g: chrome.tabGroups.TabGroup, own: OwnGroup[], now: string) =>
  own.find(o => o.session === now && o.id === g.id) ?? own.find(o => o.session !== now && o.title === (g.title ?? '') && o.color === g.color);

/** Reading only: the panel draws again after every write, so it must never cause one. */
async function ownIds(windowId: number, by?: MadeBy): Promise<Set<number>> {
  const [now, own, live] = await Promise.all([session('id'), local('own'), queryGroups({ windowId })]);
  return new Set(live.filter(g => { const r = recordOf(g, own, now); return r && (!by || r.by === by); }).map(g => g.id));
}
export const hasGroupsBy = async (windowId: number, by: MadeBy) => (await ownIds(windowId, by)).size > 0;

/** Also updates the records of groups that Chrome restored, so they keep being recognised after a rename. */
export async function ownGroups(windowId: number): Promise<(chrome.tabGroups.TabGroup & { by: MadeBy })[]> {
  const now = await sessionId();
  const live = await queryGroups({ windowId });
  let mine: (chrome.tabGroups.TabGroup & { by: MadeBy })[] = [];
  await editLocal('own', own => {
    const records = new Map(live.flatMap(g => { const r = recordOf(g, own, now); return r ? [[r, g] as const] : []; }));
    mine = [...records].map(([r, g]) => ({ ...g, by: r.by }));
    return own.map(o => { const g = records.get(o); return g ? { ...o, id: g.id, session: now, at: Date.now() } : o; });
  });
  return mine;
}

async function addOwn(group: Pick<OwnGroup, 'id' | 'title' | 'color' | 'by'>): Promise<void> {
  const own: OwnGroup = { ...group, session: await sessionId(), at: Date.now() };
  await editLocal('own', all => [own, ...all.filter(o => !(o.session === own.session && o.id === own.id))].slice(0, 500));
}

export async function groupChanged(g: chrome.tabGroups.TabGroup): Promise<void> {
  const now = await sessionId();
  await editLocal('own', own => own.map(o => o.session === now && o.id === g.id ? { ...o, title: g.title ?? '', color: g.color } : o));
}

export async function makeGroup(windowId: number, tabIds: number[], look: Pick<GroupLook, 'title' | 'color'> & Partial<GroupLook>, by: MadeBy | null): Promise<number> {
  const id = await whenCalm(() => chrome.tabs.group({ tabIds: tabIds as [number, ...number[]], createProperties: { windowId } }));
  if (by) await addOwn({ id, title: look.title, color: look.color, by });
  await whenCalm(() => chrome.tabGroups.update(id, look));
  return id;
}

async function nextColors(windowId: number): Promise<() => (typeof COLORS)[number]> {
  const used = (await queryGroups({ windowId })).map(g => g.color as string);
  return () => {
    const count = (c: string) => used.filter(u => u === c).length;
    const color = COLORS.reduce((best, c) => count(c) < count(best) ? c : best);
    used.push(color);
    return color;
  };
}

// ---- Remembering what the person changed by hand ----

const leave = (keys: string[], why: Left['why']) => editLocal('left', left => [...keys.map(key => ({ key, why })), ...left.filter(l => !keys.includes(l.key))].slice(0, 1000));
const unleave = (keys: string[]) => editLocal('left', left => left.filter(l => !keys.includes(l.key)));

/** Called for every change of a tab's group, ours included. Our own removals clear `assigned` first, so they are not mistaken for the person's. */
export async function tabChangedGroup(tabId: number, groupId: number, windowId: number): Promise<void> {
  if (groupId !== NO_GROUP) {
    const left = await local('left');
    const tab = left.length ? await chrome.tabs.get(tabId).catch(() => null) : null;
    if (tab?.url && left.some(l => l.key === pageKey(tab.url!))) await unleave([pageKey(tab.url)]);
    return;
  }
  if ((await session('assigned'))[tabId] === undefined) return;
  await new Promise(r => setTimeout(r, 400));   // closing or moving a window also empties groups for a moment
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url || tab.groupId !== NO_GROUP || tab.windowId !== windowId || (await session('assigned'))[tabId] === undefined) return;
  await forgetAssigned([tabId]);
  await leave([pageKey(tab.url)], 'user');
}

export const forgetAssigned = (ids: number[]) => editSession('assigned', a => Object.fromEntries(Object.entries(a).filter(([id]) => !ids.includes(Number(id)))));

// ---- Choosing what to send ----

/** Only web pages, and never a site the person excluded. */
export const maySend = (tab: Tab, excluded: string[]) => {
  const site = siteOf(tab.url);
  return site !== null && !isExcluded(site, excluded);
};
const loose = (tab: Tab) => !tab.pinned && tab.groupId === NO_GROUP;
const toInput = (tab: Tab): TabInput => ({ id: tab.id, title: cleanText(tab.title ?? '', LIMITS.title), site: siteForAi(tab.url) });
/** Two projects on this computer differ only in the port. */
const siteForAi = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) ? new URL(url).host : siteOf(url) ?? '';

/** Loose tabs that may be sorted. Tabs the person took out by hand stay out; undone ones come back only when asked for. */
export async function sortable(windowId: number, asked: boolean): Promise<Tab[]> {
  return sortableOf(await windowTabs(windowId), asked, new Set(), (await local('settings')).excluded);
}
async function sortableOf(tabs: Tab[], asked: boolean, dissolve: Set<number>, excluded: string[]): Promise<Tab[]> {
  const left = new Map((await local('left')).map(l => [l.key, l.why]));
  return tabs.filter(t => {
    const why = left.get(pageKey(t.url));
    return (loose(t) || !t.pinned && dissolve.has(t.groupId)) && maySend(t, excluded) && !(why === 'user' || (why && !asked));
  }).slice(0, LIMITS.tabs);
}

async function askHelper(what: Omit<GroupingRequest, 'style'>): Promise<Grouping> {
  const { model, by, size, language, rules } = await local('settings');
  const request: GroupingRequest = { ...what, style: { by: by === 'site' ? 'task' : by, size, language, rules: rules.trim() } };
  const { grouping } = await callHelper('group', { model, request });
  const checked = checkAnswer(grouping, request);   // checked again here: this side is about to move tabs
  if (!checked.ok) throw new TabKeeperError('bad-answer', checked.why);
  return checked.value;
}

// ---- Bringing all windows together ----

const otherWindows = async (windowId: number) => (await chrome.windows.getAll({ windowTypes: ['normal'] })).filter(w => w.id !== undefined && w.id !== windowId) as (chrome.windows.Window & { id: number })[];
const isBlank = (tab: chrome.tabs.Tab) => /^(chrome:\/\/(newtab|new-tab-page)\b|about:blank$)/.test(tab.pendingUrl || tab.url || '');

/** Every tab that tidying up may sort, in all windows, including the ones in groups we made. Reading only. */
export async function sortableEverywhere(windowId: number): Promise<Tab[]> {
  const { excluded, by } = await local('settings');
  const tabs = await windowTabs(windowId), here = await ownIds(windowId);
  for (const { id } of await otherWindows(windowId)) {
    const own = await ownIds(id);
    tabs.push(...(await windowTabs(id)).map(t => own.has(t.groupId) ? { ...t, groupId: NO_GROUP } : t));   // bringing the windows together takes these groups apart
  }
  return sortableOf(tabs, true, here, by === 'site' ? [] : excluded);   // by website, nothing leaves this computer
}

/** Moves every tab of the other windows into this one; Chrome closes a window when its last tab leaves. The person's own groups move whole. */
export function mergeWindows(windowId: number, run: string): Promise<number> {
  return edit(async () => {
    const step: Undo & { type: 'merge' } = { type: 'merge', run, windowId, windows: [] };
    try {
      for (const w of await otherWindows(windowId)) {
        const tabs = (await chrome.tabs.query({ windowId: w.id })).filter((t): t is Tab => t.id !== undefined);
        const own = await ownGroups(w.id), blank = tabs.filter(isBlank).map(t => t.id), moving = tabs.filter(t => !isBlank(t));
        const normal = w.state === 'normal';
        step.windows.push({
          id: w.id, ...(normal ? { left: w.left, top: w.top, width: w.width, height: w.height } : {}), active: moving.find(t => t.active)?.id ?? null,
          tabs: moving.map(t => ({ id: t.id, groupId: t.groupId, pinned: t.pinned })),
          regroup: own.map(g => ({ id: g.id, title: g.title ?? '', color: g.color, collapsed: g.collapsed, by: g.by })),
        });
        const loosen = moving.filter(t => own.some(g => g.id === t.groupId)).map(t => t.id);
        await forgetAssigned(loosen);
        if (loosen.length) await whenCalm(() => chrome.tabs.ungroup(loosen as [number, ...number[]]));
        await moveUnits(moving.map(t => ({ id: t.id, pinned: t.pinned, groupId: loosen.includes(t.id) ? NO_GROUP : t.groupId })), windowId);
        if (blank.length) await chrome.tabs.remove(blank).catch(() => {});
      }
    } finally {
      if (step.windows.length) await pushUndo(step);
    }
    return step.windows.length;
  });
}

/** Moves tabs to the end of a window in order, whole groups at once. Chrome unpins a tab that changes windows, so it is pinned again. */
async function moveUnits(tabs: { id: number; groupId: number; pinned: boolean }[], windowId: number): Promise<void> {
  const groupsDone = new Set<number>();
  for (const t of tabs) {
    if (t.groupId !== NO_GROUP) {
      if (groupsDone.has(t.groupId)) continue;
      groupsDone.add(t.groupId);
      await whenCalm(() => chrome.tabGroups.move(t.groupId, { windowId, index: -1 }));
    } else {
      const moved = await whenCalm(() => chrome.tabs.move(t.id, { windowId, index: -1 })).then(() => true, e => { if (/No tab with id/.test(String(e))) return false; throw e; });
      if (moved && t.pinned) await chrome.tabs.update(t.id, { pinned: true });
    }
  }
}

/** Opens the old windows again with the tabs that are still here. Returns the new number of each old window. */
export async function undoMerge(step: Undo & { type: 'merge' }): Promise<Map<number, number>> {
  const opened = new Map<number, number>();
  for (const old of step.windows) {
    const here = new Map((await windowTabs(step.windowId)).map(t => [t.id, t]));
    const back = old.tabs.filter(t => here.has(t.id) && (here.get(t.id)!.groupId === NO_GROUP || here.get(t.id)!.groupId === t.groupId));
    if (!back.length) continue;
    const { left, top, width, height } = old;
    const made = await chrome.windows.create({ focused: false, left, top, width, height } as chrome.windows.CreateData)
      .catch(() => chrome.windows.create({ focused: false }));   // the place may be off screen now, for example without a second display
    const blank = made!.tabs![0]!.id!, id = made!.id!;
    opened.set(old.id, id);
    await moveUnits(back.map(t => ({ ...t, groupId: here.get(t.id)!.groupId })), id);
    for (const { id: was, by, ...look } of old.regroup) {
      const ids = back.filter(t => t.groupId === was).map(t => t.id);
      if (ids.length) await makeGroup(id, ids, look, by);
    }
    if (old.active !== null && back.some(t => t.id === old.active)) await chrome.tabs.update(old.active, { active: true });
    await chrome.tabs.remove(blank);
  }
  return opened;
}

// ---- The actions ----

/** Sorts all these tabs from scratch, also those in groups we made, and brings the windows together. */
export async function regroup(windowId: number, tabs: Tab[], run: string): Promise<Outcome> {
  const answer = await askHelper({ mode: 'organize', tabs: tabs.map(toInput), groups: [] });
  await mergeWindows(windowId, run);   // only now that there is an answer: a failed question moves nothing
  return edit(() => apply(windowId, tabs, { by: 'task', run, existing: [], groups: answer.groups, loosen: answer.other, looseToEnd: true }));
}

/** Adds loose tabs to the groups we made, or makes new ones, and leaves the rest as it is. */
export async function place(windowId: number, tabs: Tab[]): Promise<Outcome> {
  const { excluded } = await local('settings');
  const own = (await ownGroups(windowId)).filter(g => g.by === 'task');
  const all = await windowTabs(windowId);
  const groups = own.flatMap(g => {
    const examples = all.filter(t => t.groupId === g.id && maySend(t, excluded)).slice(0, LIMITS.examples).map(toInput).map(t => `${cleanText(t.title, LIMITS.title - 60)} (${t.site.slice(0, 57)})`);
    return examples.length ? [{ id: g.id, name: cleanText(g.title ?? '', LIMITS.title), examples }] : [];
  }).slice(0, LIMITS.groups).map((g, i) => ({ ...g, key: `g${i + 1}` }));
  const answer = await askHelper({ mode: 'place', tabs: tabs.map(toInput), groups: groups.map(({ key, name, examples }) => ({ key, name, examples })) });
  return edit(() => apply(windowId, tabs, {
    by: 'task', groups: answer.groups,
    existing: answer.existing.map(e => ({ groupId: groups.find(g => g.key === e.key)!.id, ids: e.ids })),
  }));
}

/** Splits one group into the separate tasks inside it. Returns null if it looks like a single task. */
export async function split(groupId: number): Promise<Outcome | null> {
  const group = await getGroup(groupId);
  const { excluded } = await local('settings');
  const tabs = (await windowTabs(group.windowId)).filter(t => t.groupId === groupId && maySend(t, excluded)).slice(0, LIMITS.tabs);
  if (tabs.length < 3) return null;
  const answer = await askHelper({ mode: 'split', tabs: tabs.map(toInput), groups: [] });
  if (answer.groups.length < 2) return null;
  return edit(() => apply(group.windowId, tabs, { by: 'task', existing: [], groups: answer.groups }));
}

/** Without any AI: sorts all these tabs again, one group per website. */
export async function regroupBySite(windowId: number, tabs: Tab[], run: string): Promise<Outcome> {
  await mergeWindows(windowId, run);
  const sites = [...Map.groupBy(tabs, t => shortSite(siteOf(t.url)!))].map(([name, members]) => ({ name, ids: members.map(t => t.id) }));
  return edit(() => apply(windowId, tabs, { by: 'site', run, existing: [], groups: sites.filter(g => g.ids.length > 1), loosen: sites.filter(g => g.ids.length < 2).flatMap(g => g.ids), looseToEnd: true }));
}

/** Without any AI: adds loose tabs to their website's group, or makes one when there are two. */
export function placeBySite(windowId: number, tabs: Tab[]): Promise<Outcome> {
  return edit(async () => {
    const own = (await ownGroups(windowId)).filter(g => g.by === 'site');
    const existing: Plan['existing'] = [], groups: Plan['groups'] = [];
    for (const [site, members] of Map.groupBy(tabs, t => shortSite(siteOf(t.url)!))) {
      const ids = members.map(t => t.id), home = own.find(g => g.title === site);
      if (home) existing.push({ groupId: home.id, ids }); else groups.push({ name: site, ids });
    }
    return apply(windowId, tabs, { by: 'site', existing, groups });
  });
}

type Plan = { by: MadeBy; run?: string | undefined; existing: { groupId: number; ids: number[] }[]; groups: { name: string; ids: number[] }[]; loosen?: number[]; looseToEnd?: boolean };

/** Carries out a plan made a few seconds ago. Tabs that were closed, moved or sent elsewhere since then are left alone. */
async function apply(windowId: number, planned: Tab[], plan: Plan): Promise<Outcome> {
  const now = await windowTabs(windowId);
  const before = new Map(planned.map(t => [t.id, t]));
  const still = new Set(now.filter(t => {
    const was = before.get(t.id);
    return was && !t.pinned && t.groupId === was.groupId && siteOf(t.url) === siteOf(was.url);
  }).map(t => t.id));
  const live = new Map((await queryGroups({ windowId })).map(g => [g.id, g]));
  const existing = plan.existing.map(e => ({ ...e, ids: e.ids.filter(id => still.has(id)) })).filter(e => e.ids.length && live.has(e.groupId));
  const groups = plan.groups.map(g => ({ ...g, ids: g.ids.filter(id => still.has(id)) })).filter(g => g.ids.length > 1);
  const moving = [...existing, ...groups].flatMap(g => g.ids);
  const outcome = { groups: existing.length + groups.length, tabs: moving.length, left: planned.length - moving.length };
  if (!moving.length) return outcome;

  const undo: Undo & { type: 'arrange' } = {
    type: 'arrange', run: plan.run, windowId, moved: [],
    order: now.map(t => ({ id: t.id, groupId: t.groupId })),
    groups: Object.fromEntries([...live.values()].map(g => [g.id, { title: g.title ?? '', color: g.color, collapsed: g.collapsed }])),
  };
  const loosen = (plan.loosen ?? []).filter(id => still.has(id) && before.get(id)!.groupId !== NO_GROUP);
  const active = now.find(t => t.active)?.id;
  await forgetAssigned([...moving, ...loosen]);
  try {
    if (loosen.length) {
      await whenCalm(() => chrome.tabs.ungroup(loosen as [number, ...number[]]));
      undo.moved.push(...loosen.map(id => ({ id, to: NO_GROUP })));
    }
    const color = await nextColors(windowId);
    for (const { groupId, ids } of existing) {
      await whenCalm(() => chrome.tabs.group({ groupId, tabIds: ids as [number, ...number[]] }));
      undo.moved.push(...ids.map(id => ({ id, to: groupId })));
      if (ids.includes(active!)) await whenCalm(() => chrome.tabGroups.update(groupId, { collapsed: false }));   // never hide the page being read
    }
    for (const { name, ids } of groups) {
      const to = await makeGroup(windowId, ids, { title: name, color: color(), collapsed: !ids.includes(active!) }, plan.by);   // folding the group you are in would switch tabs
      undo.moved.push(...ids.map(id => ({ id, to })));
    }
    const toEnd = plan.looseToEnd ? (await windowTabs(windowId)).filter(loose).map(t => t.id) : [];   // also tabs that were never sent, so groups are never cut up by them
    if (toEnd.length) await whenCalm(() => chrome.tabs.move(toEnd, { index: -1 }));
  } finally {
    if (undo.moved.length) await pushUndo(undo);   // even after a failure half way, so it can be taken back
    await editSession('assigned', a => ({ ...a, ...Object.fromEntries(undo.moved.filter(m => m.to !== NO_GROUP).map(m => [m.id, m.to])) }));
  }
  return outcome;
}

export const pushUndo = (step: Undo) => editSession('undo', steps => [...steps, step].slice(-UNDO_STEPS));

/** Puts tabs back where they were, and groups back as they were. Anything the person moved since then stays where they put it. */
export async function undoArrange(step: Undo & { type: 'arrange' }): Promise<void> {
  const { windowId } = step;
  const tabs = new Map((await windowTabs(windowId)).map(t => [t.id, t]));
  const oldGroup = new Map(step.order.map(o => [o.id, o.groupId]));
  const back = step.moved.filter(m => tabs.get(m.id)?.groupId === m.to).map(m => m.id);
  await forgetAssigned(back);
  const loosen = back.filter(id => oldGroup.get(id) === NO_GROUP);
  if (loosen.length) {
    await whenCalm(() => chrome.tabs.ungroup(loosen as [number, ...number[]]));
    await leave(loosen.map(id => pageKey(tabs.get(id)!.url)), 'undo');
  }
  const regroup = Map.groupBy(back.filter(id => oldGroup.get(id) !== NO_GROUP), id => oldGroup.get(id)!);
  for (const [groupId, ids] of regroup) {
    const look = step.groups[groupId]!;
    const alive = await getGroup(groupId).then(g => g.windowId === windowId, () => false);
    if (alive) await whenCalm(() => chrome.tabs.group({ groupId, tabIds: ids as [number, ...number[]] }));
    else await makeGroup(windowId, ids, look, (await local('own')).find(o => o.id === groupId)?.by ?? null);
  }
  await restoreOrder(windowId, step.order.map(o => o.id));
}

/** Moves whole groups and single tabs, left to right, so that no group is ever cut in two. */
async function restoreOrder(windowId: number, wanted: number[]): Promise<void> {
  const place = new Map(wanted.map((id, i) => [id, i]));
  const now = await windowTabs(windowId);
  const units = new Map<string, { groupId: number; ids: number[]; at: number }>();
  for (const t of now) {
    const key = t.groupId === NO_GROUP ? `t${t.id}` : `g${t.groupId}`;
    const unit = units.get(key) ?? { groupId: t.groupId, ids: [], at: Infinity };
    unit.ids.push(t.id);
    unit.at = Math.min(unit.at, place.get(t.id) ?? Infinity);
    units.set(key, unit);
  }
  let index = 0;
  for (const unit of [...units.values()].sort((a, b) => a.at === b.at ? 0 : a.at - b.at)) {
    const at = index;
    const first = await chrome.tabs.get(unit.ids[0]!);
    if (unit.groupId === NO_GROUP) {
      if (first.index !== at) await whenCalm(() => chrome.tabs.move(unit.ids[0]!, { index: at }));
    } else {
      if (first.index !== at) await whenCalm(() => chrome.tabGroups.move(unit.groupId, { index: at }));
      const inside = [...unit.ids].sort((a, b) => (place.get(a) ?? Infinity) - (place.get(b) ?? Infinity) || 0);
      for (const [i, id] of inside.entries()) if ((await chrome.tabs.get(id)).index !== at + i) await whenCalm(() => chrome.tabs.move(id, { index: at + i }));
    }
    index += unit.ids.length;
  }
}

export async function clearUndone(tabs: Tab[]): Promise<void> {
  const keys = new Set(tabs.map(t => pageKey(t.url)));
  await editLocal('left', left => left.filter(l => l.why === 'user' || !keys.has(l.key)));
}

// Reading on within one website is not a new tab, so the key is the tab and its site, not the whole address.
const seenAs = (t: Tab) => `${t.id} ${siteOf(t.url)}`;
/** Tabs the AI has not been asked about yet. */
export async function notConsidered(tabs: Tab[]): Promise<Tab[]> {
  const seen = new Set(await session('considered'));
  return tabs.filter(t => !seen.has(seenAs(t)));
}
export const markConsidered = async (tabs: Tab[]) => setSession({ considered: [...new Set([...tabs.map(seenAs), ...(await session('considered'))])].slice(0, 2000) });
