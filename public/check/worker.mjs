import { createSession, describe, MODEL, MODEL_HASH, VERSION, WASM, WASM_HASH } from './features.mjs';
import { decide, decodeVector, foreground, isStudioShot, printAgreement, rank } from './match.mjs';

let session;
let index;
let loaded = 0;
let percent = 0;

async function asset(name, hash) {
  const url = new URL('./vendor/' + name + '?v=' + hash.slice(0, 12), import.meta.url);
  // Cache only immutable public assets. Private browsing may disable Cache Storage.
  let cache, cached;
  try {
    cache = await caches.open('lays-photo-assets-v1');
    cached = await cache.match(url);
  } catch {}
  const response = cached || await fetch(url);
  if (!response.ok) throw new Error('Asset unavailable');
  const chunks = [];
  const reader = response.body.getReader();
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    const current = Math.min(99, Math.floor(loaded * 100 / 35662197));
    if (current !== percent) {
      percent = current;
      postMessage({type: 'progress', percent});
    }
  }
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== hash) {
    if (cached) await cache.delete(url);
    throw new Error('Invalid asset');
  }
  if (cache && !cached) {
    try { await cache.put(url, new Response(bytes)); } catch {}
  }
  return bytes;
}

async function start(catalog) {
  const [model, wasm, response] = await Promise.all([
    asset(MODEL, MODEL_HASH), asset(WASM, WASM_HASH),
    fetch(new URL('./index.json', import.meta.url), {cache: 'no-cache'})
  ]);
  if (!response.ok) throw new Error('Missing index');
  const data = await response.json();
  const expected = new Map(catalog);
  if (data.version !== VERSION) throw new Error('Stale version');
  index = data.items.map(row => {
    if (row.status === 'catalog') {
      if (expected.get(row.id) !== row.hash) throw new Error('Stale photo');
      expected.delete(row.id);
    }
    return {...row, vectors: row.vectors.map(decodeVector)};
  });
  if (expected.size) throw new Error('Incomplete index');
  session = await createSession(model, wasm);
  postMessage({type: 'ready'});
}

function cardFor(match) {
  return index.find(row => row.id === match.id && row.status === match.status);
}

async function verifyPrint(image, rect, match) {
  const bytes = Uint8Array.from(atob(cardFor(match).preview), c => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/webp'}));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    return printAgreement(image, rect, context.getImageData(0, 0, bitmap.width, bitmap.height));
  } finally {
    bitmap.close();
  }
}

async function check(image) {
  const rect = foreground(image);
  if (!rect) return {state: 'unrecognized', matches: []};
  const full = [0, 0, image.width, image.height];
  const probes = [await describe(session, image, full)];
  const cropped = rect.some((v, i) => v !== full[i]);
  if (cropped) probes.push(await describe(session, image, rect));
  let matches = rank(index, probes);
  if (matches[0]?.score < 0.9) {
    const landscape = rect[2] > rect[3] * 1.1;
    const rotated = [];
    for (const turns of landscape ? [1, 3] : [2]) {
      rotated.push(await describe(session, image, rect, turns));
    }
    // Keep an upright screenshot unless the rotation provides strong evidence.
    const alternative = rank(index, rotated);
    if (alternative[0].score >= 0.8 || (landscape && alternative[0].score > matches[0].score + 0.1)) {
      matches = rank(index, [...probes, ...rotated]);
    }
  }
  const agreement = [];
  if (cropped && decide(matches) === 'similar' && isStudioShot(image, rect) &&
      self.OffscreenCanvas && self.createImageBitmap) {
    for (const match of matches) agreement.push(await verifyPrint(image, rect, match));
  }
  const state = decide(matches, agreement);
  const count = state === 'similar' ? 3 : ['absent', 'unrecognized'].includes(state) ? 0 : 1;
  return {state, matches: matches.slice(0, count).map(match => {
    const {vectors, ...card} = cardFor(match);
    return card;
  })};
}

self.onmessage = async ({data}) => {
  try {
    if (data.type === 'init') await start(data.catalog);
    if (data.type === 'check') postMessage({type: 'result', ...await check(data.image)});
  } catch (error) {
    const memory = error instanceof RangeError || /memory|allocation/i.test(error.message);
    postMessage({type: 'error', reason: memory ? 'memory' : data.type});
  }
};
