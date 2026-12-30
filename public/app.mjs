import { FLAGS, countryLabel, compare, plural, searchText, selectItems, facetCounts, indexVariants, pickHeroPhotos, readState, stateParams } from './core.mjs?v=12';
import photoCrops from './photo-crops.mjs?v=11';
import { setupCheck } from './check/check.mjs?v=3';

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 24;
let data;
let items = [];
let variantIndex = new Map();
let results = [];
let visibleCount = PAGE_SIZE;
let state = readState(location.search);
let currentItem = null;
let opener = null;
let searchTimer;
let lastRandomId = null;
let randomTrail = null;
const dialog = $('pack-dialog');
const previousPack = $('previous-pack');
const nextPack = $('next-pack');
const controls = { q: $('search'), country: $('country'), type: $('type'), flavor: $('flavor'), sort: $('sort') };

const spoilers = $('spoilers');
const spoilerWarning = $('spoiler-warning');

function warnAboutSpoilers() {
  spoilers.inert = true;
  spoilerWarning.showModal();
}

$('show-spoilers').addEventListener('click', () => {
  spoilerWarning.close();
  spoilers.inert = false;
  $('spoilers-title').focus({ preventScroll: true });
});

function leaveSpoilers(event) {
  event.preventDefault();
  location.replace('#catalog');
}

$('leave-spoilers').addEventListener('click', leaveSpoilers);
spoilerWarning.addEventListener('cancel', leaveSpoilers);
// A direct fragment jump can move focus out of the dialog during page load.
window.addEventListener('load', () => {
  if (spoilerWarning.open && document.activeElement === document.body) $('show-spoilers').focus();
});

