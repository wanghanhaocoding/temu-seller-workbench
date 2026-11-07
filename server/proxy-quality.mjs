/**
 * 代理体检 —— CLI（`scripts/check-proxy-quality.mjs`）与后端（`/api/proxy/health`）共用同一套判定。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么单独成模块
 *   原先「ASN 提取」与「机房 vs 住宅」两套正则只存在于 CLI 脚本里。
 *   F4（健康巡检）需要把同样的判定写回代理池，如果后端再抄一份，
 *   两份正则迟早会漂移 —— 那时「脚本说住宅、池子里记机房」谁也说不清哪个对。
 *
 * 「测不出来」一律返回明确失败，不返回一个看起来像通过的结果
 *   `ok:false` + `error` 才是诚实结果。**绝不把『没测到』写成 `ok:true`** ——
 *   那会变成新的静默假绿（本项目已数次栽在“不报错但错”上）。
 *
 * 判定是启发式，不是事实
 *   IP 类型靠 org 关键词猜，小型 ISP 会落到 `unknown`（**不会误报成 isp**）。
 *   共享池、IP 历史信誉这类只有供应商/平台才知道的事，这里明确做不到。
 * ══════════════════════════════════════════════════════════════════════════
 */

import { toUndiciProxyUrl } from './temu-client.mjs';

/** 机房/云厂商关键词（启发式） */
const DC_HINTS = /(hosting|datacenter|data center|cloud|server|vps|colo|amazon|aws|google|azure|digitalocean|linode|vultr|ovh|hetzner|alibaba|tencent|oracle)/i;
/** 运营商/宽带关键词（启发式） */
const ISP_HINTS = /(unicom|telecom|mobile|broadband|communications|telekom|verizon|comcast|at&t|ntt|kddi|china net|isp)/i;

/**
 * 从 ipinfo 的 `org` 字段提取 ASN。
 * 例：`'AS4808 China Unicom Beijing Province Network'` → `'AS4808'`
 *
 * @param {string|null|undefined} org
 * @returns {string|null} 提不到就 null（不编造）
 */
export function asnFromOrg(org) {
  const m = /(?:^|[\s,;(])(AS\d{1,10})(?=$|[\s,;).])/i.exec(String(org ?? ''));
  return m ? m[1].toUpperCase() : null;
}

/**
 * 出口 IP 类型（启发式）。
 *
 * 判不出来返回 `'unknown'`，**不**默认成 `'isp'` —— 把未知说成住宅会让人误以为买对了。
 *
 * ⚠ 它**区分不了「运营商的住宅线」与「运营商的机房段」** —— 两者同属一个 ASN、
 *    同一个名字（都叫 China Telecom）。实测两条 China Telecom 的 IP，百度「应用场景」
 *    都是 IDC。所以 `'isp'` 只意味着「org 里有运营商关键词」，**不意味着住宅**；
 *    展示时不得写成「住宅」（见 scripts/check-proxy-quality.mjs 与弹窗的措辞）。
 *
 * @param {string|null|undefined} org
 * @returns {'datacenter'|'isp'|'unknown'}
 */
export function classifyIpType(org) {
  const s = String(org ?? '');
  if (!s.trim()) return 'unknown';
  if (DC_HINTS.test(s)) return 'datacenter';
  if (ISP_HINTS.test(s)) return 'isp';
  return 'unknown';
}

/** 体检用的回显服务地址（可用 TEMU_PROXY_QUALITY_URL 覆盖，便于离线/自建） */
export function proxyQualityUrl() {
  return process.env.TEMU_PROXY_QUALITY_URL || 'https://ipinfo.io/json';
}

/**
 * 经代理请求回显服务，得到该代理的**真实出口**信息。
 *
 * @param {string} proxyUrl 如 `socks5h://user:pass@1.2.3.4:1080`
 * @param {{timeoutMs?: number, url?: string}} [opts]
 * @returns {Promise<{ok:boolean, ip:string|null, country:string|null, region:string|null,
 *                    city:string|null, org:string|null, asn:string|null,
 *                    ipType:'datacenter'|'isp'|'unknown', latencyMs:number|null,
 *                    url:string, error:string|null}>}
 */
export async function probeProxyQuality(proxyUrl, { timeoutMs = 15000, url = proxyQualityUrl() } = {}) {
  const fail = (error) => ({
    ok: false, ip: null, country: null, region: null, city: null, org: null,
    asn: null, ipType: 'unknown', latencyMs: null, url, error,
  });

  let undiciUrl;
  try {
    // 复用 temu-client 的适配（socks5h → socks5 在 undici 下等价，均远端解析 DNS）
    ({ url: undiciUrl } = toUndiciProxyUrl(proxyUrl));
  } catch (e) {
    return fail('代理地址不可用：' + e.message);
  }
  if (!undiciUrl) return fail('代理地址为空');

  let dispatcher;
  try {
    const { ProxyAgent } = await import('undici');
    dispatcher = new ProxyAgent(undiciUrl);
  } catch (e) {
    return fail('无法建立代理传输层：' + e.message);
  }

  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      dispatcher,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; proxy-quality-check)' },
    });
    const latencyMs = Date.now() - t0;
    if (res.status !== 200) return fail('出口检测服务返回 HTTP ' + res.status);

    const text = await res.text();
    let info;
    try {
      info = JSON.parse(text);
    } catch {
      return fail('出口检测返回非 JSON');
    }
    const ip = String(info?.ip ?? '').trim();
    if (!ip) return fail('出口检测响应里没有 ip');

    const org = String(info.org ?? '').trim();
    return {
      ok: true,
      ip,
      country: String(info.country ?? '').toUpperCase() || null,
      region: info.region ?? null,
      city: info.city ?? null,
      org: org || null,
      asn: asnFromOrg(org),
      ipType: classifyIpType(org),
      latencyMs,
      url,
      error: null,
    };
  } catch (e) {
    // 代理不通/超时：把底层原因带出来（ECONNREFUSED / 超时），否则用户不知道该找谁
    return fail('代理不可用：' + (e.cause?.code || e.message));
  } finally {
    // 每条代理一个 agent，用完必须关，否则连接会攒着
    try { await dispatcher.close(); } catch { /* 已关闭 */ }
  }
}
