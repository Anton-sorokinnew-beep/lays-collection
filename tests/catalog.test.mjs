import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import './photo-check.test.mjs';
import { FLAGS, selectItems, facetCounts, indexVariants, normalize, pickHeroPhotos, readState, stateParams, plural } from '../public/core.mjs';

const data = JSON.parse(readFileSync(new URL('../public/catalog.json', import.meta.url)));
const items = data.items;
const blank = { q: '', country: '', type: '', flavor: '', sort: 'newest' };

test('Wishlist photos and Ozon listings identify distinct packs outside the collection and incoming list', () => {
  const wishes = JSON.parse(readFileSync(new URL('../public/wishes.json', import.meta.url))).items;
  const spoilers = JSON.parse(readFileSync(new URL('../public/spoilers.json', import.meta.url))).items;
  const existing = new Set([...items, ...spoilers].map(item => item.id));
  const links = new Set();
  const skus = new Set();
  for (const wish of wishes) {
    assert.ok(!existing.has(wish.id), wish.id);
    existing.add(wish.id);
    assert.ok(wish.country && wish.type && wish.flavor);
    assert.equal(wish.image, `images/lists/${wish.id}.webp`);
    if (!wish.ozonUrl) continue;
    assert.match(wish.ozonUrl, /^https:\/\/ozon\.ru\/t\/[A-Za-z0-9]+$/);
    assert.match(wish.ozonSku, /^\d+$/);
    assert.ok(!links.has(wish.ozonUrl) && !skus.has(wish.ozonSku));
    links.add(wish.ozonUrl);
    skus.add(wish.ozonSku);
    assert.ok(wish.weightGrams > 0);
    if (wish.packCount) assert.ok(Number.isInteger(wish.packCount) && wish.packCount > 1);
  }
});

test('Every catalogue entry has two photos, valid metadata and a unique ID', () => {
  assert.ok(items.length > 0);
  assert.equal(data.total, items.length);
  assert.equal(new Set(items.map((i) => i.id)).size, items.length);
  for (const item of items) {
    assert.ok(item.country && item.type && item.flavor && FLAGS[item.country]);
    assert.ok(Number.isInteger(item.variant) && item.variant >= 1);
    assert.ok(Number.isFinite(Date.parse(item.addedAt)), `Missing addition date: ${item.id}`);
    for (const key of ['thumbnail', 'image']) {
      assert.match(item[key], /^images\/(thumbs|full)\/[a-f0-9]{16}\.webp\?v=[a-f0-9]{12}$/);
      const url = new URL(`../public/${item[key]}`, import.meta.url);
      const file = fileURLToPath(url);
      assert.ok(existsSync(file), item[key]);
      assert.equal(url.searchParams.get('v'), createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12));
    }
  }
  for (const [field, counts] of [['country', data.countries], ['type', data.types]]) {
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), data.total);
    for (const [name, count] of Object.entries(counts)) {
      assert.equal(items.filter((i) => i[field] === name).length, count);
    }
  }
});

test('Combined filters agree with the source and preserve different packaging variants', () => {
  for (const country of Object.keys(data.countries)) {
    assert.equal(selectItems(items, { ...blank, country }).length, data.countries[country]);
    for (const type of Object.keys(data.types)) {
      assert.equal(selectItems(items, { ...blank, country, type }).length, items.filter((i) => i.country === country && i.type === type).length);
    }
  }
  const cheese = selectItems(items, { ...blank, country: 'Россия', type: 'Классика', flavor: 'Сыр', sort: 'name' });
  assert.equal(cheese.length, 5);
  assert.deepEqual(cheese.map((i) => i.variant), [1, 2, 3, 4, 5]);
});

test('Search handles case, ё/е, punctuation, combined words and no matches', () => {
  assert.equal(normalize('ЗЕЛЁНЫЙ—ЛУК'), 'зеленый лук');
  const found = selectItems(items, { ...blank, q: 'РОССИЯ зеленый лук' });
  assert.ok(found.length >= 4);
  assert.ok(found.every((i) => i.country === 'Россия' && normalize(i.flavor).includes('зеленый лук')));
  assert.equal(selectItems(items, { ...blank, q: 'zxqv-неттакоговкуса' }).length, 0);
  assert.equal(selectItems(items, { ...blank, country: 'Польша', type: 'Тубус' }).length, 0);
  assert.ok(selectItems(items, { ...blank, q: 'Беларусь' }).some((i) => i.country === 'Беларусия'));
});

test('The hero collage picks different flavors and skips the previous selection', () => {
  const first = pickHeroPhotos(items, [], () => 0);
  const second = pickHeroPhotos(items, first.map((item) => item.flavor), () => 0);
  const flavors = [...first, ...second].map((item) => normalize(item.flavor));
  assert.equal(first.length, 3);
  assert.equal(second.length, 3);
  assert.equal(new Set(flavors).size, 6);
});

test('The hero collage fills available slots without repeating a flavor', () => {
  const samples = [{ flavor: 'Зелёный лук' }, { flavor: 'Зеленый лук' }, { flavor: 'Сыр' }];
  assert.deepEqual(pickHeroPhotos(samples, ['Зелёный лук'], () => 0), [samples[2], samples[0]]);
  assert.deepEqual(pickHeroPhotos([], [], () => 0), []);
});

test('Shared search links round-trip Cyrillic and special characters', () => {
  const state = { q: 'сыр & перец', country: 'Россия', type: 'Классика', flavor: 'Сыр', sort: 'country' };
  assert.deepEqual(readState('?' + stateParams(state, items[0].id)), state);
});