// Clicking the active tab again doesn't fire hashchange.
document.querySelector('.nav-link[href="#spoilers"]').addEventListener('click', (event) => {
  if (location.hash !== '#spoilers' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  warnAboutSpoilers();
});

function updateNavigation() {
  const section = location.hash || '#catalog';
  if (section === '#spoilers') {
    warnAboutSpoilers();
  } else {
    spoilers.inert = true;
    spoilerWarning.close();
  }
  const activeList = $(section.slice(1))?.classList.contains('collection-list');
  if (activeList) loadList(section.slice(1));
  $('back-to-top').setAttribute('href', activeList ? section : '#');
  for (const link of document.querySelectorAll('.nav-link')) {
    const active = link.hash === section;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}

async function loadList(status) {
  const section = $(status);
  if (section.dataset.loaded) return;
  section.dataset.loaded = 'true';
  const description = section.querySelector('.hero-description');
  try {
    const response = await fetch('./' + status + '.json', {cache: 'no-cache'});
    if (!response.ok) throw new Error('List unavailable');
    const list = await response.json();
    if (!list.items.length) return;
    const grid = document.createElement('div');
    grid.className = 'grid';
    if (status === 'wishes') setupWishes(list.items, grid);
    else grid.replaceChildren(...list.items.map(item => card(item, true)));
    description.replaceWith(grid);
  } catch {
    delete section.dataset.loaded;
    description.textContent = 'Не удалось загрузить список. Обнови страницу.';
  }
}

function setupWishes(wishes, grid) {
  const filters = { country: '', type: '', flavor: '' };
  const reset = $('wish-reset');
  const cards = wishes.map(item => card(item, true));
  grid.append(...cards);
  function update() {
    updateFilterOptions(wishes, filters, 'wish-');
    let count = 0;
    wishes.forEach((item, index) => {
      cards[index].hidden = Object.entries(filters).some(([key, value]) => value && item[key] !== value);
      if (!cards[index].hidden) count++;
    });
    reset.disabled = !Object.values(filters).some(Boolean);
    $('wish-count').textContent = reset.disabled
      ? `${count} ${plural(count, ['упаковка', 'упаковки', 'упаковок'])}`
      : `Показано ${count} из ${wishes.length}`;
  }
  for (const key of Object.keys(filters)) {
    const select = $('wish-' + key);
    select.addEventListener('change', () => {
      filters[key] = select.value;
      update();
    });
  }
  reset.addEventListener('click', () => {
    for (const key of Object.keys(filters)) filters[key] = '';
    update();
    $('wish-country').focus({ preventScroll: true });
  });
  update();
  $('wish-tools').hidden = false;
}

window.addEventListener('hashchange', updateNavigation);
updateNavigation();

function syncUrl(item = currentItem?.id || '') {
  const query = stateParams(state, item);
  history.replaceState(null, '', `${location.pathname}${query ? '?' + query : ''}${location.hash}`);
}

function fillSelect(select, selected, values, allLabel, label = (value) => value) {
  select.replaceChildren(new Option(allLabel, ''));
  const sortLabel = select.id.endsWith('country') ? countryLabel : (value) => value;
  for (const [value, count] of Object.entries(values).sort(([a], [b]) => compare(sortLabel(a), sortLabel(b)))) {
    select.add(new Option(`${label(value)} (${count})`, value));
  }
  // Keep an unavailable selection explicit for stale links or a search with no matches.
  if (selected && !Object.hasOwn(values, selected)) select.add(new Option(`${label(selected)} (0)`, selected));
  select.value = selected;
}

function restoreControls() {
  for (const [key, element] of Object.entries(controls)) element.value = state[key];
}

function updateFilterOptions(source = items, filters = state, prefix = '') {
  const counts = facetCounts(source, filters);
  fillSelect($(prefix + 'country'), filters.country, counts.country, 'Все страны', (country) => `${FLAGS[country] || ''} ${countryLabel(country)}`);
  fillSelect($(prefix + 'type'), filters.type, counts.type, 'Все виды');
  fillSelect($(prefix + 'flavor'), filters.flavor, counts.flavor, 'Все вкусы');
}

function packPhoto(item, { full = false, alt = '', lazy = false } = {}) {
  const viewport = document.createElement('span');
  viewport.className = 'pack-photo';
  const image = new Image();
  image.alt = alt;
  image.decoding = 'async';
  if (lazy) image.loading = 'lazy';
  image.src = full ? item.image : item.thumbnail;

  const crop = photoCrops[item.id];
  if (!crop) {
    viewport.append(image);
    return viewport;
  }

  const [left, top, width, height, ratio] = crop;
  const frame = document.createElement('span');
  frame.className = 'pack-photo-crop';
  frame.style.setProperty('--crop-ratio', ratio);
  image.style.width = `${100 / width}%`;
  image.style.height = `${100 / height}%`;
  image.style.left = `${-100 * left / width}%`;
  image.style.top = `${-100 * top / height}%`;
  frame.append(image);
  viewport.append(frame);
  return viewport;
}

function renderHero() {
  const storageKey = 'lays-collection.hero-flavors';
  let previous = [];
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved)) previous = saved.filter((flavor) => typeof flavor === 'string');
  } catch {
    // The collage still works if browser storage is unavailable.
  }
  const photos = pickHeroPhotos(items, previous);
  ['hero-left', 'hero-right', 'hero-center'].forEach((id, index) => {
    const photo = photos[index];
    const button = $(id);
    button.hidden = !photo;
    if (!photo) return;
    button.replaceChildren(packPhoto(photo));
    button.setAttribute('aria-label', `Открыть карточку «${photo.flavor}», ${countryLabel(photo.country)}, ${photo.type}, вариант ${photo.variant}`);
    button.onclick = () => openRandomPack(photo, button);
  });
  try {
    localStorage.setItem(storageKey, JSON.stringify(photos.map((item) => item.flavor)));
  } catch {
    // Remembering the previous selection is optional.
  }
}

function variantPicker(item, context) {
  const variants = variantIndex.get(item.id) || [];
  if (variants.length < 2) return null;
  const picker = document.createElement('div');
  picker.className = `variant-picker variant-picker--${context}`;
  picker.setAttribute('role', 'group');
  picker.setAttribute('aria-label', `Варианты упаковки: ${item.flavor}, ${countryLabel(item.country)}, ${item.type}`);
  const label = document.createElement('p');
  label.className = 'variant-picker-label';
  label.textContent = `Варианты упаковки (${variants.length})`;
  const row = document.createElement('div');
  row.className = 'variant-thumbs';
  for (const variant of variants) {
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'variant-thumb';
    thumb.dataset.variantId = variant.id;
    const active = variant.id === item.id;
    thumb.classList.toggle('is-active', active);
    thumb.setAttribute('aria-pressed', String(active));
    thumb.setAttribute('aria-label', `Вариант ${variant.variant}, ${variant.flavor}, ${countryLabel(variant.country)}, ${variant.type}`);
    thumb.title = `Вариант ${variant.variant}`;
    const number = document.createElement('span');
    number.className = 'variant-number';
    number.textContent = variant.variant;
    number.setAttribute('aria-hidden', 'true');
    thumb.append(packPhoto(variant, { lazy: true }), number);
    thumb.addEventListener('click', () => {
      const inDialog = context === 'dialog';
      if (inDialog && currentItem?.id === variant.id) return;
      const scrollLeft = row.scrollLeft;
      openPack(variant, inDialog ? null : thumb);
      if (inDialog) {
        const nextRow = $('dialog-variants').querySelector('.variant-thumbs');
        nextRow.scrollLeft = scrollLeft;
        nextRow.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
      }
    });
    row.append(thumb);
  }
  picker.append(label, row);
  return picker;
}

