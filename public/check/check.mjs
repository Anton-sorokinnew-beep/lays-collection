import { validate } from './files.mjs';
import { countryLabel, FLAGS } from '../core.mjs?v=12';

const $ = id => document.getElementById('check-' + id);
const modal = document.getElementById('photo-check');
const canvas = $('canvas');
const ctx = canvas.getContext('2d', {alpha: false, willReadFrequently: true});
const verdicts = {
  catalog: ['Есть в коллекции', 'Вес пачки может отличаться. Сравни оформление на фото.'],
  spoilers: ['Уже в пути', 'Эту упаковку уже заказали.'],
  wishes: ['В желаниях', 'Эту упаковку ищут для коллекции.'],
  similar: ['Есть похожие', 'Сравни надписи и рисунки на пачках. Вес может отличаться.'],
  absent: ['Совпадений не найдено', 'Такую упаковку найти не удалось. Попробуй выделить её крупнее.'],
  unrecognized: ['Не удалось распознать', 'Сними лицевую сторону при хорошем свете или выдели одну пачку.']
};

let catalog;
let openCard;
let worker;
let ready = false;
let busy = false;
let generation = 0;
let hasPhoto = false;
let rect;
let start;
let timer;
const previewUrls = [];

function clearResults() {
  $('results').hidden = true;
  $('list').replaceChildren();
  previewUrls.splice(0).forEach(url => URL.revokeObjectURL(url));
  $('run').hidden = !hasPhoto;
}

function controls() {
  $('run').disabled = !ready || !hasPhoto || busy || !!start;
  $('crop').disabled = busy;
  $('change').disabled = busy;
  $('preview').hidden = !hasPhoto;
  $('drop').hidden = hasPhoto;
}

function progress(text, value = null) {
  $('status').textContent = text;
  $('progress').hidden = value === null;
  if (value === -1) $('progress').removeAttribute('value');
  else if (value !== null) $('progress').value = value;
}

function resetCrop() {
  rect = start = null;
  $('rect').hidden = true;
  $('crop').textContent = 'Выделить пачку';
  $('crop').setAttribute('aria-pressed', 'false');
  $('frame').classList.remove('selecting');
  $('hint').hidden = true;
}

function resetImage() {
  generation++;
  hasPhoto = false;
  canvas.width = canvas.height = 1;
  $('file').value = $('shot').value = '';
  resetCrop();
  clearResults();
  controls();
}

function showResult({state, matches}) {
  clearResults();
  $('run').hidden = true;
  $('results').hidden = false;
  $('verdict').dataset.state = state;
  [$('verdict').textContent, $('details').textContent] = verdicts[state];
  for (const match of matches) {
    const item = match.status === 'catalog' ? catalog.get(match.id) : match;
    const link = document.createElement('a');
    link.className = 'check-match';
    link.href = match.status === 'catalog' ? '?item=' + encodeURIComponent(item.id) : '#' + match.status;
    link.onclick = event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if (match.status === 'catalog') {
        event.preventDefault();
        modal.addEventListener('close', () => openCard(item, $('pack')), {once: true});
      }
      modal.close();
    };
    const image = new Image();
    const bytes = Uint8Array.from(atob(match.preview), c => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], {type: 'image/webp'}));
    previewUrls.push(url);
    image.src = url;
    image.alt = item.flavor;
    const info = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = item.flavor;
    const meta = document.createElement('span');
    meta.textContent = [FLAGS[item.country], countryLabel(item.country), '·', item.type].join(' ');
    const action = document.createElement('span');
    action.textContent = item.number ? 'Открыть № ' + item.number + ' →' : verdicts[match.status][0] + ' →';
    info.append(title, meta, action);
    link.append(image, info);
    $('list').append(link);
  }
  $('results').scrollIntoView({block: 'nearest'});
}

function stopWorker() {
  clearTimeout(timer);
  worker?.terminate();
  worker = null;
  ready = busy = false;
}

function fail(reason) {
  stopWorker();
  const messages = {
    init: 'Не удалось загрузить модель. Проверь интернет или попробуй другой браузер.',
    memory: 'Недостаточно памяти. Закрой лишние вкладки и попробуй снова.',
    check: 'Не удалось завершить проверку. Попробуй ещё раз или выбери другое фото.'
  };
  progress(messages[reason]);
  $('retry').hidden = false;
  controls();
}

function launch() {
  stopWorker();
  $('retry').hidden = true;
  controls();
  if (!ctx || !window.Worker || !window.WebAssembly || !window.createImageBitmap || !window.crypto?.subtle) {
    progress('Для проверки нужен современный браузер и защищённое соединение.');
    return;
  }
  progress('Подготовка модели · около 38 МБ при первой загрузке', 0);
  try {
    worker = new Worker(new URL('./worker.mjs', import.meta.url), {type: 'module'});
    timer = setTimeout(() => fail('init'), 180000);
    worker.onerror = event => {
      if (event.target === worker) fail(ready ? 'check' : 'init');
    };
    worker.onmessage = ({target, data}) => {
      if (target !== worker) return;
      if (data.type === 'progress') {
        progress('Загрузка модели · ' + data.percent + '%', data.percent);
        return;
      }
      clearTimeout(timer);
      if (data.type === 'error') return fail(data.reason);
      if (data.type === 'ready') ready = true;
      busy = false;
      progress('');
      controls();
      if (data.type === 'result') showResult(data);
    };
    worker.postMessage({type: 'init', catalog: [...catalog.values()].map(item => [
      item.id, new URL(item.image, document.baseURI).searchParams.get('v')
    ])});
  } catch { fail('init'); }
}

