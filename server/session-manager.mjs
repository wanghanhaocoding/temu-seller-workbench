/**
 * 会话管理 —— 三级回退链
 *
 *   1. data/session.json 里的国际站 cookie
 *   2. 用 session.json 里的中国站 cookie 重新换票（续期）
 *   3. 从 Temu 客户端 profile 读 cookie 换票（兜底）
 */

import fs from 'node:fs';
import path from 'node:path';
import { TemuClient } from './temu-client.mjs';
import { readProfileCookies, cookiesForHost } from './cookie-reader.mjs';
import { obtainCode, chinaUserInfo, exchangeToGlobal } from './login.mjs';
import { COOKIE_HOSTS } from './temu-base-url.mjs';

const SESSION_FILE = path.resolve('data', 'session.json');

export const DEFAULT_PROFILE = process.env.TEMU_PROFILE
  ?? 'C:/Users/wanghanhao/.temu-manager/userData/7009';
export const DEFAULT_MALL_ID = process.env.TEMU_MALL_ID ?? '634418231468795';

export function readSession() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return null;
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeSession(patch) {
  try {
    const cur = readSession() ?? {};
    fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
    fs.writeFileSync(
      SESSION_FILE,
      JSON.stringify({ ...cur, ...patch, savedAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 },
    );
  } catch (e) {
    console.log('[auth] 会话写入失败:', e.message);
  }
}

/** 用中国站 cookie 重新换票 */
async function refreshByChinaCookie(chinaCookie) {
  const info = await chinaUserInfo(chinaCookie);
  const mall = info.companyList?.[0]?.malInfoList?.[0];
  if (!mall) throw new Error('账号下没有店铺');

  const code = await obtainCode(chinaCookie);
  const gl = await exchangeToGlobal(code, mall.uniqueId);

  const profile = { userId: info.userId, mallId: mall.mallId, mallName: mall.mallName };
  const globalCookie = [...gl.cookies, `mallid=${mall.mallId}`].join('; ');
  writeSession({ globalCookie, profile, chinaCookie });
  return { globalCookie, profile };
}

/** 建立客户端（三级回退） */
export async function createSessionClient({
  profileDir = DEFAULT_PROFILE,
  mallId = DEFAULT_MALL_ID,
  mallType = 0,
  site = 'global',
  isDev = false,
  proxy = null,
} = {}) {
  const session = readSession();
  // 账号描述（mallType/site）由调用方传入，不写死站点
  const account = { mallType, site, isDev, proxy };

  // 1. 保存的国际站 cookie
  if (session?.globalCookie) {
    const client = new TemuClient({ chinaCookies: {}, mallId: session.profile?.mallId ?? mallId, ...account });
    client.globalCookie = session.globalCookie;
    client.profile = session.profile ?? null;
    const ok = await client.userInfo().then(() => true).catch(() => false);
    if (ok) return client;
    console.log('[auth] 国际站 cookie 失效，尝试续期');
  }

  // 2. 续期
  if (session?.chinaCookie) {
    try {
      const { globalCookie, profile } = await refreshByChinaCookie(session.chinaCookie);
      const client = new TemuClient({ chinaCookies: {}, mallId: profile.mallId, ...account });
      client.globalCookie = globalCookie;
      client.profile = profile;
      const ok = await client.userInfo().then(() => true).catch(() => false);
      if (ok) { console.log('[auth] 续期成功'); return client; }
      console.log('[auth] 续期后仍失效');
    } catch (e) {
      console.log('[auth] 续期失败:', String(e.message).slice(0, 80));
    }
  }

  // 3. 兜底：Temu 客户端 profile
  console.log('[auth] 回退到 Temu 客户端 profile');
  const all = readProfileCookies(profileDir);
  const client = new TemuClient({
    chinaCookies: cookiesForHost(all, COOKIE_HOSTS.china),
    mallId,
    ...account,
  });
  await client.login();
  return client;
}

/** 保存一个完整会话 */
export function saveSession({ profile, chinaCookie, globalCookie }) {
  writeSession({ profile, chinaCookie, globalCookie });
}

export { SESSION_FILE };