function renderDialogVariants(item) {
  const host = $('dialog-variants');
  const picker = variantPicker(item, 'dialog');
  host.replaceChildren();
  host.hidden = !picker;
  if (picker) host.append(picker);
}

function card(item, pending = false) {
  const article = document.createElement('article');
  article.className = 'card';
  article.dataset.itemId = item.id;
  const button = document.createElement(pending ? 'a' : 'button');
  button.className = 'card-button';
  const variantLabel = pending ? '' : ', вариант ' + item.variant;
  button.setAttribute('aria-label', `${item.flavor}, ${countryLabel(item.country)}, ${item.type}${variantLabel}. Открыть фото`);
  const photo = document.createElement('div');
  photo.className = 'card-image';
  if (pending) {
    if (!/^images\/[\w./-]+\.(?:webp|jpe?g|png)(?:\?v=[a-f0-9]+)?$/i.test(item.image)) throw new Error('Invalid image');
    button.href = item.image;
    const image = new Image();
    image.alt = item.flavor;
    image.loading = 'lazy';
    image.src = item.image;
    photo.append(image);
  } else {
    button.type = 'button';
    button.addEventListener('click', () => openPack(item, button));
    photo.append(packPhoto(item, { alt: `Lay’s — ${item.flavor}, ${countryLabel(item.country)}`, lazy: true }));
  }
  if (item.variant > 1) {
    const variant = document.createElement('span');
    variant.className = 'card-variant';
    variant.textContent = `Вариант ${item.variant}`;
    photo.append(variant);
  }
  const zoom = document.createElement('span');
  zoom.className = 'card-zoom';
  zoom.setAttribute('aria-hidden', 'true');
  zoom.innerHTML = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><path d="m12 12 5 5M5.5 8h5M8 5.5v5"/></svg>';
  photo.append(zoom);
  const body = document.createElement('div');
  body.className = 'card-body';
  const title = document.createElement('h3');
  title.textContent = item.flavor;
  const meta = document.createElement('div');
  meta.className = 'card-meta';
  const country = document.createElement('span');
  country.className = 'card-country';
  const flag = document.createElement('span');
  flag.setAttribute('aria-hidden', 'true');
  flag.textContent = FLAGS[item.country] || '🌍';
  country.append(flag, document.createTextNode(countryLabel(item.country)));
  const dot = document.createElement('span');
  dot.className = 'meta-dot';
  dot.textContent = '·';
  const type = document.createElement('span');
  type.textContent = item.type;
  meta.append(country, dot, type);
  if (pending && item.ozonUrl && item.weightGrams) {
    const weight = item.weightGrams.toLocaleString('ru-RU') + ' г';
    const size = item.packCount > 1 ? `${item.packCount} × ${weight}` : weight;
    type.textContent += ' · ' + size;
  }
  body.append(title, meta);
  button.append(photo, body);
  article.append(button);
  if (pending) {
    if (/^https:\/\/ozon\.ru\/t\/[A-Za-z0-9]+$/.test(item.ozonUrl)) {
      const link = document.createElement('a');
      link.className = 'wish-link';
      link.href = item.ozonUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `На Ozon — ${item.flavor}, ${countryLabel(item.country)}, ${item.type}`);
      link.textContent = 'На Ozon ↗';
      article.append(link);
    }
    return article;
  }
  const picker = variantPicker(item, 'card');
  if (picker) article.append(picker);
  return article;
}

function renderGrid(append = false) {
  const grid = $('grid');
  const start = append ? grid.childElementCount : 0;
  if (!append) grid.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const item of results.slice(start, visibleCount)) fragment.append(card(item));
  grid.append(fragment);
  grid.setAttribute('aria-busy', 'false');
  $('empty-state').hidden = results.length > 0;
  $('load-more').hidden = visibleCount >= results.length;
  $('shown-count').textContent = results.length ? `Показано ${Math.min(visibleCount, results.length)} из ${results.length}` : '';
  if (append) grid.children[start]?.querySelector('button')?.focus({ preventScroll: true });
}

