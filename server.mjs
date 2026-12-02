import {createServer} from 'node:http';
import {get} from 'node:https';
import {lookup} from 'node:dns/promises';
import {BlockList} from 'node:net';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {generate} from './dify.mjs';
import {localKey} from './key.mjs';

const key = localKey();
const users = new Set();
const images = new Map();
const ratios = ['1:1','3:4','4:3','2:3','3:2','16:9','9:16'];
const scenes = ['两种都要','纯商品展示场景','人机交互场景'];
const limit = 3_000_000;
const types = new Map([['/', 'text/html'], ['/app.js', 'text/javascript'], ['/style.css', 'text/css']]);
const blocked = new BlockList();
for (const [start, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3]]) {
  blocked.addSubnet(start, bits);
}

function imageUrls(value, result, imageField = false) {
  if (!value) return;
  if (Array.isArray(value)) {
    for (const item of value) imageUrls(item, result, imageField);
  } else if (typeof value === 'object') {
    const isImage = value.type === 'image' || String(value.mime_type || '').startsWith('image/');
    for (const [name, item] of Object.entries(value)) {
      if (isImage && /^(?:url|remote_url)$/.test(name)) imageUrls(item, result, true);
      else imageUrls(item, result, imageField || /^(images?|image_urls?|generated_images?|output_images?)$/i.test(name));
    }
  } else if (typeof value === 'string') {
    const candidates = [...value.matchAll(/!\[[^\]]*\]\(<?([^\s)>]+)>?[^)]*\)/g)].map(match => match[1]);
    for (const [url] of value.matchAll(/https:\/\/[^\s"'<>\x60\[\]，。)]+/g)) {
      if (imageField || /\.(png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(url)) candidates.push(url);
    }
    if (imageField && value.startsWith('/files/')) candidates.push(value);
    for (const target of candidates) {
      try {
        const url = new URL(target.replaceAll('&amp;', '&'), 'https://api.dify.ai');
        if (url.protocol === 'https:' && !url.username && !url.password && !url.port && url.hostname.includes('.')) result.add(url.href);
      } catch {}
    }
  }
}

async function imageResponse(url, signal, redirects = 3) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw new Error('图片地址无效');
  if (url.hostname === 'upload.dify.ai') {
    const response = await fetch(url, {signal, redirect: 'manual'});
    const location = response.headers.get('location');
    if ([301,302,303,307,308].includes(response.status) && location && redirects) {
      await response.body?.cancel();
      return imageResponse(new URL(location, url), signal, redirects - 1);
    }
    return response;
  }
  const addresses = await lookup(url.hostname, {all: true, family: 4});
  const address = addresses.find(item => !blocked.check(item.address));
  if (!address) throw new Error('图片地址不可访问');
  const upstream = await new Promise((resolve, reject) => {
    get(url, {signal, family: 4, lookup: (_host, options, callback) => {
      if (options.all) callback(null, [address]);
      else callback(null, address.address, 4);
    }}, resolve).on('error', reject);
  });
  if ([301,302,303,307,308].includes(upstream.statusCode) && upstream.headers.location && redirects) {
    upstream.destroy();
    return imageResponse(new URL(upstream.headers.location, url), signal, redirects - 1);
  }
  return {
    status: upstream.statusCode,
    headers: new Headers(Object.entries(upstream.headers).filter(([, value]) => typeof value === 'string')),
    body: Readable.toWeb(upstream)
  };
}

const imageExtensions = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/avif':'avif'};

async function loadImage(url, signal) {
  const upstream = await imageResponse(new URL(url), signal);
  const mime = upstream.headers.get('content-type')?.split(';')[0];
  if (upstream.status !== 200 || !imageExtensions[mime]) {
    await upstream.body?.cancel();
    return null;
  }
  const reader = upstream.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 16_000_000) return null;
      chunks.push(value);
    }
    return size ? {mime, bytes: Buffer.concat(chunks)} : null;
  } finally {
    await reader.cancel();
  }
}

function serveImage(response, url) {
  const id = url.pathname.split('/').at(-1);
  const image = images.get(id);
  if (!image || image.expires < Date.now()) return response.writeHead(404).end();
  const headers = {'Content-Type': image.mime, 'Content-Length': image.bytes.length, 'Cache-Control': 'private, max-age=300'};
  if (url.searchParams.has('download')) headers['Content-Disposition'] = `attachment; filename="product-${image.index}.${imageExtensions[image.mime]}"`;
  return response.writeHead(200, headers).end(image.bytes);
}

