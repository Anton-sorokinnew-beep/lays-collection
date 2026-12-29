import * as ort from './vendor/ort.wasm.min.mjs';

export const MODEL = 'dinov2-small-q8.onnx';
export const MODEL_HASH = '3afdc8bc63b50558d6e5770f5b799bb82455c2311183a2de43803f343a29d917';
export const WASM = 'ort-wasm-simd-threaded.wasm';
export const WASM_HASH = '71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4';
export const VERSION = 'dino-small-1';
const SIZE = 224;
const DIM = 384;
const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];

export async function createSession(model, wasm) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
  return ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
}

// Sample the entire front, including the flavor text near the edges of narrow tubes.
// Both the Python exporter and the browser pass decoded RGBA to this same routine.
function prepare({data, width, height}, rect, turns) {
  const [left, top, w, h] = rect;
  const pixels = SIZE * SIZE;
  const tensor = new Float32Array(pixels * 3);
  const colors = new Float32Array(4 * 4 * 3);
  const samples = Math.min(4, Math.max(1, Math.ceil(Math.max(w, h) / SIZE)));
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let red = 0, green = 0, blue = 0;
      for (let dy = 0; dy < samples; dy++) {
        for (let dx = 0; dx < samples; dx++) {
          const u = (x + (dx + 0.5) / samples) / SIZE;
          const v = (y + (dy + 0.5) / samples) / SIZE;
          let sx = u, sy = v;
          if (turns === 1) { sx = v; sy = 1 - u; }
          if (turns === 2) { sx = 1 - u; sy = 1 - v; }
          if (turns === 3) { sx = 1 - v; sy = u; }
          const ix = Math.min(width - 1, Math.floor(left + sx * w));
          const iy = Math.min(height - 1, Math.floor(top + sy * h));
          const offset = (iy * width + ix) * 4;
          red += data[offset];
          green += data[offset + 1];
          blue += data[offset + 2];
        }
      }
      const rgb = [red, green, blue];
      const tile = (Math.floor(y / 56) * 4 + Math.floor(x / 56)) * 3;
      for (let c = 0; c < 3; c++) {
        const value = rgb[c] / (255 * samples * samples);
        tensor[c * pixels + y * SIZE + x] = (value - mean[c]) / deviation[c];
        colors[tile + c] += value / (56 * 56);
      }
    }
  }
  return {tensor, colors};
}

function normalize(vector) {
  let total = 0;
  for (const value of vector) total += value * value;
  const length = Math.sqrt(total);
  if (!Number.isFinite(length) || !length) throw new Error('Empty image vector');
  for (let i = 0; i < vector.length; i++) vector[i] /= length;
}

export async function describe(session, image, rect, turns = 0) {
  const {tensor, colors} = prepare(image, rect, turns);
  const input = new ort.Tensor('float32', tensor, [1, 3, SIZE, SIZE]);
  let result;
  try {
    result = await session.run({pixel_values: input});
    const output = result.last_hidden_state;
    const cls = output.data.slice(0, DIM);
    const patches = new Float32Array(DIM);
    for (let i = DIM; i < output.data.length; i++) patches[i % DIM] += output.data[i];
    normalize(cls);
    normalize(patches);
    return {cls, patches, colors};
  } finally {
    if (result) for (const tensor of Object.values(result)) tensor.dispose();
    input.dispose();
  }
}
