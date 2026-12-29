import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import crops from '../public/photo-crops.mjs';
import { createSession, describe, MODEL, MODEL_HASH, VERSION, WASM, WASM_HASH } from '../public/check/features.mjs';

const readAsset = name => readFileSync(new URL('../public/check/vendor/' + name, import.meta.url));
function verifiedAsset(name, hash) {
  const bytes = readAsset(name);
  if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('Checksum mismatch: ' + name);
  return bytes;
}
console.log(JSON.stringify({version: VERSION, crops}));

function encode({cls, patches, colors}) {
  const values = [...cls, ...patches].map(v => Math.max(-127, Math.min(127, Math.round(v * 400))));
  return Buffer.from([...values, ...colors.map(v => Math.round(v * 255))]).toString('base64');
}

let session;
for await (const line of createInterface({input: process.stdin})) {
  session ??= await createSession(verifiedAsset(MODEL, MODEL_HASH), verifiedAsset(WASM, WASM_HASH));
  const image = JSON.parse(line);
  image.data = Buffer.from(image.data, 'base64');
  const full = [0, 0, image.width, image.height];
  const vectors = [encode(await describe(session, image, image.rect))];
  if (image.rect.some((value, i) => value !== full[i])) {
    vectors.push(encode(await describe(session, image, full)));
  }
  console.log(JSON.stringify(vectors));
}
if (session) await session.release();