async function run(request, response) {
  const length = Number(request.headers['content-length']);
  if (length > limit + 32_768) return response.writeHead(413).end();
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit + 32_768) {
      response.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }
  const form = await new Response(Buffer.concat(chunks), {headers: {'Content-Type': request.headers['content-type'] || ''}}).formData();
  const file = form.get('image');
  const ratio = form.get('ratio');
  const scene = form.get('scene');
  const count = Number(form.get('count'));
  const note = String(form.get('note') || '').trim();
  const client = String(form.get('user') || '');
  const mime = new Set(['image/jpeg','image/png','image/webp','image/gif']);
  if (!(file instanceof File) || !file.size || file.size > limit || !mime.has(file.type) ||
      !ratios.includes(ratio) || !scenes.includes(scene) || ![1,2,3,4].includes(count) ||
      note.length > 500 || !/^[a-f\d-]{36}$/i.test(client)) return response.writeHead(400).end();
  if (users.has(client)) return response.writeHead(409).end();
  users.add(client);
  const controller = new AbortController();
  const abort = () => controller.abort();
  response.on('close', abort);
  response.writeHead(200, {'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform'});
  response.flushHeaders();
  const send = (event, data = {}) => { if (!response.destroyed) response.write(`data: ${JSON.stringify({event, ...data})}\n\n`); };
  const heartbeat = setInterval(() => { if (!response.destroyed) response.write(': keepalive\n\n'); }, 10_000);
  try {
    send('progress', {text:'正在上传商品照'});
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(360_000)]);
    let answer = '';
    let completed = false;
    let workflow = false;
    const attachments = new Set();
    const outputs = new Set();
    for await (const packet of generate(key, file, {ratio, scene, count, note, user: 'product-studio-' + client}, signal)) {
      const {event, data = {}} = packet;
      if (event === 'uploaded') send('progress', {text:'商品照已上传，正在启动工作流'});
      if (event === 'workflow_started') {
        workflow = true;
        send('progress', {text:'工作流已启动'});
      }
      if (event === 'node_started' || event === 'iteration_started' || event === 'node_retry') {
        send('progress', {text: data.title ? `正在执行 · ${data.title}` : '正在执行工作流'});
      }
      if (event === 'iteration_next' && Number.isInteger(data.index)) send('progress', {text: `正在处理第 ${data.index + 1} 个任务`});
      if (event === 'message' || event === 'agent_message' || event === 'message_replace') {
        answer = event === 'message_replace' ? packet.answer || '' : answer + (packet.answer || '');
        send('reply', {text: answer.replaceAll(key, '[redacted]')});
      }
      if (event === 'message_file') imageUrls(packet, attachments);
      if (event === 'message_end') {
        imageUrls(packet.files, attachments);
        if (!workflow) completed = true;
      }
      if (event === 'workflow_finished') {
        if (data.status !== 'succeeded') {
          console.error('Dify workflow:', String(data.error || data.status).replaceAll(key, '[redacted]'));
          throw new Error('Dify 工作流执行失败，请查看 Dify 运行日志。');
        }
        imageUrls(data.outputs, outputs);
        completed = true;
      }
      if (event === 'error') {
        console.error('Dify stream:', String(packet.message || packet.code || '').replaceAll(key, '[redacted]'));
        throw new Error('Dify 返回生成错误，请查看运行日志后重试。');
      }
      if (event === 'human_input_required' || event === 'workflow_paused') throw new Error('Dify 工作流等待人工确认，请检查 Chatflow 配置。');
    }
    if (!completed) throw new Error('生成连接提前断开，请重试。');
    const links = new Set();
    imageUrls(answer, links);
    const candidates = [...new Set([...links, ...outputs, ...attachments])].slice(0, 12);
    if (!candidates.length) throw new Error('Chatflow 已结束，但未返回可识别的图片。');
    send('progress', {text:'正在准备图片和下载文件'});
    const results = [];
    for (let offset = 0; offset < candidates.length && results.length < count; offset += count) {
      const group = candidates.slice(offset, offset + count);
      const files = await Promise.all(group.map(url => loadImage(url, AbortSignal.any([signal, AbortSignal.timeout(20_000)])).catch(() => null)));
      for (const file of files) {
        if (!file || results.length >= count) continue;
        const id = randomUUID();
        if (images.size >= 32) images.delete(images.keys().next().value);
        images.set(id, {...file, index: results.length + 1, expires: Date.now() + 86_400_000});
        results.push({path: '/api/images/' + id});
      }
    }
    if (!results.length) throw new Error('Dify 已完成生成，但图片文件无法获取。');
    send('result', {images: results});
  } catch (error) {
    send('failure', {text: error.name === 'TimeoutError' ? '生成等待超时，请重试。' :
      error.message === 'fetch failed' ? '无法连接 Dify，请检查网络后重试。' : error.message});
  } finally {
    clearInterval(heartbeat);
    response.off('close', abort);
    users.delete(client);
    response.end();
  }
}

setInterval(() => {
  for (const [id, image] of images) if (image.expires < Date.now()) images.delete(id);
}, 3_600_000).unref();

const port = Number(process.env.PORT || 4173);
createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  const host = `127.0.0.1:${port}`;
  if (![host, `localhost:${port}`].includes(request.headers.host)) return response.writeHead(403).end();
  const url = new URL(request.url, `http://${host}`);
  try {
    if (request.method === 'POST' && url.pathname === '/api/generate') {
      if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) return response.writeHead(403).end();
      return await run(request, response);
    }
    if (request.method === 'GET' && url.pathname.startsWith('/api/images/')) return serveImage(response, url);
    if (request.method === 'GET' && types.has(url.pathname)) {
      const file = await readFile(new URL('./public' + (url.pathname === '/' ? '/index.html' : url.pathname), import.meta.url));
      return response.writeHead(200, {'Content-Type': types.get(url.pathname) + '; charset=utf-8'}).end(file);
    }
    if (request.method === 'GET' && url.pathname === '/heic/heic-to.js') {
      const file = await readFile(new URL('./node_modules/heic-to/dist/' + url.pathname.split('/').at(-1), import.meta.url));
      return response.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8'}).end(file);
    }
    response.writeHead(404).end();
  } catch {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  }
}).listen(port, '127.0.0.1', () => console.log(`商品图工作室  http://127.0.0.1:${port}`));
