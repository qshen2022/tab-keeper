// What the extension may ask the helper to do, and what an answer must look like.
// Both sides run these checks: tab titles are written by strangers, so neither side trusts the other's text.

export type Mode = 'organize' | 'place' | 'split';
export type TabInput = { id: number; title: string; site: string };
export type GroupInput = { key: string; name: string; examples: string[] };
/** How the person wants their tabs grouped. `rules` is their own text, in their own words. */
export type Style = { by: 'task' | 'topic'; size: 'few' | 'normal' | 'many'; language: Language; rules: string };
export type GroupingRequest = { mode: Mode; tabs: TabInput[]; groups: GroupInput[]; style: Style };
export type Grouping = {
  existing: { key: string; ids: number[] }[];
  groups: { name: string; ids: number[] }[];
  other: number[];
};
export type Checked<T> = { ok: true; value: T } | { ok: false; why: string };

/** Languages for group names. "tabs": the language most tabs of the group use. */
export const LANGUAGES = { en: 'English', 'zh-CN': '简体中文', 'zh-TW': '繁體中文', ja: '日本語', ko: '한국어', es: 'Español', fr: 'Français', de: 'Deutsch', pt: 'Português', tabs: '' } as const;
export type Language = keyof typeof LANGUAGES;
export const STYLE: Style = { by: 'task', size: 'normal', language: 'en', rules: '' };

export const LIMITS = { rules: 1000, tabs: 400, groups: 60, examples: 8, title: 200, site: 253, name: 24, newGroups: 40 };

// Control, zero-width and text-direction characters can hide or reorder text.
const HIDDEN = /[[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]--\p{Join_Control}]/gv;

export function cleanText(text: string, max: number): string {
  return [...text.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('');
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).sort().join() === [...keys].sort().join();
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max * 2; // a character can take two code units
const unique = (values: unknown[]) => new Set(values).size === values.length;

export function checkRequest(raw: unknown): Checked<GroupingRequest> {
  const fail = (why: string) => ({ ok: false as const, why });
  if (!isObject(raw) || !hasOnly(raw, ['mode', 'tabs', 'groups', 'style'])) return fail('wrong request shape');
  const { mode, tabs, groups, style } = raw;
  if (!isObject(style) || !hasOnly(style, ['by', 'size', 'language', 'rules']) || !['task', 'topic'].includes(style.by as string) || !['few', 'normal', 'many'].includes(style.size as string)
    || typeof style.language !== 'string' || !Object.hasOwn(LANGUAGES, style.language) || !isText(style.rules, LIMITS.rules)) return fail('wrong style');
  if (mode !== 'organize' && mode !== 'place' && mode !== 'split') return fail('unknown mode');
  if (!Array.isArray(tabs) || !tabs.length || tabs.length > LIMITS.tabs) return fail('wrong number of tabs');
  if (!Array.isArray(groups) || groups.length > LIMITS.groups || (mode !== 'place' && groups.length)) return fail('wrong number of groups');
  for (const t of tabs) {
    if (!isObject(t) || !hasOnly(t, ['id', 'title', 'site']) || !Number.isInteger(t.id) || !isText(t.title, LIMITS.title) || !isText(t.site, LIMITS.site)) return fail('wrong tab shape');
  }
  for (const g of groups) {
    if (!isObject(g) || !hasOnly(g, ['key', 'name', 'examples']) || typeof g.key !== 'string' || !/^g\d{1,3}$/.test(g.key) || !isText(g.name, LIMITS.title)
      || !Array.isArray(g.examples) || g.examples.length > LIMITS.examples || !g.examples.every(e => isText(e, LIMITS.title))) return fail('wrong group shape');
  }
  if (!unique(tabs.map(t => t.id)) || !unique(groups.map(g => g.key))) return fail('repeated id');
  return { ok: true, value: raw as GroupingRequest };
}

/** Turns a model's answer into a safe grouping, or refuses it. Small slips are repaired by leaving the tab ungrouped. */
export function checkAnswer(raw: unknown, request: GroupingRequest): Checked<Grouping> {
  const fail = (why: string) => ({ ok: false as const, why });
  if (!isObject(raw) || !hasOnly(raw, ['existing', 'groups', 'other'])) return fail('wrong answer shape');
  const { existing, groups, other } = raw;
  if (!Array.isArray(existing) || !Array.isArray(groups) || !Array.isArray(other)) return fail('wrong answer shape');
  if (groups.length > LIMITS.newGroups) return fail('too many groups');

  const wanted = new Set(request.tabs.map(t => t.id));
  const seen = new Set<number>();
  let slips = 0;
  const take = (ids: unknown[]) => ids.filter((id): id is number => {
    if (typeof id !== 'number' || !wanted.has(id) || seen.has(id)) { slips++; return false; }
    seen.add(id);
    return true;
  });

  const known = new Map(request.groups.map(g => [g.key, g]));
  const byKey = new Map<string, number[]>();
  const byName = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, key: string, ids: number[]) => map.set(key, [...(map.get(key) ?? []), ...ids]);

  for (const g of existing) {
    if (!isObject(g) || !hasOnly(g, ['key', 'ids']) || typeof g.key !== 'string' || !Array.isArray(g.ids)) return fail('wrong group shape');
    if (!known.has(g.key)) return fail('unknown group');
    add(byKey, g.key, take(g.ids));
  }
  for (const g of groups) {
    if (!isObject(g) || !hasOnly(g, ['name', 'ids']) || typeof g.name !== 'string' || !Array.isArray(g.ids)) return fail('wrong group shape');
    const name = cleanText(g.name, LIMITS.name);
    const same = request.groups.find(k => k.name === name);
    if (same) add(byKey, same.key, take(g.ids));
    else if (name) add(byName, name, take(g.ids));
  }
  const loose = take(other);
  for (const id of wanted) if (!seen.has(id)) { slips++; loose.push(id); }
  if (slips > Math.max(1, wanted.size * 0.1)) return fail('too many wrong tab ids');

  // A group of one tells the user nothing, so that tab stays ungrouped.
  for (const [name, ids] of byName) if (ids.length < 2) { loose.push(...ids); byName.delete(name); }
  return {
    ok: true,
    value: {
      existing: [...byKey].filter(([, ids]) => ids.length).map(([key, ids]) => ({ key, ids })),
      groups: [...byName].map(([name, ids]) => ({ name, ids })),
      other: loose,
    },
  };
}
