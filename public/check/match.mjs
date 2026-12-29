const priority = ['catalog', 'spoilers', 'wishes'];

export function decodeVector(encoded) {
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  if (bytes.length !== 816) throw new Error('Bad descriptor size');
  function unpack(start) {
    const values = new Int8Array(bytes.buffer, start, 384);
    const length = Math.hypot(...values);
    if (!length) throw new Error('Empty descriptor');
    return Float32Array.from(values, v => v / length);
  }
  return withLayout({cls: unpack(0), patches: unpack(384), colors: Float32Array.from(bytes.subarray(768), v => v / 255)});
}

function dot(a, b) {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += a[i] * b[i];
  return total;
}

// Separate ink colors from lighting, so a warm room and a bright product shot
// can still agree on the position of the logo, label and flavor illustration.
function withLayout({cls, patches, colors}) {
  const chroma = [], light = [];
  for (let i = 0; i < colors.length; i += 3) {
    const level = (colors[i] + colors[i + 1] + colors[i + 2]) / 3;
    light.push(level);
    for (let j = 0; j < 3; j++) chroma.push((colors[i + j] - level) / (level + 0.25));
  }
  const avg = light.reduce((sum, v) => sum + v, 0) / light.length;
  const unit = values => {
    const length = Math.hypot(...values) || 1;
    return values.map(v => v / length);
  };
  return {cls, patches, chroma: unit(chroma), light: unit(light.map(v => v - avg))};
}

export function rank(index, probes) {
  const best = new Map();
  const queries = probes.map(withLayout);
  for (const row of index) {
    let score = -Infinity, visual = -Infinity;
    for (const probe of queries) {
      for (const vector of row.vectors) {
        const features = 0.62 * dot(probe.cls, vector.cls) + 0.38 * dot(probe.patches, vector.patches);
        visual = Math.max(visual, features);
        score = Math.max(score, 0.64 * features + 0.24 * dot(probe.chroma, vector.chroma) +
          0.12 * dot(probe.light, vector.light));
      }
    }
    const match = best.get(row.id);
    if (!match) best.set(row.id, {id: row.id, status: row.status, score, visual});
    else {
      match.score = Math.max(match.score, score);
      match.visual = Math.max(match.visual, visual);
      if (priority.indexOf(row.status) < priority.indexOf(match.status)) match.status = row.status;
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score ||
    priority.indexOf(a.status) - priority.indexOf(b.status)).slice(0, 3);
}

export function decide(matches, agreement = []) {
  if (!matches.length || matches.every(match => match.visual < 0.5)) return 'unrecognized';
  const score = matches[0].score;
  const margin = score - (matches[1]?.score ?? 0);
  if (score >= 0.94 && margin >= 0.03) return matches[0].status;
  // Studio shots look different from the reference photos. Require independent
  // confirmation from the printed details before lowering the similarity threshold.
  const distinct = (score >= 0.75 && margin >= 0.04) || (score >= 0.64 && margin >= 0.10);
  if (distinct && agreement[0] >= 0.64 && agreement[0] - Math.max(0, ...agreement.slice(1)) >= 0.07) {
    return matches[0].status;
  }
  if (score >= 0.64) return 'similar';
  return score >= 0.32 ? 'absent' : 'unrecognized';
}

// Remove plain borders often found in product shots. Keep a second, uncropped probe.
export function foreground({data, width, height}) {
  const rgb = [0, 1, 2].map(c => data[c]);
  let left = width, top = height, right = 0, bottom = 0;
  let total = 0, sum = 0, squared = 0;
  const step = Math.max(1, Math.floor(Math.max(width, height) / 300));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      const light = (data[i] + data[i + 1] + data[i + 2]) / 3;
      sum += light;
      squared += light * light;
      total++;
      if (Math.max(Math.abs(data[i] - rgb[0]), Math.abs(data[i + 1] - rgb[1]), Math.abs(data[i + 2] - rgb[2])) < 45) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (squared / total - (sum / total) ** 2 < 64) return null;
  const margin = Math.ceil(0.02 * Math.min(width, height));
  const x = Math.max(0, left - margin), y = Math.max(0, top - margin);
  const w = Math.min(width, right + margin) - x, h = Math.min(height, bottom + margin) - y;
  const area = (w * h) / (width * height);
  if (w >= 40 && h >= 40 && area > 0.045 && area < 0.89) return [x, y, w, h];
  return [0, 0, width, height];
}

// Check the subject itself, not just its white border. A regular photo pasted
// onto a white canvas still needs the stricter camera-photo thresholds.
export function isStudioShot({data, width}, [left, top, w, h]) {
  let bright = 0;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const px = Math.floor(left + (0.125 + 0.75 * x / 64) * w);
      const py = Math.floor(top + (0.125 + 0.75 * y / 64) * h);
      const i = (py * width + px) * 4;
      if (Math.max(data[i], data[i + 1], data[i + 2]) > 250) bright++;
    }
  }
  return bright / 4096 > 0.05;
}

// Match small, contrast-normalized regions with some tolerance for shifted print.
// Center each channel separately so a solid color alone cannot confirm a match.
function pattern(image, rect) {
  const [left, top, w, h] = rect;
  const grid = new Float32Array(64 * 64 * 3);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const px = Math.min(image.width - 1, Math.floor(left + (x + 0.5) * w / 128));
      const py = Math.min(image.height - 1, Math.floor(top + (y + 0.5) * h / 128));
      const pos = (py * image.width + px) * 4;
      const offset = (Math.floor(y / 2) * 64 + Math.floor(x / 2)) * 3;
      for (let c = 0; c < 3; c++) grid[offset + c] += image.data[pos + c] / 4;
    }
  }
  return grid;
}

function patch(grid, x, y) {
  const values = new Float32Array(6 * 6 * 3);
  const mean = [0, 0, 0];
  let i = 0;
  for (let dy = -6; dy < 6; dy += 2) {
    for (let dx = -6; dx < 6; dx += 2) {
      const offset = ((y + dy) * 64 + x + dx) * 3;
      for (let c = 0; c < 3; c++) {
        values[i++] = grid[offset + c];
        mean[c] += grid[offset + c] / 36;
      }
    }
  }
  let norm = 0;
  for (let j = 0; j < values.length; j++) {
    values[j] -= mean[j % 3];
    norm += values[j] ** 2;
  }
  if (norm < 108 * 100) return null;
  norm = Math.sqrt(norm);
  for (let j = 0; j < values.length; j++) values[j] /= norm;
  return values;
}

export function printAgreement(photo, rect, reference) {
  const query = pattern(photo, rect);
  const target = pattern(reference, [0, 0, reference.width, reference.height]);
  let sum = 0;
  for (let y = 12; y <= 52; y += 8) {
    for (let x = 12; x <= 52; x += 8) {
      const anchor = patch(target, x, y);
      if (!anchor) continue;
      let best = 0;
      for (let dy = -6; dy <= 6; dy++) {
        for (let dx = -6; dx <= 6; dx++) {
          const candidate = patch(query, x + dx, y + dy);
          if (candidate) best = Math.max(best, dot(anchor, candidate));
        }
      }
      sum += best;
    }
  }
  return sum / 36;
}
