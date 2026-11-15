/**
 * 店铺卡片的合并口径 —— 列表页（list）与详情页（detail）共用这一份，避免两处口径漂移。
 *
 * 数据**只来自既有接口**，不新增后端接口、不写库：
 *   ① `GET /api/accounts`   → account_mall 绑定关系：谁管这个店 + 什么时候绑的（卡片的**存在依据**）
 *   ② `GET /api/session`    → 当前登录账号的 mallList：名称 / 托管类型 / 在线证据
 *   ③ `GET /api/proxy/list` → 代理池按 assignedMallId 匹配这一家的 IP（一个店铺最多一条）
 *   ④ `GET /api/accounts/meta` → activeMallId（当前活跃店铺，用来置顶与打「当前店铺」标）
 *
 * 缺哪块就不显示哪块（不猜）：比如会话拿不到托管类型时，卡片就不出「全托管/半托管」标签。
 */

import { fetchSession } from '@/api/temu';
import { listAccounts, accountMeta } from '@/api/accounts';
import { listProxies } from '@/api/proxy';

/** 托管类型：0=全托管 / 1=半托管（与「绑定店铺」弹窗同一口径；拿不到就是 null，不猜） */
export const MANAGE_TAG = {
  0: { label: '全托管', color: 'green' },
  1: { label: '半托管', color: 'blue' },
};

export function manageView(shop) {
  return MANAGE_TAG[shop?.managedType] ?? null;
}

/** 账号在线三态：「未检测」不能显示成「离线」；没绑账号单独一档 */
export function accountView(shop) {
  if (!shop?.accountId) return { color: 'orange', label: '未绑定账号' };
  if (shop.accountOnline === true) return { color: 'green', label: '在线' };
  if (shop.accountOnline === false) return { color: 'red', label: '离线' };
  return { color: 'default', label: '未检测' };
}

function blank(mallId) {
  return {
    mallId: String(mallId), mallName: null, managedType: null,
    accountId: null, accountName: null, accountOnline: undefined,
    boundAt: null, accountUpdatedAt: null,
    inSession: false, active: false,
    ip: '', ipStatus: null,
  };
}

/** 纯函数：三份原始数据 → 卡片列表（同一 mallId 合并成一张卡） */
export function mergeShops({ session, accList = [], proxyList = [], activeMallId = null }) {
  const map = new Map();
  const put = (mallId, patch) => {
    const key = String(mallId);
    map.set(key, { ...(map.get(key) ?? blank(key)), ...patch });
  };

  for (const a of accList) {
    for (const mb of a.malls ?? []) {
      put(mb.mallId, {
        mallName: mb.mallName || null,
        accountId: a.id,
        accountName: a.account ?? null,
        accountOnline: a.online, // true / false / null（未检测）
        boundAt: mb.boundAt || null,
        accountUpdatedAt: a.updatedAt || null,
      });
    }
  }

  if (session) {
    const acc = accList.find((a) => String(a.account) === String(session.accountId));
    for (const mb of session.malls ?? []) {
      const cur = map.get(String(mb.mallId));
      put(mb.mallId, {
        mallName: mb.mallName || cur?.mallName || null,
        managedType: mb.managedType ?? null,
        inSession: true,
        accountId: cur?.accountId ?? acc?.id ?? null,
        accountName: cur?.accountName ?? acc?.account ?? session.accountId ?? null,
      });
    }
  }

  // 一个店铺最多一条代理（assign 时会解绑旧的）：正常的优先，其次才是过期/停用的
  const byMall = new Map();
  for (const p of proxyList) {
    if (!p.assignedMallId) continue;
    const key = String(p.assignedMallId);
    const prev = byMall.get(key);
    if (!prev || (prev.status !== 'normal' && p.status === 'normal')) byMall.set(key, p);
  }
  for (const [key, p] of byMall) {
    if (!map.has(key)) continue; // 只给「已经列出来的店铺」贴 IP，不凭空造卡片
    put(key, { ip: `${p.protocol}://${p.host}:${p.port}`, ipStatus: p.status ?? null });
  }

  const list = [...map.values()];
  const active = activeMallId != null ? String(activeMallId) : null;
  for (const s of list) s.active = !!active && s.mallId === active;
  // 当前店铺置顶，其次在会话里的，再按店铺 ID —— 顺序稳定，翻页不会跳
  return list.sort((x, y) => (Number(y.active) - Number(x.active))
    || (Number(y.inSession) - Number(x.inSession))
    || x.mallId.localeCompare(y.mallId));
}

/**
 * 拉取 + 合并。会话失败**不能让整页做空**：绑定关系还在，卡片照列。
 * @returns {Promise<{ shops: object[], accounts: object[], activeMallId: string|null, sessionError: string, accountsError: string }>}
 */
export async function loadShops() {
  const [sess, accs, prox, m] = await Promise.allSettled([
    fetchSession(),
    listAccounts({ page: 1, size: 200 }),
    listProxies({ page: 1, size: 200 }),
    accountMeta(),
  ]);

  const sessionRaw = sess.status === 'fulfilled' ? sess.value : null;
  const sessionError = sess.status === 'rejected'
    ? (sess.reason?.message ?? '会话接口不可用')
    : String(sessionRaw?.error ?? '');
  const session = sessionRaw && !sessionRaw.error ? sessionRaw : null;

  const accList = accs.status === 'fulfilled' ? (accs.value?.records ?? []) : [];
  const accountsError = accs.status === 'rejected'
    ? (accs.reason?.message ?? '账号/店铺绑定读取失败') : '';
  const proxyList = prox.status === 'fulfilled' ? (prox.value?.records ?? []) : [];
  const activeMallId = m.status === 'fulfilled' && m.value?.activeMallId != null
    ? String(m.value.activeMallId) : null;

  return {
    shops: mergeShops({ session, accList, proxyList, activeMallId }),
    accounts: accList,
    activeMallId,
    sessionError,
    accountsError,
  };
}
