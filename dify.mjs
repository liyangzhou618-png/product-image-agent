const base = 'https://api.dify.ai/v1';

export async function* streamEvents(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (line.startsWith('data:')) yield JSON.parse(line.slice(5));
      }
    }
    if (pending.startsWith('data:')) yield JSON.parse(pending.slice(5));
  } finally {
    await reader.cancel();
  }
}

export async function* generate(key, file, settings, signal) {
  const headers = {Authorization: `Bearer ${key}`};
  const user = settings.user;
  const form = new FormData();
  form.set('file', file, file.name);
  form.set('user', user);
  const upload = await fetch(base + '/files/upload', {method: 'POST', headers, body: form, signal});
  await check(upload, '上传商品照');
  const {id} = await upload.json();
  if (!id) throw new Error('Dify 未返回商品照 ID');
  yield {event: 'uploaded'};
  const {ratio, scene, count, note} = settings;
  const response = await fetch(base + '/chat-messages', {
    method: 'POST', signal, headers: {...headers, 'Content-Type': 'application/json'},
    body: JSON.stringify({
      inputs: {product_image: {type: 'image', transfer_method: 'local_file', upload_file_id: id}, ratio, scene, count},
      query: `根据商品照生成 ${count} 张 ${ratio} 的商品图。场景：${scene}。${note ? ' 补充要求：' + note : ''}`,
      user, response_mode: 'streaming', auto_generate_name: false
    })
  });
  await check(response, '启动 Chatflow');
  yield* streamEvents(response.body);
}

async function check(response, action) {
  if (response.ok) return;
  const detail = await response.json().catch(() => ({}));
  const code = typeof detail.code === 'string' && /^[a-z_]+$/.test(detail.code) ? `，${detail.code}` : '';
  throw new Error(`${action}失败（HTTP ${response.status}${code}）`);
}
