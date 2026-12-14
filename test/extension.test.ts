import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { toBookmarks } from '../src/extension/archive.ts';
import { extraCopies, findDuplicates, findSameTitle, whatDiffers } from '../src/extension/duplicates.ts';
import { newName, plainName } from '../src/extension/names.ts';
import { search } from '../src/extension/search.ts';
import { canReopen, isExcluded, pageKey, parseSite, spellKeys } from '../src/extension/urls.ts';

test('addresses: only tracking parameters are ignored', () => {
  const same = (a: string, b: string) => pageKey(a) === pageKey(b);
  assert.ok(same('https://a.example/x?id=1&utm_source=mail&gclid=9', 'https://a.example/x?id=1'));
  assert.ok(same('https://a.example/x?utm_source=mail#top', 'https://a.example/x#top'));
  assert.ok(!same('https://mail.google.com/mail/u/0/#inbox/AAA', 'https://mail.google.com/mail/u/0/#inbox/BBB'));
  assert.ok(!same('https://a.example/x?id=1', 'https://a.example/x?id=2'));
  assert.ok(!same('https://a.example/#/a?utm_source=1', 'https://a.example/#/a'));
  assert.equal(pageKey('https://a.example/?q=%E4%B8%AD&b'), 'https://a.example/?q=%E4%B8%AD&b');
});

test('duplicates: keeps the pinned, current, grouped or latest tab', () => {
  const tab = (id: number, url: string, more = {}) => ({ id, url, active: false, pinned: false, groupId: -1, lastAccessed: id, ...more });
  const sets = findDuplicates([tab(1, 'https://a.example/', { groupId: 5 }), tab(2, 'https://a.example/'), tab(3, 'https://a.example/?utm_source=x', { active: true }), tab(4, 'https://b.example/'), tab(5, 'chrome://newtab/'), tab(6, 'chrome://newtab/')]);
  assert.deepEqual(sets.map(s => s.map(t => t.id)), [[3, 1, 2]]);
  assert.deepEqual(extraCopies(findDuplicates([tab(1, 'https://a.example/', { pinned: true }), tab(2, 'https://a.example/', { pinned: true }), tab(3, 'https://a.example/')])).map(t => t.id), [3]);
});

test('duplicates: the same page at a slightly different address counts only when the titles match', () => {
  const tab = (id: number, title: string, url: string) => ({ id, title, url, active: false, pinned: false, groupId: -1, lastAccessed: id });
  const same = (a: string, b: string, other = 'T') => findDuplicates([tab(1, 'T', a), tab(2, other, b)]).length === 1;
  for (const [a, b] of [['https://a.example/x', 'http://www.a.example/x/'], ['https://n.example/p-1?pvs=4', 'https://n.example/p-1'], ['https://a.example/doc', 'https://a.example/doc#part-2'], ['https://d.example/d/1/edit#heading=h.a1', 'https://d.example/d/1/edit']] as const) {
    assert.ok(same(a, b), b);
    assert.ok(!same(a, b, 'Other'), b);
  }
  for (const [a, b] of [['https://n.example/note-1', 'https://n.example/note-2'], ['https://a.example/x?id=1', 'https://a.example/x?id=2'], ['https://m.example/#inbox/AAA', 'https://m.example/#inbox/BBB'], ['http://localhost:3000/', 'http://localhost:4000/']] as const) assert.ok(!same(a, b), b);
  assert.deepEqual(findDuplicates([tab(1, 'A', 'https://a.example/x?utm_source=1'), tab(2, 'B', 'https://a.example/y'), tab(3, 'A', 'https://a.example/x/'), tab(4, 'C', 'https://a.example/x/')]).map(s => s.map(t => t.id).sort()), [[1, 3, 4]]);
});

test('same title: only on one website, at different addresses, exact copies counted once', () => {
  const tab = (id: number, title: string, url: string) => ({ id, title, url, active: false, pinned: false, groupId: -1, lastAccessed: id });
  const sets = findSameTitle([
    tab(1, 'quick note', 'https://notes.example/a-1'), tab(2, 'quick note ', 'https://notes.example/b-2'), tab(3, 'quick note', 'https://notes.example/b-2?utm_source=x'),
    tab(4, 'quick note', 'https://other.example/a-1'), tab(5, 'Once', 'https://notes.example/c'), tab(6, '', 'https://x.example/1'), tab(7, '', 'https://x.example/2'),
    tab(8, 'App', 'http://localhost:3000/'), tab(9, 'App', 'http://localhost:4000/'), tab(10, 'Copy', 'https://c.example/'), tab(11, 'Copy', 'https://c.example/'),
  ]);
  assert.deepEqual(sets.map(s => s.map(t => t.url)), [['https://notes.example/a-1', 'https://notes.example/b-2?utm_source=x']]);
  assert.deepEqual(whatDiffers(['https://a.example/', 'https://a.example/room/12']), ['/', '/room/12']);
  assert.deepEqual(whatDiffers(['https://a.example/x?id=14&b', 'https://a.example/x?id=15&b']), ['?id=14&b', '?id=15&b']);
  assert.deepEqual(whatDiffers(['https://a.example/x', 'https://a.example/x#top']), ['/x', '/x#top']);
});