test('The catalogue defaults to newest and preserves explicit sort choices in links', () => {
  assert.deepEqual(readState(''), blank);
  assert.equal(readState('?sort=invalid').sort, 'newest');
  assert.equal(readState('?q=сыр').sort, 'newest');
  assert.equal(readState('?item=' + items[0].id).sort, 'newest');
  assert.equal(stateParams(blank), '');
  assert.equal(stateParams({ ...blank, sort: 'name' }), 'sort=name');
  assert.equal(selectItems(items, blank).length, items.length);
  for (const sort of ['name', 'country', 'number', 'newest', 'oldest']) {
    const state = { ...blank, sort, country: 'Китай' };
    assert.deepEqual(readState('?' + stateParams(state)), state);
  }
});

test('Russian counters use correct forms', () => {
  const forms = ['упаковка', 'упаковки', 'упаковок'];
  for (const [number, expected] of [[1, 'упаковка'], [2, 'упаковки'], [11, 'упаковок'], [21, 'упаковка'], [24, 'упаковки'], [360, 'упаковок']]) assert.equal(plural(number, forms), expected);
});

test('Country narrows types and flavors to the collection of that country', () => {
  const china = items.filter((item) => item.country === 'Китай');
  const facets = facetCounts(items, { ...blank, country: 'Китай' });
  for (const field of ['type', 'flavor']) {
    const expected = Object.fromEntries([...new Set(china.map((item) => item[field]))].map((value) => [value, china.filter((item) => item[field] === value).length]));
    assert.deepEqual({ ...facets[field] }, expected);
    assert.ok(Object.values(facets[field]).every((count) => count > 0));
  }
  assert.equal(facets.type.Kettle, undefined);
});

test('Type narrows countries and flavors in the reverse direction', () => {
  const ridged = items.filter((item) => item.type === 'Рифленые');
  const facets = facetCounts(items, { ...blank, type: 'Рифленые' });
  for (const field of ['country', 'flavor']) {
    const expected = Object.fromEntries([...new Set(ridged.map((item) => item[field]))].map((value) => [value, ridged.filter((item) => item[field] === value).length]));
    assert.deepEqual({ ...facets[field] }, expected);
  }
  assert.equal(facets.country.Мексика, undefined);
});

test('All filters update each other and a selected field still offers compatible alternatives', () => {
  const state = { ...blank, country: 'Китай', type: 'Рифленые', flavor: 'Кимчи' };
  const facets = facetCounts(items, state);
  for (const field of ['country', 'type', 'flavor']) {
    const others = ['country', 'type', 'flavor'].filter((key) => key !== field);
    const compatible = items.filter((item) => others.every((key) => item[key] === state[key]));
    const expected = Object.fromEntries([...new Set(compatible.map((item) => item[field]))].map((value) => [value, compatible.filter((item) => item[field] === value).length]));
    assert.deepEqual({ ...facets[field] }, expected);
  }
  assert.ok(Object.keys(facets.flavor).length > 1);
  assert.ok(facets.flavor['Острый хотпот'] > 0);
  const reset = facetCounts(items, blank);
  assert.deepEqual({ ...reset.country }, data.countries);
  assert.deepEqual({ ...reset.type }, data.types);
});

test('Search narrows dropdown choices and zero matches never turn into an unfiltered list', () => {
  const found = facetCounts(items, { ...blank, country: 'Китай', q: 'острый' });
  const expected = items.filter((item) => item.country === 'Китай' && normalize(`${item.flavor} ${item.type}`).includes('острый'));
  assert.deepEqual(Object.keys(found.flavor).sort(), [...new Set(expected.map((item) => item.flavor))].sort());
  const none = facetCounts(items, { ...blank, q: 'zxqv-неттакоговкуса' });
  for (const field of ['country', 'type', 'flavor']) assert.equal(Object.keys(none[field]).length, 0);
});

test('Addition date sorting uses timestamps rather than catalogue numbers or filenames', () => {
  const sample = [
    { ...items[0], id: 'middle', number: 99, addedAt: '2026-11-09T10:00:00Z' },
    { ...items[0], id: 'old', number: 100, addedAt: '2026-11-08T18:06:56Z' },
    { ...items[0], id: 'new', number: 1, addedAt: '2026-11-10T10:00:00Z' },
  ];
  assert.deepEqual(selectItems(sample, readState('')).map(i => i.id), ['new', 'middle', 'old']);
  assert.deepEqual(selectItems(sample, { ...blank, sort: 'oldest' }).map(i => i.id), ['old', 'middle', 'new']);
  assert.deepEqual(sample.map(i => i.id), ['middle', 'old', 'new']);
});

test('Variant thumbnails group only the same flavor, chip type and country', () => {
  const originalOrder = items.map(item => item.id);
  const index = indexVariants(items);
  const onionDesigns = items.filter(item => item.country === 'Россия' && item.type === 'Классика' && item.flavor === 'Зеленый лук');
  assert.ok(onionDesigns.length >= 4);
  onionDesigns.sort((a, b) => a.variant - b.variant || a.number - b.number);
  assert.deepEqual(index.get(onionDesigns[0].id), onionDesigns);
  for (const item of items) {
    const group = index.get(item.id);
    assert.ok(group.some(variant => variant.id === item.id));
    assert.ok(group.every(variant => variant.country === item.country && variant.type === item.type && variant.flavor === item.flavor));
    assert.deepEqual(group.map(variant => variant.variant), group.map(variant => variant.variant).sort((a, b) => a - b));
  }
  const singleton = items.find(item => item.flavor === 'Гуакамоле по-мексикански');
  assert.equal(index.get(singleton.id).length, 1);
  assert.deepEqual(items.map(item => item.id), originalOrder);
});
