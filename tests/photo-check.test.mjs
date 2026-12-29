import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import crops from '../public/photo-crops.mjs';
import { createSession, describe, MODEL, MODEL_HASH, VERSION, WASM, WASM_HASH } from '../public/check/features.mjs';
import { decodeVector, rank, decide, foreground, printAgreement } from '../public/check/match.mjs';
import { validate } from '../public/check/files.mjs';

const read = path => readFileSync(new URL('../public/' + path, import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const index = JSON.parse(read('check/index.json'));

test('Photo index covers exactly the current snapshots, crops and statuses', async () => {
  assert.equal(index.version, VERSION);
  const rows = new Map(index.items.map(row => [row.status + '/' + row.id, row]));
  assert.equal(rows.size, index.items.length);
  for (const status of ['catalog', 'spoilers', 'wishes']) {
    const { items } = JSON.parse(read(status + '.json'));
    for (const item of items) {
      const key = status + '/' + item.id;
      const row = rows.get(key);
      assert.ok(row, 'Missing ' + key);
      rows.delete(key);
      assert.match(item.image, /^images\/[\w./-]+\.(?:webp|jpe?g|png)(?:\?v=[a-f0-9]+)?$/i);
      assert.equal(row.hash, sha256(read(item.image.split('?')[0])).slice(0, 12), key);
      const full = [0, 0, 1, 1];
      const rect = status === 'catalog' ? crops[item.id] : item.crop;
      assert.deepEqual(row.crop, (rect || full).slice(0, 4), key);
      assert.equal(row.vectors.length, row.crop.some((v, i) => v !== full[i]) ? 2 : 1);
      for (const vector of row.vectors) {
        const { cls, patches } = decodeVector(vector);
        for (const values of [cls, patches]) assert.ok(Math.abs(Math.hypot(...values) - 1) < 1e-5);
      }
      const preview = Buffer.from(row.preview, 'base64');
      assert.equal(preview.toString('ascii', 8, 12), 'WEBP');
      assert.ok(!preview.includes('EXIF'));
      if (status !== 'catalog') {
        for (const field of ['country', 'type', 'flavor']) assert.equal(row[field], item[field]);
      }
    }
  }
  assert.equal(rows.size, 0, 'Stale entries in photo index');
});

test('Local ONNX assets match pinned hashes and produce usable descriptors', async () => {
  const model = read('check/vendor/' + MODEL);
  const wasm = read('check/vendor/' + WASM);
  assert.equal(sha256(model), MODEL_HASH);
  assert.equal(sha256(wasm), WASM_HASH);
  const session = await createSession(model, wasm);
  try {
    const data = Uint8ClampedArray.from({length: 96 * 96 * 4}, (_, i) => (i * 13 + Math.floor(i / 384)) % 256);
    const image = { data, width: 96, height: 96 };
    const rect = [0, 0, 96, 96];
    const query = await describe(session, image, rect);
    assert.equal(query.cls.length, 384);
    assert.equal(query.colors.length, 48);
    assert.ok(printAgreement(image, rect, image) > 0.99);
    const vector = decodeVector(index.items[0].vectors[0]);
    const rows = ['wishes', 'spoilers', 'catalog'].map(status => ({status, id: 'one', vectors: [vector]}));
    for (const status of ['wishes', 'spoilers', 'catalog']) {
      const matches = rank(rows.slice(0, rows.findIndex(row => row.status === status) + 1), [query]);
      assert.equal(matches.length, 1);
      assert.ok(Number.isFinite(matches[0].score));
      assert.equal(matches[0].status, status);
    }
  } finally {
    await session.release();
  }
});

test('Results require a clear lead and ambiguous designs stay available for comparison', () => {
  const pair = (first, second) => [first, second].map(score => ({score, visual: 0.8, status: 'catalog'}));
  for (const status of ['catalog', 'spoilers', 'wishes']) {
    assert.equal(decide([{score: 0.98, visual: 0.98, status}]), status);
  }
  assert.equal(decide(pair(0.98, 0.97)), 'similar');
  assert.equal(decide(pair(0.82, 0.72)), 'similar');
  assert.equal(decide(pair(0.82, 0.72), [0.8, 0.78]), 'similar');
  assert.equal(decide(pair(0.82, 0.72), [0.8, 0.52]), 'catalog');
  assert.equal(decide(pair(0.55, 0.41)), 'absent');
  assert.equal(decide([{score: 0.6, visual: 0.25}]), 'unrecognized');
  assert.equal(decide([]), 'unrecognized');
  assert.equal(foreground({data: new Uint8Array(128 * 128 * 4), width: 128, height: 128}), null);
  assert.throws(() => decodeVector('AQID'));
});

test('Image validation checks contents and rejects invalid dimensions before decoding', async () => {
  const file = bytes => new Blob([bytes], {type: 'image/jpeg'});
  await validate(file(read(JSON.parse(read('catalog.json')).items[0].image.split('?')[0])));
  await assert.rejects(validate(file('<svg/>')), /JPEG/);
  await assert.rejects(validate({size: 15 * 1024 * 1024 + 1}), /15 МБ/);
  const header = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000400080200000000000000', 'hex');
  await validate(file(header));
  header.writeUInt32BE(0, 16);
  await assert.rejects(validate(file(header)), /маленькое/);
  header.writeUInt32BE(8000, 16);
  header.writeUInt32BE(8000, 20);
  await assert.rejects(validate(file(header)), /32 мегапикселей/);
  await assert.rejects(validate(file(Buffer.alloc(100))), /JPEG/);
});
