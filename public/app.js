const find = (id) => document.getElementById(id);
const form = find('generator');
const photo = find('photo');
const drop = find('drop');
const preview = find('preview');
const submit = find('submit');
const fileStatus = find('photo-status');
const maxSize = 3_000_000;
let preparedFile;
let previewUrl;
let selectedVersion = 0;
let busy = false;
let user = sessionStorage.getItem('product-studio-user');
if (!user) {
  user = crypto.randomUUID();
  sessionStorage.setItem('product-studio-user', user);
}

async function decode(file) {
  try {
    return await createImageBitmap(file, {imageOrientation: 'from-image'});
  } catch {
    if (/\.(heic|heif)$/i.test(file.name) || /^image\/hei[cf]/i.test(file.type)) {
      const {heicTo} = await import('/heic/heic-to.js');
      return createImageBitmap(await heicTo({blob: file, type: 'image/jpeg', quality: 0.94}));
    }
    throw new Error('浏览器无法打开这张照片，请选择 JPG、PNG、WebP 或 HEIC。');
  }
}

async function compress(file) {
  const bitmap = await decode(file);
  try {
    if (file.size <= maxSize && ['image/jpeg','image/png','image/webp','image/gif'].includes(file.type)) return file;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', {alpha:false});
    let scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 8; attempt++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const quality = attempt === 0 ? 0.9 : 0.78;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob?.size && blob.size <= maxSize) return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', {type:'image/jpeg'});
      scale *= 0.76;
    }
    throw new Error('压缩失败，请换一张照片。');
  } finally {
    bitmap.close();
  }
}

function showFileStatus(text, error = false) {
  fileStatus.textContent = text;
  fileStatus.classList.toggle('error', error);
}
function readableSize(value) {
  return value >= 1_000_000 ? (value / 1_000_000).toFixed(2) + ' MB' : Math.ceil(value / 1000) + ' KB';
}

async function selectPhoto(file) {
  if (!file || busy) return;
  const version = ++selectedVersion;
  preparedFile = undefined;
  submit.disabled = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  preview.hidden = true;
  preview.removeAttribute('src');
  find('placeholder').hidden = false;
  find('filename').textContent = file.name;
  find('filesize').textContent = readableSize(file.size);
  showFileStatus('正在本地处理照片…');
  try {
    const image = await compress(file);
    if (version !== selectedVersion) return;
    preparedFile = image;
    previewUrl = URL.createObjectURL(image);
    preview.src = previewUrl;
    preview.hidden = false;
    find('placeholder').hidden = true;
    find('filesize').textContent = readableSize(image.size);
    showFileStatus(image === file ? '照片已就绪，低于 3 MB' : `已处理 · ${readableSize(file.size)} → ${readableSize(image.size)}`);
  } catch (error) {
    if (version === selectedVersion) showFileStatus(error.message, true);
  } finally {
    if (version === selectedVersion) submit.disabled = false;
  }
}
photo.addEventListener('change', () => {
  const [file] = photo.files;
  photo.value = '';
  selectPhoto(file);
});
for (const event of ['dragover', 'dragleave', 'drop']) {
  drop.addEventListener(event, e => {
    e.preventDefault();
    drop.classList.toggle('dragging', event === 'dragover' && !busy);
    if (event !== 'drop' || busy) return;
    if (e.dataTransfer.files.length !== 1) return showFileStatus('每次请选择一张商品照。', true);
    selectPhoto(e.dataTransfer.files[0]);
  });
}

async function* stream(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
    }
  } finally {
    await reader.cancel();
  }
}

function gallery(target, images) {
  images.forEach(({path}, index) => {
    const card = document.createElement('figure');
    const image = document.createElement('img');
    const caption = document.createElement('figcaption');
    const label = document.createElement('span');
    const download = document.createElement('a');
    const title = '商品图 ' + (index + 1);
    label.textContent = title;
    image.alt = title;
    image.src = path;
    image.addEventListener('error', () => {
      label.textContent = title + '预览加载失败';
    }, {once:true});
    download.textContent = '下载';
    download.setAttribute('aria-label', '下载' + title);
    download.href = path + '?download';
    download.download = '';
    caption.append(label, download);
    card.append(image, caption);
    target.append(card);
  });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  if (!preparedFile) {
    showFileStatus('请先选择一张有效的商品照。', true);
    photo.focus();
    return;
  }
  const body = new FormData(form);
  body.set('image', preparedFile);
  body.set('user', user);
  const turn = find('turn').content.firstElementChild.cloneNode(true);
  const status = turn.querySelector('.status');
  const workStatus = find('work-status');
  const note = body.get('note').trim();
  turn.querySelector('.request').textContent = [preparedFile.name, body.get('ratio'), body.get('scene'), body.get('count') + ' 张', note].filter(Boolean).join(' · ');
  find('empty').hidden = true;
  find('conversation').append(turn);
  if (matchMedia('(max-width: 750px)').matches) turn.scrollIntoView({block:'start'});

  busy = true;
  find('controls').disabled = true;
  submit.textContent = '生成中…';
  workStatus.textContent = '正在生成';
  const started = Date.now();
  let current = '正在提交生成请求';
  let previous = '';
  const update = () => { status.textContent = current + ' · ' + Math.floor((Date.now() - started) / 1000) + ' 秒'; };
  const timer = setInterval(update, 1000);
  update();

  try {
    const response = await fetch('/api/generate', {method:'POST', body});
    if (!response.ok) throw new Error(({400:'请检查照片与生成设置。',409:'已有任务在运行，请稍后再试。',413:'照片超过 3 MB，请换一张。'})[response.status] || '本地后端请求失败。');
    let result;
    for await (const packet of stream(response.body)) {
      if (packet.event === 'progress') {
        current = packet.text;
        if (current !== previous) {
          const row = document.createElement('li');
          row.textContent = current;
          turn.querySelector('.steps').append(row);
          previous = current;
        }
        update();
      }
      if (packet.event === 'reply' && packet.text.trim()) {
        turn.querySelector('.chat').hidden = false;
        turn.querySelector('.reply').textContent = packet.text;
      }
      if (packet.event === 'failure') throw new Error(packet.text);
      if (packet.event === 'result') result = packet.images;
    }
    if (!result?.length) throw new Error('生成连接提前结束，请重试。');
    gallery(turn.querySelector('.gallery'), result);
    const expected = Number(body.get('count'));
    status.textContent = result.length === expected ? `已生成 ${result.length} 张商品图` : `已收到 ${result.length} 张商品图，本次请求 ${expected} 张`;
    workStatus.textContent = result.length === expected ? '生成完成' : '部分完成';
  } catch (error) {
    status.textContent = error.message;
    status.classList.add('error');
    workStatus.textContent = '生成失败';
  } finally {
    clearInterval(timer);
    find('controls').disabled = false;
    submit.textContent = '✦　生成';
    busy = false;
  }
});
