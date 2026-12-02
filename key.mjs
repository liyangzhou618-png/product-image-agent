import {createCipheriv, createDecipheriv, randomBytes, scryptSync} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

const vault = new URL('./.dify-key.enc', import.meta.url);
const hidden = (label) => execFileSync('/bin/bash', ['-c',
  'read -r -s -p "$1" value </dev/tty; printf "\\n" >/dev/tty; printf "%s" "$value"', 'prompt', label
], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']});

export function localKey() {
  if (process.env.DIFY_API_KEY) return process.env.DIFY_API_KEY;
  if (existsSync(vault)) {
    const [salt, iv, tag, payload] = readFileSync(vault, 'utf8').trim().split('.').map(value => Buffer.from(value, 'base64'));
    const password = hidden('本地解锁口令：');
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(password, salt, 32), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8');
  }

  const key = hidden('Dify API Key：').trim();
  if (!/^app-[a-z\d]+$/i.test(key)) throw new Error('Dify API Key 格式不正确');
  const password = hidden('设置本地解锁口令（至少 12 个字符，留空则仅本次使用）：');
  if (!password) return key;
  if (password.length < 12 || password !== hidden('确认本地解锁口令：')) throw new Error('解锁口令过短或两次输入不一致');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32), iv);
  const payload = Buffer.concat([cipher.update(key), cipher.final()]);
  writeFileSync(vault, [salt, iv, cipher.getAuthTag(), payload].map(value => value.toString('base64')).join('.'), {mode: 0o600, flag: 'wx'});
  return key;
}
