const MAX_SIZE = 15 * 1024 * 1024;
const invalid = 'Выбери фотографию в формате JPEG, PNG или WebP.';

function jpegSize(view) {
  let pos = 2;
  while (pos + 9 < view.byteLength && view.getUint8(pos) === 255) {
    while (pos < view.byteLength && view.getUint8(pos) === 255) pos++;
    const marker = view.getUint8(pos++);
    if (marker === 0xda || marker === 0xd9) break;
    const length = view.getUint16(pos);
    if (length < 2) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return [view.getUint16(pos + 5), view.getUint16(pos + 3)];
    }
    pos += length;
  }
  throw new Error(invalid);
}

function dimensions(view) {
  if (view.byteLength < 30) throw new Error(invalid);
  if (view.getUint16(0) === 0xffd8) return jpegSize(view);
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
    return [view.getUint32(16), view.getUint32(20)];
  }
  if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    const kind = view.getUint32(12);
    if (kind === 0x56503858) {
      if (view.getUint8(20) & 2) throw new Error('Для проверки нужен один неподвижный кадр.');
      return [1 + (view.getUint32(23, true) >>> 8), 1 + (view.getUint32(26, true) >>> 8)];
    }
    if (kind === 0x5650384c) {
      const bits = view.getUint32(21, true);
      return [1 + (bits & 16383), 1 + ((bits >>> 14) & 16383)];
    }
    if (kind === 0x56503820) return [view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383];
  }
  throw new Error(invalid);
}

export async function validate(file) {
  if (!file || !file.size) throw new Error(invalid);
  if (file.size > MAX_SIZE) throw new Error('Файл больше 15 МБ. Выбери фото меньшего размера.');
  const view = new DataView(await file.slice(0, 1024 * 1024).arrayBuffer());
  let size;
  try {
    size = dimensions(view);
  } catch (error) {
    if (error instanceof RangeError) throw new Error(invalid);
    throw error;
  }
  const [width, height] = size;
  if (Math.min(width, height) < 64) throw new Error('Слишком маленькое фото. Сними пачку крупнее.');
  if (width * height > 32000000 || Math.max(width, height) > 12000) {
    throw new Error('Фото слишком большое. Уменьши его до 32 мегапикселей.');
  }
}
