// Parameters that only say where a visit came from. Everything else in an address, including the part after #, can change the page.
const TRACKING = /^(utm_\w+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|twclid|ttclid|igshid|mc_cid|mc_eid|yclid|_hsenc|_hsmi)$/i;

/** Two tabs with the same key show the same address. The # part stays: two Gmail messages differ only there. */
export function pageKey(url: string): string {
  const at = url.indexOf('?');
  const hash = url.indexOf('#');
  if (at < 0 || (hash >= 0 && hash < at)) return url;
  const end = hash < 0 ? url.length : hash;
  const query = url.slice(at + 1, end);
  const kept = query.split('&').filter(p => !TRACKING.test(p.split('=')[0]!)).join('&');
  return url.slice(0, at) + (kept ? `?${kept}` : '') + url.slice(end);
}

// Parameters that change how a page was reached or is framed, not which page it is. Only trusted when the titles match too.
const VIEW = /^(pvs|source|ref|ref_src|referrer|from|usp|si|feature|spm|share|authuser|hl)$/i;

/** A looser key for two tabs that also have the same title: http or https, www, a last slash, and a jump to a place in the page do not matter. */
export function looseKey(url: string): string {
  const u = URL.parse(pageKey(url));
  if (!u || !/^https?:$/.test(u.protocol)) return url;
  const query = u.search.slice(1).split('&').filter(p => p && !VIEW.test(p.split('=')[0]!)).join('&');
  const hash = /^#([\w-]*|(heading|gid)=[\w.-]+)$/.test(u.hash) ? '' : u.hash;   // anything longer, such as #inbox/AAA, can be another page
  return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}?${query}${hash}`;
}

/** The website's name, or null for pages that are not on the web (files, Chrome's own pages). */
export function siteOf(url: string): string | null {
  const u = URL.parse(url);
  return u && (u.protocol === 'https:' || u.protocol === 'http:') ? u.hostname : null;
}

export const shortSite = (site: string) => site.replace(/^(www|m)\./, '');

export function isExcluded(site: string, excluded: string[]): boolean {
  return excluded.some(e => site === e || site.endsWith(`.${e}`));
}

/** What someone typed as a website to leave out: "https://Mail.Google.com/x" and "mail.google.com" mean the same. */
export function parseSite(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  const site = siteOf(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  return site && /^[^.]+(\.[^.]+)+$|^localhost$/.test(site) ? shortSite(site) : null;
}

/** Pages Chrome can open again from their address alone. Others are never closed. */
export function canReopen(url: string): boolean {
  return /^(https?|file|chrome|chrome-extension):\/\/./i.test(url) && !/^chrome:\/\/(newtab|new-tab-page)\b/i.test(url);
}

/** On a Mac, Chrome gives a shortcut as symbols: "⇧⌘K". Many people cannot read those, so write "Cmd+Shift+K". */
export function spellKeys(keys: string): string {
  const names = [['⌘', 'Cmd'], ['⌃', 'Ctrl'], ['⌥', 'Option'], ['⇧', 'Shift']] as const;
  const rest = keys.replace(/[⌘⌃⌥⇧]/g, '');
  return rest === keys ? keys : [...names.filter(([symbol]) => keys.includes(symbol)).map(([, name]) => name), rest].join('+');
}
