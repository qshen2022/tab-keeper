import { looseKey, pageKey, siteOf } from './urls.ts';

type Tab = Pick<chrome.tabs.Tab, 'id' | 'url' | 'active' | 'pinned' | 'groupId' | 'lastAccessed'> & { title?: string | undefined };

/** Sets of tabs open on the same page. The first tab of each set is the one worth keeping. */
export function findDuplicates<T extends Tab>(tabs: T[]): T[][] {
  const setOf = new Map<string, T[]>();
  for (const tab of tabs) {
    if (!tab.url || /^(about:|chrome:)/.test(tab.url)) continue;
    const title = tab.title?.trim();
    const keys = [pageKey(tab.url), ...(title ? [`${title}\n${looseKey(tab.url)}`] : [])];
    const set = [...new Set(keys.flatMap(k => setOf.get(k) ?? [])), tab];
    for (const t of set) {
      const name = t.title?.trim();
      setOf.set(pageKey(t.url!), set);
      if (name) setOf.set(`${name}\n${looseKey(t.url!)}`, set);
    }
  }
  const worth = (t: T) => [t.pinned, t.active, t.groupId !== -1, t.lastAccessed ?? 0].map(Number);
  return [...new Set(setOf.values())].filter(set => set.length > 1).map(set => set.sort((a, b) => {
    const x = worth(a), y = worth(b);
    const i = x.findIndex((v, n) => v !== y[n]);
    return i < 0 ? 0 : y[i]! - x[i]!;
  }));
}

/** The copies that can be closed: all but the one worth keeping, and never a pinned tab. */
export const extraCopies = <T extends Tab>(sets: T[][]): T[] => sets.flatMap(set => set.slice(1)).filter(t => !t.pinned);

/**
 * Sets of tabs with the same title on the same website but at different addresses. They may be one page opened twice or
 * two pages that share a name, and only the person can tell, so these are shown and never closed together.
 */
export function findSameTitle<T extends Tab>(tabs: T[]): T[][] {
  const pages = tabs.filter(t => t.title?.trim() && t.url && siteOf(t.url));
  const sets = Map.groupBy(pages, t => `${new URL(t.url!).host} ${t.title!.trim()}`);
  return [...sets.values()].map(set => [...new Map(set.map(t => [looseKey(t.url!), t])).values()]).filter(set => set.length > 1);
}

/** The part of each address that differs, from the last separator before the difference. */
export function whatDiffers(urls: string[]): string[] {
  const first = urls[0] ?? '';
  let same = 0;
  while (same < first.length && urls.every(u => u[same] === first[same])) same++;
  while (same > 0 && !/[/?#&]/.test(first[same - 1]!)) same--;
  return urls.map(u => u.slice(Math.max(0, same - 1)) || '/');
}
