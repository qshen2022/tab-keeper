// Saved tabs, kept in this browser profile. A tab is closed only after its record is safely on disk.
import type { MadeBy } from './state.ts';

export type SavedTab = { id: string; title: string; url: string; restoredAt: number | null };
export type SavedSet = {
  id: string;
  savedAt: number;
  group: { title: string; color: `${chrome.tabGroups.Color}`; by: MadeBy | null } | null;
  tabs: SavedTab[];
};

const STORE = 'sets';
const KEEP_RESTORED_MS = 30 * 24 * 60 * 60_000;
let opened: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  return opened ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('archive', 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => {
      r.result.onversionchange = () => { r.result.close(); opened = undefined; };
      resolve(r.result);
    };
    r.onerror = () => { opened = undefined; reject(r.error); };
  });
}

/** Resolves only when the whole change is on disk ("strict"), not merely accepted. */
async function change(work: (store: IDBObjectStore) => void): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite', { durability: 'strict' });
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('archive write failed'));
    work(tx.objectStore(STORE));
  });
  await chrome.storage.session.set({ archiveChanged: Date.now() });   // tells open panels to reload
}

async function get<T>(ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const r = ask(db.transaction(STORE).objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export const saveSets = (sets: SavedSet[]) => change(store => sets.forEach(s => store.put(s)));
export const deleteSet = (id: string) => change(store => store.delete(id));
export const getSet = (id: string): Promise<SavedSet | undefined> => get(store => store.get(id) as IDBRequest<SavedSet | undefined>);

/** Newest first. Tabs already opened again are left out unless `all` is set. */
export async function listSets(all = false): Promise<SavedSet[]> {
  const sets = await get(store => store.getAll() as IDBRequest<SavedSet[]>);
  return sets.map(s => all ? s : { ...s, tabs: s.tabs.filter(t => !t.restoredAt) }).filter(s => s.tabs.length).sort((a, b) => b.savedAt - a.savedAt);
}

/** Changes some tabs of one set in a single step, so that two quick clicks cannot undo each other. */
export function updateTabs(id: string, edit: (tab: SavedTab) => SavedTab | null): Promise<void> {
  return change(store => {
    const r = store.get(id) as IDBRequest<SavedSet | undefined>;
    r.onsuccess = () => {
      if (!r.result) return;
      const tabs = r.result.tabs.flatMap(t => edit(t) ?? []);
      if (tabs.length) store.put({ ...r.result, tabs }); else store.delete(id);
    };
  });
}

/** Opened tabs stay on record for a month, in case Chrome crashes before it remembers them itself. */
export async function forgetOldRestored(): Promise<void> {
  const limit = Date.now() - KEEP_RESTORED_MS;
  for (const s of await listSets(true)) if (s.tabs.some(t => t.restoredAt && t.restoredAt < limit)) await updateTabs(s.id, t => t.restoredAt && t.restoredAt < limit ? null : t);
}

const escape = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** A bookmarks file: it opens as a page of links, and every browser can import it. */
export function toBookmarks(sets: SavedSet[], untitled: string): string {
  const folder = (s: SavedSet) => {
    const at = Math.floor(s.savedAt / 1000);
    return `<DT><H3 ADD_DATE="${at}">${escape(s.group?.title || untitled)}</H3>\n<DL><p>\n${s.tabs.map(t => `<DT><A HREF="${escape(t.url)}" ADD_DATE="${at}">${escape(t.title || t.url)}</A>`).join('\n')}\n</DL><p>`;
  };
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>tab-keeper</TITLE>\n<H1>tab-keeper</H1>\n<DL><p>\n${sets.map(folder).join('\n')}\n</DL><p>\n`;
}
