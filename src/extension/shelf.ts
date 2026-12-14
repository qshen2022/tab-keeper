// Closing tabs into the archive and opening them again.
import { getSet, saveSets, updateTabs } from './archive.ts';
import type { SavedSet } from './archive.ts';
import { edit, forgetAssigned, makeGroup, ownGroups, pushUndo } from './groups.ts';
import { queryGroups } from './names.ts';
import type { MadeBy } from './state.ts';
import { canReopen } from './urls.ts';

export type Shelved = { closed: number; kept: number };

/** Saves tabs, checks that they were saved, and only then closes them. */
export function shelve(windowId: number, tabIds: number[], step: { run?: string; from?: number } = {}): Promise<Shelved> {
  return edit(async () => {
    const asked = new Set(tabIds);
    const tabs = (await chrome.tabs.query({})).filter(t => asked.has(t.id!) && t.url && !t.pendingUrl && canReopen(t.url));
    if (!tabs.length) return { closed: 0, kept: tabIds.length };

    const groups = new Map((await queryGroups({})).map(g => [g.id, g]));
    const own = new Map<number, MadeBy>();
    for (const id of new Set(tabs.map(t => t.windowId))) for (const g of await ownGroups(id)) own.set(g.id, g.by);
    const savedAs = new Map<number, string>(tabs.map(t => [t.id!, crypto.randomUUID()]));
    const sets: SavedSet[] = [...Map.groupBy(tabs, t => t.groupId)].map(([groupId, members]) => {
      const g = groups.get(groupId);
      return {
        id: crypto.randomUUID(), savedAt: Date.now(),
        group: g ? { title: g.title ?? '', color: g.color, by: own.get(g.id) ?? null } : null,
        tabs: members.map(t => ({ id: savedAs.get(t.id!)!, title: t.title ?? '', url: t.url!, restoredAt: null })),
      };
    });
    await saveSets(sets);
    for (const s of sets) if ((await getSet(s.id))?.tabs.length !== s.tabs.length) throw new Error('archive check failed');

    // A page may have moved on while we were saving. Then its record is wrong, so the tab stays open and the record goes.
    const now = new Map((await chrome.tabs.query({})).map(t => [t.id!, t]));
    const same = tabs.filter(t => now.get(t.id!)?.url === t.url && !now.get(t.id!)?.pendingUrl);
    const stale = new Set<string>(tabs.filter(t => !same.includes(t)).map(t => savedAs.get(t.id!)!));
    if (stale.size) for (const s of sets) await updateTabs(s.id, t => stale.has(t.id) ? null : t);

    const closing = new Set(same.map(t => t.id!));
    for (const [id, all] of Map.groupBy([...now.values()], t => t.windowId)) {
      if (all.every(t => closing.has(t.id!))) await chrome.tabs.create({ windowId: id });   // Chrome closes a window with no tabs
    }
    await forgetAssigned([...closing]);
    await chrome.tabs.remove([...closing]);
    if (closing.size) await pushUndo({ type: 'archive', windowId, setIds: sets.map(s => s.id), ...step });
    return { closed: closing.size, kept: tabIds.length - closing.size };
  });
}

/** Opens saved tabs again, back in their group. Returns how many could not be opened; those stay in the archive. */
export function unshelve(windowId: number, setId: string, only: string | null): Promise<{ opened: number; failed: number }> {
  return edit(async () => {
    const set = await getSet(setId);
    const wanted = set?.tabs.filter(t => !t.restoredAt && (!only || t.id === only)) ?? [];
    const opened = new Map<string, number>();
    for (const t of wanted) {
      const tab = await chrome.tabs.create({ windowId, url: t.url, active: only !== null }).catch(() => null);
      if (tab?.id !== undefined) opened.set(t.id, tab.id);
    }
    const look = set?.group;
    if (look && opened.size) {
      const ids = [...opened.values()] as [number, ...number[]];
      const home = (await queryGroups({ windowId })).find(g => (g.title ?? '') === look.title && g.color === look.color);
      if (home) await chrome.tabs.group({ groupId: home.id, tabIds: ids });
      else if (!only) await makeGroup(windowId, ids, { title: look.title, color: look.color }, look.by);
    }
    if (opened.size) await updateTabs(setId, t => opened.has(t.id) ? { ...t, restoredAt: Date.now() } : t);
    return { opened: opened.size, failed: wanted.length - opened.size };
  });
}
