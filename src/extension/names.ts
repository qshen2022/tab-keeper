// The number of tabs after a folded group's name: "Paris trip (7)". Chrome has no place for it, so it goes into the
// name itself. Everything else in the extension reads groups through here and only ever sees the name without it.
type Group = chrome.tabGroups.TabGroup;

const SPACE = ' ';   // a no-break space tells our number from one the person typed, as in "Plan (2)"
const OURS = new RegExp(`${SPACE}\\(\\d+\\)`, 'g');

export const plainName = (title: string | undefined) => (title ?? '').replace(OURS, '');

/**
 * The name a group should get now, or null to leave it. `tabs` is the number to show, 0 for none; `before` is what this
 * Chrome showed last. Chrome syncs names between computers, and the same group may be open on one and folded on another.
 * So a number that came from elsewhere stays until something changes here, or two computers would rename it forever.
 */
export function newName(title: string | undefined, tabs: number, before: number | undefined): string | null {
  const now = title ?? '', name = plainName(title);
  if (tabs === before && (!tabs || now !== name)) return null;
  const next = tabs ? `${name}${SPACE}(${tabs})` : name;
  return next === now ? null : next;
}

export const plain = (g: Group): Group => ({ ...g, title: plainName(g.title) });
export const queryGroups = async (query: chrome.tabGroups.QueryInfo) => (await chrome.tabGroups.query(query)).map(plain);
export const getGroup = async (id: number) => plain(await chrome.tabGroups.get(id));
