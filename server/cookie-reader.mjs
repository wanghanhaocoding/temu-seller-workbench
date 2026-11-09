/**
 * 从 Chromium profile 读取并解密 cookie
 *
 * 支持：
 *   - 直接读 SQLite（profile 未被占用时）
 *   - 通过 CDP 从运行中的浏览器读取（profile 被占用时）
 *
 * Chromium cookie 加密（Windows）：
 *   Local State → os_crypt.encrypted_key (base64, 前 5 字节为 "DPAPI")
 *   → DPAPI 解密（当前用户）→ AES-256 master key
 *   Cookies 表 → encrypted_value (v10 前缀)
 *   → AES-256-GCM(nonce[12] | ciphertext | tag[16])
 *   → 明文前 32 字节为 SHA256(host_key)，需剥离（Chrome 130+）
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';

/** 用 DPAPI 解出 master key */
export function getMasterKey(userDataDir) {
  const localStatePath = path.join(userDataDir, 'Local State');
  // 分层报错：**目录不存在**与**目录在但没有 Local State** 是两回事，处置也不同。
  // 之前直接 fs.readFileSync，目录不存在时把裸 ENOENT 泄到上层
  // （`ENOENT: ... open '...\\userData\\7009\\Local State'`），连“profile”一词都不出现。
  if (!fs.existsSync(userDataDir)) {
    throw new Error(`浏览器 profile 目录不存在：${userDataDir}。`
      + '该店铺还没用浏览器登录过 —— 点「登录 Temu」完成一次即可');
  }
  if (!fs.existsSync(localStatePath)) {
    throw new Error(`profile 目录里没有 Chromium 的 Local State：${localStatePath}。`
      + '该目录不是完整的浏览器数据目录（可能只建了空壳）—— 点「登录 Temu」重新授权');
  }

  const localState = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
  const encKeyB64 = localState?.os_crypt?.encrypted_key;
  if (!encKeyB64) throw new Error('Local State 中没有 os_crypt.encrypted_key');

  const encKey = Buffer.from(encKeyB64, 'base64');
  if (encKey.subarray(0, 5).toString() !== 'DPAPI') throw new Error('不支持的密钥格式（非 DPAPI）');
  const blob = encKey.subarray(5).toString('base64');

  const script = [
    'Add-Type -AssemblyName System.Security;',
    `$b=[Convert]::FromBase64String('${blob}');`,
    '$d=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
    '[Convert]::ToBase64String($d)',
  ].join('');

  const out = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
  }).trim();

  const key = Buffer.from(out, 'base64');
  if (key.length !== 32) throw new Error(`master key 长度异常: ${key.length}`);
  return key;
}

/** 解密单个 cookie 值 */
export function decryptValue(encrypted, masterKey) {
  if (!encrypted) return '';
  const buf = Buffer.from(encrypted);
  if (buf.subarray(0, 3).toString() !== 'v10') {
    return buf.toString('utf8'); // 旧格式或未加密
  }
  const nonce = buf.subarray(3, 15);
  const ciphertext = buf.subarray(15, buf.length - 16);
  const tag = buf.subarray(buf.length - 16);

  const d = crypto.createDecipheriv('aes-256-gcm', masterKey, nonce);
  d.setAuthTag(tag);
  let plain = Buffer.concat([d.update(ciphertext), d.final()]);

  // Chrome 130+ 在明文前附加 32 字节 SHA256(host_key)
  if (plain.length > 32) plain = plain.subarray(32);
  return plain.toString('utf8');
}

/**
 * 从 profile 目录读取全部 cookie
 * @returns {Record<string, Record<string,string>>} host_key → { name: value }
 */
export function readProfileCookies(userDataDir, { masterKey } = {}) {
  const key = masterKey ?? getMasterKey(userDataDir);
  const dbPath = path.join(userDataDir, 'Default', 'Network', 'Cookies');
  if (!fs.existsSync(dbPath)) throw new Error(`Cookies 数据库不存在: ${dbPath}`);

  let db;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch (e) {
    // 常见于「Temu 客户端正在运行」——它会独占 Cookies 数据库。
    // 这里抛出可操作的原因，避免上层只剩一句「内部错误」。
    if (/unable to open database|SQLITE_CANTOPEN|SQLITE_BUSY/i.test(e?.message ?? '')) {
      throw new Error('无法读取 Temu 客户端的 Cookies：数据库被占用（客户端正在运行）。请先完全退出 Temu 客户端，或点「登录 Temu」重新授权');
    }
    throw e;
  }
  try {
    const rows = db.prepare('SELECT host_key, name, encrypted_value FROM cookies').all();
    const out = {};
    for (const row of rows) {
      (out[row.host_key] ||= {})[row.name] = decryptValue(row.encrypted_value, key);
    }
    return out;
  } finally {
    db.close();
  }
}

/** 取某个域名的 cookie 字典（含父域匹配） */
export function cookiesForHost(allCookies, hostname) {
  const merged = {};
  for (const [host, obj] of Object.entries(allCookies)) {
    const bare = host.replace(/^\./, '');
    if (hostname === bare || hostname.endsWith('.' + bare)) Object.assign(merged, obj);
  }
  return merged;
}

/** 拼接 Cookie 请求头 */
export function cookieHeader(cookies) {
  return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
}