async function selectPhoto(file) {
  if (!file || busy || !modal.open) return;
  resetImage();
  const token = generation;
  $('file-error').textContent = '';
  let bitmap;
  try {
    await validate(file);
    if (generation !== token) return;
    bitmap = await createImageBitmap(file, {imageOrientation: 'from-image'});
    if (generation !== token) return;
    if (bitmap.width * bitmap.height > 32000000 || !ctx) throw new RangeError();
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    hasPhoto = true;
    $('run').hidden = false;
    controls();
  } catch (error) {
    if (generation !== token) return;
    let message = 'Фото не открылось. Попробуй другой файл.';
    if (error.name === 'Error') message = error.message;
    if (error instanceof RangeError) message = 'Недостаточно памяти. Выбери фото поменьше.';
    $('file-error').textContent = message;
  } finally { bitmap?.close(); }
}

function analyze() {
  if (busy || !hasPhoto || !ready || start) return;
  if (!rect && !$('hint').hidden) resetCrop();
  const [x, y, w, h] = rect || [0, 0, canvas.width, canvas.height];
  const scale = Math.min(1, 1024 / Math.max(w, h));
  const probe = document.createElement('canvas');
  probe.width = Math.round(w * scale);
  probe.height = Math.round(h * scale);
  const target = probe.getContext('2d');
  target.imageSmoothingQuality = 'high';
  target.drawImage(canvas, x, y, w, h, 0, 0, probe.width, probe.height);
  const image = target.getImageData(0, 0, probe.width, probe.height);
  probe.width = probe.height = 1;
  busy = true;
  controls();
  progress('Сравниваю с коллекцией…', -1);
  timer = setTimeout(() => fail('check'), 45000);
  worker.postMessage({type: 'check', image: {width: image.width, height: image.height, data: image.data}}, [image.data.buffer]);
}

function point(event) {
  const box = canvas.getBoundingClientRect();
  const fraction = value => Math.max(0, Math.min(1, value));
  return [fraction((event.clientX - box.left) / box.width), fraction((event.clientY - box.top) / box.height)];
}

function drawCrop(event) {
  if (!start) return;
  const [x, y] = point(event);
  const values = [Math.min(start[0], x), Math.min(start[1], y), Math.abs(start[0] - x), Math.abs(start[1] - y)];
  const box = $('rect');
  box.hidden = false;
  for (const [i, key] of ['left', 'top', 'width', 'height'].entries()) box.style[key] = (values[i] * 100) + '%';
  rect = values.map((value, i) => Math.round(value * (i % 2 ? canvas.height : canvas.width)));
}

$('crop').onclick = () => {
  clearResults();
  if (rect || !$('hint').hidden) return resetCrop();
  $('frame').classList.add('selecting');
  $('hint').hidden = false;
  $('crop').setAttribute('aria-pressed', 'true');
  $('crop').textContent = 'Отменить выделение';
};
canvas.onpointerdown = event => {
  if (!$('frame').classList.contains('selecting') || busy || !event.isPrimary) return;
  canvas.setPointerCapture(event.pointerId);
  start = point(event);
  $('run').disabled = true;
  drawCrop(event);
};
canvas.onpointermove = drawCrop;
canvas.onpointerup = event => {
  if (!start) return;
  drawCrop(event);
  start = null;
  if (rect[2] < 48 || rect[3] < 48) resetCrop();
  else {
    $('frame').classList.remove('selecting');
    $('hint').hidden = true;
    $('crop').textContent = 'Сбросить рамку';
  }
  controls();
};
canvas.onpointercancel = () => {
  if (start) { resetCrop(); controls(); }
};
$('pick').onclick = () => $('file').click();
$('camera').onclick = () => $('shot').click();
$('change').onclick = () => { resetImage(); $('pick').focus(); };
for (const name of ['file', 'shot']) $(name).onchange = event => selectPhoto(event.target.files[0]);
modal.addEventListener('paste', event => {
  if (event.clipboardData.files.length) {
    event.preventDefault();
    selectPhoto(event.clipboardData.files[0]);
  }
});
modal.ondragover = event => { event.preventDefault(); $('drop').classList.add('over'); };
modal.ondragleave = () => $('drop').classList.remove('over');
modal.ondrop = event => {
  event.preventDefault();
  $('drop').classList.remove('over');
  selectPhoto(event.dataTransfer.files[0]);
};
$('retry').onclick = launch;
$('run').onclick = () => {
  try { analyze(); } catch { fail('memory'); }
};
$('close').onclick = () => modal.close();
function cleanup() {
  stopWorker();
  resetImage();
  $('file-error').textContent = '';
  $('drop').classList.remove('over');
  document.body.style.overflow = '';
}
modal.onclose = () => {
  if (modal.open) return;
  cleanup();
  $('pack').focus({preventScroll: true});
};
window.addEventListener('pagehide', () => {
  if (worker || modal.open || hasPhoto) {
    modal.close();
    cleanup();
  }
});

export function setupCheck(items, openPack) {
  openCard = openPack;
  catalog = new Map(items.map(item => [item.id, item]));
  $('pack').disabled = false;
  $('pack').onclick = () => {
    modal.showModal();
    modal.scrollTop = 0;
    document.body.style.overflow = 'hidden';
    $('pick').focus({preventScroll: true});
    launch();
  };
}
