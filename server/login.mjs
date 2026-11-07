/**
 * 完整登录流程（账号密码 → 国际站 cookie）
 *
 * 逆向自 Temu管理工具 客户端，实测验证：
 *   - 拿公钥接口   不需要 anti-content ✅
 *   - 密码登录接口 不需要 anti-content ✅
 *
 * 流程：
 *   1. POST /bg/quiet/api/mms/key/login  {}            → publicKey
 *   2. RSA_PKCS1 加密密码 → base64
 *   3. POST /bg/quiet/api/mms/login  {loginName, encryptPassword, keyVersion:1}
 *      → Set-Cookie: 中国站登录态
 *   4. POST /bg/quiet/api/auth/obtainCode              → code
 *   5. POST <GL>/api/seller/auth/loginByCode {code, targetUniqueId}
 *      → Set-Cookie: seller_temp（国际站）
 *      （GL = withGlobalBaseUrl().baseUrl；CN = withChinaSiteBaseUrl().baseUrl；
 *        定义见 server/temu-base-url.mjs，本文件不写 host 字面量）
 */

import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

import crypto from 'node:crypto';
import { withChinaSiteBaseUrl, withGlobalBaseUrl } from './temu-base-url.mjs';
import { proxyDispatcher } from './temu-client.mjs';

const CN = withChinaSiteBaseUrl().baseUrl;
const GL = withGlobalBaseUrl().baseUrl;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

async function post(url, body, { cookie, referer, origin, proxy = null } = {}) {
  const headers = {
    'User-Agent': UA,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
  };
  if (origin) headers.Origin = origin;
  if (referer) headers.Referer = referer;
  if (cookie) headers.Cookie = cookie;

  // 代理可选。为什么这几个请求也要走代理：登录/续期若从本机 IP 出去，
  // 而日常操作走店铺代理，就制造了「同账号短时间内跨地区」这个平台最敏感的信号。
  // 不传 proxy 时逐字保持原行为（不传 dispatcher 键，直连）。
  const dispatcher = proxy ? proxyDispatcher(proxy) : null;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(30000),
    ...(dispatcher ? { dispatcher } : {}),
  });

  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, setCookies: res.headers.getSetCookie?.() ?? [] };
}

/** base64 公钥 → PEM 格式（每行 64 字符） */
export function toPem(base64Key) {
  const lines = base64Key.match(/.{1,64}/g).join('\n');
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----\n`;
}

/** RSA_PKCS1 加密密码 */
export function encryptPassword(password, pem) {
  const buf = Buffer.from(password, 'utf8');
  const enc = crypto.publicEncrypt(
    { key: pem, padding: crypto.constants.RSA_PKCS1_PADDING },
    buf,
  );
  return enc.toString('base64');
}

/** 第 1 步：拿公钥 */
export async function getPublicKey({ proxy = null } = {}) {
  const r = await post(`${CN}/bg/quiet/api/mms/key/login`, {}, { origin: CN, proxy });
  const key = r.json?.result?.publicKey;
  if (!key) throw new Error(`获取公钥失败: ${r.json?.errorMsg ?? r.text.slice(0, 100)}`);
  return { publicKey: key, version: r.json.result.version };
}

/** 第 2-3 步：中国站账号密码登录 */
export async function loginChinaSite(loginName, password, { proxy = null } = {}) {
  const { publicKey, version } = await getPublicKey({ proxy });
  const pem = toPem(publicKey);
  const encryptPassword_ = encryptPassword(password, pem);

  const r = await post(
    `${CN}/bg/quiet/api/mms/login`,
    { loginName, encryptPassword: encryptPassword_, keyVersion: Number(version) || 1 },
    {
      origin: CN,
      referer: `${CN}/login?redirectUrl=${encodeURIComponent(CN + '/settle/site-main')}`,
      proxy,
    },
  );

  if (!r.json?.success) {
    const code = r.json?.errorCode;
    const msg = r.json?.errorMsg ?? r.text.slice(0, 100);
    const err = new Error(`登录失败 [${code}]: ${msg}`);
    err.errorCode = code;
    err.needVerify = code === 40002 || !!r.json?.result?.verificationId;
    err.raw = r.json;
    throw err;
  }

  // 提取 cookie
  const cookies = r.setCookies.map((c) => c.split(';')[0]).filter(Boolean);
  return { cookies, cookieHeader: cookies.join('; '), result: r.json.result };
}

/** 第 4 步：拿授权码 */
export async function obtainCode(chinaCookie, { proxy = null } = {}) {
  const r = await post(
    `${CN}/bg/quiet/api/auth/obtainCode`,
    { redirectUrl: `${GL}/main/authentication` },
    { cookie: chinaCookie, origin: CN, referer: `${CN}/`, proxy },
  );
  const code = r.json?.result?.code;
  if (!code) throw new Error(`获取授权码失败: ${r.json?.errorMsg ?? r.text.slice(0, 100)}`);
  return code;
}

/** 中国站账号信息（含店铺 uniqueId） */
export async function chinaUserInfo(chinaCookie, { proxy = null } = {}) {
  const r = await post(`${CN}/bg/quiet/api/mms/userInfo`, {}, { cookie: chinaCookie, origin: CN, proxy });
  if (!r.json?.success) throw new Error(`userInfo 失败: ${r.json?.errorMsg ?? r.text.slice(0, 100)}`);
  return r.json.result;
}

/** 第 5 步：换成国际站 cookie */
export async function exchangeToGlobal(code, targetUniqueId, { proxy = null } = {}) {
  const r = await post(
    `${GL}/api/seller/auth/loginByCode`,
    { code, confirm: false, targetUniqueId },
    { origin: GL, referer: `${GL}/`, proxy },
  );
  if (!r.json?.success) throw new Error(`换票失败: ${r.json?.errorMsg ?? r.text.slice(0, 100)}`);

  const pick = (name) => r.setCookies.find((c) => c.startsWith(`${name}=`))?.split(';')[0];
  const parts = [pick('seller_temp'), pick('sessionType'), pick('api_uid')].filter(Boolean);
  if (!parts.length) throw new Error('换票未返回 cookie');
  return { cookies: parts, cookieHeader: parts.join('; ') };
}

/**
 * 完整登录：账号密码 → 国际站 cookie
 */
export async function fullLogin(loginName, password, { mallIndex = 0, proxy = null } = {}) {
  const steps = [];

  steps.push('中国站登录');
  const cn = await loginChinaSite(loginName, password, { proxy });

  steps.push('读取账号信息');
  const info = await chinaUserInfo(cn.cookieHeader, { proxy });

  const mall = info.companyList?.[mallIndex]?.malInfoList?.[0];
  if (!mall) throw new Error('账号下没有店铺');

  steps.push('获取授权码');
  const code = await obtainCode(cn.cookieHeader, { proxy });

  steps.push('换取国际站凭据');
  const gl = await exchangeToGlobal(code, mall.uniqueId, { proxy });

  return {
    steps,
    profile: {
      userId: info.userId,
      mallId: mall.mallId,
      mallName: mall.mallName,
    },
    chinaCookie: cn.cookieHeader,
    globalCookie: [...gl.cookies, `mallid=${mall.mallId}`].join('; '),
  };
}
