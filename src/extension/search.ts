export type Searchable = { title: string; url: string; group: string; at: number };

const fold = (text: string) => text.normalize('NFKC').toLowerCase();

function readable(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

/**
 * Every word must appear somewhere in the title, address or group name. Matching looks for plain pieces of text,
 * so Chinese works without knowing where words begin. Title matches come first, then the most recently used.
 */
export function search<T extends Searchable>(items: T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found: { item: T; score: number }[] = [];
  for (const item of items) {
    const title = fold(item.title), rest = `${fold(item.group)}\n${fold(readable(item.url))}`;
    if (!words.every(w => title.includes(w) || rest.includes(w))) continue;
    const inTitle = words.filter(w => title.includes(w)).length / words.length;
    found.push({ item, score: inTitle * 2 + (title.startsWith(words[0]!) ? 1 : 0) });
  }
  return found.sort((a, b) => b.score - a.score || b.item.at - a.item.at).map(f => f.item);
}