function renderChips() {
  const container = $('active-filters');
  container.replaceChildren();
  for (const key of ['q', 'country', 'type', 'flavor']) {
    if (!state[key]) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'filter-chip';
    const value = key === 'country' ? countryLabel(state[key]) : state[key];
    button.append(document.createTextNode(key === 'q' ? `Поиск: ${value}` : value));
    const cross = document.createElement('span');
    cross.textContent = '×';
    cross.setAttribute('aria-hidden', 'true');
    button.append(cross);
    button.setAttribute('aria-label', `Убрать фильтр: ${value}`);
    button.addEventListener('click', () => {
      state[key] = '';
      controls[key].value = '';
      clearTimeout(searchTimer);
      applyFilters();
      controls[key].focus({ preventScroll: true });
    });
    container.append(button);
  }
}

function applyFilters() {
  results = selectItems(items, state);
  updateFilterOptions();
  visibleCount = PAGE_SIZE;
  const filtering = Boolean(state.q || state.country || state.type || state.flavor);
  $('catalog-title').textContent = filtering ? 'Результаты поиска' : 'Все упаковки';
  $('result-count').textContent = filtering ? `${results.length} из ${data.total}` : `${data.total} ${plural(data.total, ['упаковка', 'упаковки', 'упаковок'])}`;
  $('reset').disabled = !filtering;
  const count = ['country', 'type', 'flavor'].filter((key) => state[key]).length;
  $('filter-count').textContent = count ? String(count) : '';
  renderChips();
  renderGrid();
  if (dialog.open) updatePackArrows();
  syncUrl();
}

function reset() {
  clearTimeout(searchTimer);
  state = readState('');
  restoreControls();
  applyFilters();
}

function packNeighbors() {
  let index = results.findIndex((item) => item.id === currentItem.id);
  if (index < 0) {
    // A variant opened from a thumbnail can sit outside the current search.
    const variants = variantIndex.get(currentItem.id);
    index = results.findIndex((item) => variants?.includes(item));
  }
  return [results[index - 1], results[index + 1]];
}

function updatePackArrows() {
  const [previous, next] = packNeighbors();
  previousPack.setAttribute('aria-disabled', String(randomTrail ? !randomTrail.length : !previous));
  nextPack.setAttribute('aria-disabled', String(randomTrail ? items.length < 2 : !next));
  const nextLabel = randomTrail ? 'Следующая случайная упаковка' : 'Следующая упаковка';
  nextPack.setAttribute('aria-label', nextLabel);
  nextPack.title = nextLabel;
}

function pickRandomPack(excludeId) {
  const candidates = items.length > 1 ? items.filter((item) => item.id !== excludeId) : items;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function openRandomPack(item, source) {
  lastRandomId = item.id;
  randomTrail = [];
  openPack(item, source);
}

function stepPack(direction) {
  const button = direction < 0 ? previousPack : nextPack;
  if (button.getAttribute('aria-disabled') === 'true') return;

  let item;
  if (!randomTrail) {
    item = packNeighbors()[direction < 0 ? 0 : 1];
  } else if (direction < 0) {
    item = randomTrail.pop();
  } else {
    item = pickRandomPack(currentItem.id);
    randomTrail.push(currentItem);
  }
  if (randomTrail) lastRandomId = item.id;
  openPack(item);
  $('dialog-content').scrollTop = 0;
}

function openPack(item, source = null) {
  currentItem = item;
  if (!dialog.open) {
    opener = source;
    $('dialog-content').scrollTop = 0;
  }
  $('dialog-title').textContent = item.flavor;
  $('dialog-country').textContent = `${FLAGS[item.country] || ''} ${countryLabel(item.country)}`;
  $('dialog-type').textContent = item.type;
  $('dialog-variant').textContent = item.variant;
  $('dialog-number').textContent = `№ ${item.number}`;
  $('dialog-added').textContent = item.addedAt ? new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' }).format(new Date(item.addedAt)) : '—';
  $('dialog-image').replaceChildren(packPhoto(item, {
    full: true,
    alt: `Упаковка Lay’s ${item.flavor}, ${countryLabel(item.country)}, ${item.type}, вариант ${item.variant}`,
  }));
  $('open-photo').href = item.image;
  renderDialogVariants(item);
  updatePackArrows();
  $('share-status').textContent = '';
  $('share').textContent = 'Скопировать ссылку';
  document.body.style.overflow = 'hidden';
  if (!dialog.open) dialog.showModal();
  const variantRow = $('dialog-variants').querySelector('.variant-thumbs');
  const activeThumb = variantRow?.querySelector('[aria-pressed="true"]');
  if (activeThumb) variantRow.scrollLeft = Math.max(0, activeThumb.offsetLeft + activeThumb.offsetWidth - variantRow.clientWidth + 3);
  syncUrl(item.id);
}

dialog.addEventListener('close', () => {
  currentItem = null;
  randomTrail = null;
  document.body.style.overflow = '';
  $('dialog-image').replaceChildren();
  syncUrl('');
  if (opener?.isConnected) opener.focus({ preventScroll: true });
});
$('close-dialog').addEventListener('click', () => dialog.close());
previousPack.addEventListener('click', () => stepPack(-1));
nextPack.addEventListener('click', () => stepPack(1));
dialog.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  stepPack(event.key === 'ArrowLeft' ? -1 : 1);
});
dialog.addEventListener('click', (event) => {
  if (event.target !== dialog) return;
  const box = dialog.getBoundingClientRect();
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
});
$('share').addEventListener('click', async () => {
  const itemId = currentItem?.id;
  try {
    await navigator.clipboard.writeText(location.href);
    if (currentItem?.id === itemId) $('share-status').textContent = 'Ссылка скопирована';
  } catch {
    $('share-status').textContent = 'Скопируй ссылку из адресной строки браузера.';
  }
});

