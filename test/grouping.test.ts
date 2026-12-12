import assert from 'node:assert/strict';
import { test } from 'node:test';
import { instructions } from '../src/host/prompt.ts';
import { checkAnswer, checkRequest, cleanText, STYLE } from '../src/shared/grouping.ts';
import type { GroupingRequest } from '../src/shared/grouping.ts';

const tabs = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, title: `Tab ${i + 1}`, site: 'a.example' }));
const request: GroupingRequest = { mode: 'place', tabs, groups: [{ key: 'g1', name: 'Trip', examples: ['Hotel'] }], style: STYLE };
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const right = { existing: [{ key: 'g1', ids: range(1, 5) }], groups: [{ name: 'New', ids: range(6, 10) }], other: range(11, 20) };

test('the chosen style reaches the instructions', () => {
  assert.match(instructions('organize'), /always in English/);
  assert.doesNotMatch(instructions('organize'), /<rules>|few, big|many small/);
  const all = instructions('place', { by: 'topic', size: 'few', language: 'zh-CN', rules: ' Each client apart \n' });
  for (const part of ['always in 简体中文', 'Group by subject', 'few, big groups', '<rules>\nEach client apart\n</rules>']) assert.ok(all.includes(part), part);
  assert.match(instructions('organize', { ...STYLE, language: 'tabs' }), /language most of that group's tabs use/);
});

test('keeps a correct answer as it is', () => assert.deepEqual(checkAnswer(right, request), { ok: true, value: right }));

test('refuses answers of the wrong shape', () => {
  for (const bad of [null, [], 'x', {}, { groups: [] }, { ...right, note: 'hi' }, { ...right, other: 'all' }, { ...right, groups: [{ name: 'New' }] }, { ...right, groups: [{ name: 1, ids: [] }] },
    { ...right, groups: [{ name: 'New', ids: [], color: 'red' }] }, { ...right, existing: [{ key: 'g9', ids: [1] }] }, { ...right, groups: Array(41).fill({ name: 'x', ids: [] }) },
    { existing: [], groups: [], other: [] }, { existing: [], groups: [{ name: 'x', ids: range(100, 120) }], other: [] }, { ...right, other: ['11', '12', '13'] }]) {
    assert.equal(checkAnswer(bad, request).ok, false, JSON.stringify(bad));
  }
});

test('repairs one or two slips by leaving the tab ungrouped', () => {
  const r = checkAnswer({ ...right, groups: [{ name: 'New', ids: [...range(6, 10), 999] }], other: range(11, 19) }, request);
  assert.deepEqual(r.ok && r.value.other, range(11, 20));
  const twice = checkAnswer({ ...right, groups: [{ name: 'New', ids: [5, ...range(6, 10)] }] }, request);
  assert.deepEqual(twice.ok && twice.value.groups, [{ name: 'New', ids: range(6, 10) }]);
});

test('does not make a group of one, and joins groups with the same name', () => {
  const r = checkAnswer({ existing: [], groups: [{ name: 'Solo', ids: [1] }, { name: 'Trip', ids: [2, 3] }, { name: 'B', ids: [4] }, { name: ' B ', ids: [5] }], other: range(6, 20) }, request);
  assert.deepEqual(r.ok && r.value, { existing: [{ key: 'g1', ids: [2, 3] }], groups: [{ name: 'B', ids: [4, 5] }], other: [...range(6, 20), 1] });
});

test('cleans hidden characters out of names but keeps emoji whole', () => {
  const hidden = String.fromCodePoint(0x202e), zero = String.fromCodePoint(0x200b);
  assert.equal(cleanText(`  a${hidden}b\n\t${zero} c `, 20), 'a b c');
  assert.equal(cleanText('👨‍👩‍👧 家庭', 20), '👨‍👩‍👧 家庭');
  assert.equal(cleanText('东'.repeat(50), 24).length, 24);
});

test('refuses requests the extension should never send', () => {
  assert.equal(checkRequest(request).ok, true);
  for (const bad of [{ ...request, mode: 'chat' }, { ...request, tabs: [] }, { ...request, extra: 1 }, { ...request, style: { ...STYLE, language: 'Klingon' } }, { ...request, style: { ...STYLE, language: 'toString' } }, { ...request, style: { ...STYLE, by: 'site' } }, { ...request, style: { ...STYLE, rules: 'x'.repeat(3000) } }, { ...request, mode: 'organize' }, { ...request, tabs: [tabs[0], tabs[0]] },
    { ...request, tabs: [{ ...tabs[0], url: 'https://a.example/secret' }] }, { ...request, tabs: [{ id: 1, title: 'x'.repeat(5000), site: '' }] }, { ...request, groups: [{ key: 'x', name: '', examples: [] }] }]) {
    assert.equal(checkRequest(bad).ok, false, JSON.stringify(bad).slice(0, 80));
  }
});