test('search: Chinese, several words, encoded addresses, group names', () => {
  const items = [
    { title: '厨房台面怎么选 - 知乎', url: 'https://zhihu.com/1', group: '装修', at: 1 },
    { title: 'Kitchen remodel cost', url: 'https://b.example/', group: '', at: 2 },
    { title: 'Wiki', url: 'https://zh.wikipedia.org/wiki/%E5%8E%A8%E6%88%BF', group: '', at: 3 },
    { title: '100% off', url: 'https://c.example/%', group: '', at: 4 },
  ];
  const titles = (q: string) => search(items, q).map(i => i.title);
  assert.deepEqual(titles('厨房'), ['厨房台面怎么选 - 知乎', 'Wiki']);
  assert.deepEqual(titles('台面 知乎'), ['厨房台面怎么选 - 知乎']);
  assert.deepEqual(titles('装修'), ['厨房台面怎么选 - 知乎']);
  assert.deepEqual(titles('ＫＩＴＣＨＥＮ'), ['Kitchen remodel cost']);
  assert.deepEqual(titles('100%'), ['100% off']);
  assert.deepEqual(titles('  '), []);
});

test('shortcuts are written out', () => {
  assert.deepEqual(['⇧⌘K', '⌥K', '⌃G', 'Ctrl+Shift+K', ''].map(spellKeys), ['Cmd+Shift+K', 'Option+K', 'Ctrl+G', 'Ctrl+Shift+K', '']);
});

test('websites to leave out', () => {
  assert.equal(parseSite(' https://WWW.Example.com/a '), 'example.com');
  assert.equal(parseSite('mail.google.com'), 'mail.google.com');
  for (const bad of ['', 'hello', 'a b.com', 'ftp://x.com']) assert.equal(parseSite(bad), null, bad);
  assert.ok(isExcluded('mail.example.com', ['example.com']));
  assert.ok(!isExcluded('notexample.com', ['example.com']));
});

test('never closes a page whose address cannot bring it back', () => {
  for (const url of ['https://a.example/', 'file:///a.pdf', 'chrome://settings/', 'chrome-extension://abc/x.html']) assert.ok(canReopen(url), url);
  for (const url of ['', 'about:blank', 'chrome://newtab/', 'data:text/html,hi', 'blob:https://a.example/1', 'javascript:1']) assert.ok(!canReopen(url), url);
});

test('export: titles cannot add their own HTML', () => {
  const html = toBookmarks([{ id: '1', savedAt: 0, group: null, tabs: [{ id: 'a', title: '</A><script>x</script>', url: 'https://a.example/?a="&b', restoredAt: null }] }], '未分组');
  assert.ok(!html.includes('<script>') && !html.includes('a="&b'));
});

test('every text exists in both languages with the same values, and every text used exists', () => {
  const texts = JSON.parse(fs.readFileSync('src/extension/messages.json', 'utf8')) as Record<string, string[]>;
  const values = (s: string) => [...new Set(s.match(/\$\d/g))].sort().join();
  for (const [name, both] of Object.entries(texts)) {
    assert.equal(both.length, 2, name);
    assert.equal(values(both[0]!), values(both[1]!), name);
  }
  const code = ['panel.ts', 'background.ts', 'panel.html'].map(f => fs.readFileSync(`src/extension/${f}`, 'utf8')).join('\n');
  const used = [...code.matchAll(/\bt\('([a-z_]+)'|data-t(?:-label)?="([a-z_]+)"/g)].map(m => m[1] ?? m[2]!);
  assert.ok(used.length > 50);
  for (const name of used) assert.ok(texts[name], name);
  const codes = [...fs.readFileSync('src/shared/protocol.ts', 'utf8').matchAll(/\| '([a-z-]+)'/g)].map(m => m[1]!).filter(c => c !== 'cancelled');
  for (const c of [...codes, 'failed']) assert.ok(texts[`error_${c.replaceAll('-', '_')}`], c);
});

test('folded groups: the number of tabs after the name', () => {
  const seven = newName('Trip', 7, undefined)!;
  assert.equal(seven, 'Trip\u00a0(7)');
  assert.equal(plainName(seven), 'Trip');
  assert.equal(newName(seven, 7, 7), null);
  assert.equal(newName(seven, 8, 7), 'Trip\u00a0(8)');
  assert.equal(newName(seven, 0, 7), 'Trip');
  assert.equal(newName('Journey', 7, 7), 'Journey\u00a0(7)');   // renamed while folded
  assert.equal(plainName(`${seven} to Rome`), 'Trip to Rome');
  assert.equal(plainName('Plan (2)'), 'Plan (2)');   // typed by the person
  assert.equal(plainName(newName('', 3, undefined)!), '');
});

test('folded groups: two computers that share a group stop renaming it', () => {
  for (const [a, b] of [[7, 0], [7, 6]] as const) {   // folded here and open there; folded on both, but one tab did not sync
    let title = 'Trip', changes = 0;
    const last: (number | undefined)[] = [undefined, undefined];
    for (let i = 0; i < 20; i++) {
      const next = newName(title, i % 2 ? b : a, last[i % 2]);
      last[i % 2] = i % 2 ? b : a;
      if (next !== null) { title = next; changes++; }
    }
    assert.ok(changes <= 3, String(changes));
    assert.equal(plainName(title), 'Trip');
  }
});
