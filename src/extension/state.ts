// Everything the extension remembers apart from the archive. "session" is forgotten when Chrome quits, because
// tab and group numbers mean nothing after that; "local" stays.
import { STYLE } from '../shared/grouping.ts';
import type { Style } from '../shared/grouping.ts';
import type { ErrorCode, Status } from '../shared/protocol.ts';

export type Settings = { auto: boolean; model: string | null; excluded: string[]; welcomed: boolean; autoAsked: boolean; stayOpen: boolean; foldOthers: boolean; countTabs: boolean } & Omit<Style, 'by'> & { by: Style['by'] | 'site' };
export type GroupLook = { title: string; color: `${chrome.tabGroups.Color}`; collapsed: boolean };
export type JobKind = 'organize' | 'split' | 'auto' | 'sign-in';
export type Job = { kind: JobKind; windowId: number | null; at: number };
export type Notice = { text: string; error: ErrorCode | 'failed' | null; detail: string | null; windowId: number | null; at: number };
/** Steps with the same `run` came from one click and are undone together. */
export type Undo = { run?: string | undefined } & (
  | { type: 'arrange'; windowId: number; order: { id: number; groupId: number }[]; groups: Record<number, GroupLook>; moved: { id: number; to: number }[] }
  /** `from` is the window the tabs were closed in, when that is not `windowId`. */
  | { type: 'archive'; windowId: number; setIds: string[]; from?: number | undefined }
  | { type: 'merge'; windowId: number; windows: OldWindow[] });
export type OldWindow = { id: number; left?: number | undefined; top?: number | undefined; width?: number | undefined; height?: number | undefined; active: number | null; tabs: { id: number; groupId: number; pinned: boolean }[]; regroup: (GroupLook & { id: number; by: MadeBy })[] };
export type Helper = { state: 'unknown' | 'missing' | 'ready'; status: Status | null };
/** Groups by website are kept apart from groups by task, so that the AI never sorts tabs into a website's group. */
export type MadeBy = 'task' | 'site';
export type OwnGroup = { id: number; session: string; title: string; color: string; by: MadeBy; at: number };
/** Pages to leave ungrouped. "user": taken out of a group by hand. "undo": grouped, then undone. */
export type Left = { key: string; why: 'user' | 'undo' };

type Local = { settings: Settings; own: OwnGroup[]; left: Left[] };
type Session = {
  id: string; job: Job | null; notice: Notice | null; undo: Undo[]; helper: Helper;
  assigned: Record<number, number>; counted: Record<number, number>; considered: string[]; autoPausedUntil: number; autoLast: number; archiveChanged: number;
};

const LOCAL: Local = { settings: { auto: false, model: null, excluded: [], welcomed: false, autoAsked: false, stayOpen: false, foldOthers: true, countTabs: true, ...STYLE }, own: [], left: [] };
const SESSION: Session = { id: '', job: null, notice: null, undo: [], helper: { state: 'unknown', status: null }, assigned: {}, counted: {}, considered: [], autoPausedUntil: 0, autoLast: 0, archiveChanged: 0 };

async function read<T extends object, K extends keyof T & string>(area: chrome.storage.StorageArea, defaults: T, key: K): Promise<T[K]> {
  const value = (await area.get(key))[key] as T[K] | undefined, usual = structuredClone(defaults[key]);
  return key === 'settings' ? { ...usual, ...value } : value ?? usual;   // settings added by an update get their usual value
}

export const local = <K extends keyof Local>(key: K) => read(chrome.storage.local, LOCAL, key);
export const session = <K extends keyof Session>(key: K) => read(chrome.storage.session, SESSION, key);
export const setLocal = (values: Partial<Local>) => chrome.storage.local.set(values);
export const setSession = (values: Partial<Session>) => chrome.storage.session.set(values);

/** Runs jobs one after another. A failed job does not block the next. */
export function queue() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next.catch(() => {});
    return next;
  };
}

const inOrder = queue();
/** Reads, edits and writes one value without another edit slipping in between. */
export const editLocal = <K extends keyof Local>(key: K, edit: (value: Local[K]) => Local[K]) =>
  inOrder(async () => setLocal({ [key]: edit(await local(key)) }));
export const editSession = <K extends keyof Session>(key: K, edit: (value: Session[K]) => Session[K]) =>
  inOrder(async () => setSession({ [key]: edit(await session(key)) }));

/** Text in the browser's language. When the first value is 1 and there is a "_one" text, that one is used. */
export function t(name: string, ...values: (string | number)[]): string {
  const texts = values.map(String);
  return (values[0] === 1 && chrome.i18n.getMessage(`${name}_one`, texts)) || chrome.i18n.getMessage(name, texts) || name;
}