controls.q.addEventListener('input', () => {
  clearTimeout(searchTimer);
  state.q = controls.q.value;
  searchTimer = setTimeout(() => { if (data) applyFilters(); }, 150);
});
for (const key of ['country', 'type', 'flavor', 'sort']) {
  controls[key].addEventListener('change', () => {
    clearTimeout(searchTimer);
    state.q = controls.q.value;
    state[key] = controls[key].value;
    applyFilters();
  });
}
$('reset').addEventListener('click', reset);
$('empty-reset').addEventListener('click', reset);
$('random-flavor').addEventListener('click', () => {
  const item = pickRandomPack(lastRandomId);
  if (item) openRandomPack(item, $('random-flavor'));
});
$('mobile-filters').addEventListener('click', () => {
  const open = $('filter-panel').classList.toggle('is-open');
  $('mobile-filters').setAttribute('aria-expanded', String(open));
});
$('load-more').addEventListener('click', () => { visibleCount += PAGE_SIZE; renderGrid(true); });
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || document.querySelector('dialog[open], .collection-list:target')) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
  event.preventDefault();
  controls.q.focus();
});
window.addEventListener('popstate', () => {
  if (!data) return;
  const params = new URLSearchParams(location.search);
  // Navigating between sections should preserve the loaded cards and filters.
  if (params.toString() === stateParams(state, currentItem?.id)) return;
  const itemId = params.get('item');
  state = readState(location.search);
  randomTrail = null;
  restoreControls();
  applyFilters();
  const item = items.find((item) => item.id === itemId);
  if (item) openPack(item);
  else if (dialog.open) dialog.close();
});

async function load() {
  $('error-state').hidden = true;
  $('grid').setAttribute('aria-busy', 'true');
  $('result-count').textContent = 'Загрузка…';
  try {
    const response = await fetch(new URL('./catalog.json?v=16', import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const loaded = await response.json();
    if (!Array.isArray(loaded.items) || loaded.total !== loaded.items.length) throw new Error('Invalid catalogue');
    data = loaded;
    items = data.items.map((item) => ({ ...item, search: searchText(item) }));
    variantIndex = indexVariants(items);
    $('total-stat').textContent = data.total;
    $('total-label').textContent = `${plural(data.total, ['упаковка', 'упаковки', 'упаковок'])} в коллекции`;
    const countries = Object.keys(data.countries).length;
    const types = Object.keys(data.types).length;
    $('countries-stat').textContent = countries;
    $('types-stat').textContent = types;
    $('types-label').textContent = plural(types, ['вид продукта', 'вида продуктов', 'видов продуктов']);
    renderHero();
    const date = new Date(data.updatedAt);
    $('updated').textContent = `Каталог обновлён ${new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' }).format(date)}`;
    const itemId = new URLSearchParams(location.search).get('item');
    restoreControls();
    applyFilters();
    const sharedItem = items.find((item) => item.id === itemId);
    if (sharedItem) openPack(sharedItem);
    $('random-flavor').disabled = items.length === 0;
    setupCheck(items, openPack);
  } catch (error) {
    $('grid').setAttribute('aria-busy', 'false');
    $('error-state').hidden = false;
    $('result-count').textContent = 'Каталог недоступен';
    console.error('Catalogue loading failed:', error);
  }
}
$('retry').addEventListener('click', load);
load();
