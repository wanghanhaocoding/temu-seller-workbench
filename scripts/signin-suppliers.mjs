// 供应商模型每日签到
//
// 覆盖：
//   - 果办 OfficeAce（华为云）：POST {SUB}/v1/subscription/bonus/claim，每日签到 100 积分
//   - 码道 CodeArts（华为云）：每日「每日领取」（/v1/ops/claim → /confirm）
//   - QuWork：每日签到（/api/user/daily-reward/status → /claim）
//
// 复用各插件自己的签到实现（与 magpie 宿主的 auth.checkin 钩子完全同口径），
// 签到前对临期凭据先续期（officeace refresh_token 一次性，续期后必须落盘）。
//
// 不动：Loomy（无签到端点）、QwenWork（上游无签到接口，实测 404）
import fs from "node:fs"
import { pathToFileURL } from "node:url"

const AUTH_FILE = "C:/Users/wanghanhao/.config/magpie/plugin-auth.json"
const CHECKIN_STATE = "C:/Users/wanghanhao/.config/magpie/plugin-checkin.json"
const CODEARTS_LEDGER = "C:/Users/wanghanhao/.config/magpie/codearts-checkins.json"

const OFFICEACE_DIR = "C:/Users/wanghanhao/magpie-plugins/magpie-officeace"
const QUWORK_DIR = "C:/Users/wanghanhao/magpie-plugins/magpie-quwork"

const imp = (p) => import(pathToFileURL(p).href)

const { credentialOf: officeaceCredOf, toStored } = await imp(
  `${OFFICEACE_DIR}/src/credential.mjs`
)
const { refreshOnce, EXPIRY_LEAD_MS } = await imp(`${OFFICEACE_DIR}/src/login.mjs`)
const { checkin: officeaceCheckin } = await imp(`${OFFICEACE_DIR}/src/api.mjs`)
const codearts = await imp(`${OFFICEACE_DIR}/src/codearts/index.mjs`)
const { fetchDailyRewardStatus, claimDailyReward } = await imp(`${QUWORK_DIR}/src/invite.mjs`)
const { PLATFORM_BASE_URL } = await imp(`${QUWORK_DIR}/src/constants.mjs`)

const auth = JSON.parse(fs.readFileSync(AUTH_FILE, "utf8"))

// ---- 落盘：续期后的凭据写回 plugin-auth.json（等价于 magpie 宿主的 save）----
function persistAuth(key, stored) {
  auth[key] = stored
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2) + "\n")
}

const results = []

// ═══ ① 果办 OfficeAce ══════════════════════════════════════════
for (const key of Object.keys(auth).filter((k) => k.startsWith("officeace"))) {
  const record = auth[key]
  const cred = officeaceCredOf(record)
  if (!cred) {
    results.push({ provider: "officeace", key, outcome: "failed", message: "凭据缺失（未登录）" })
    continue
  }
  let use = cred
  const at = Date.parse(cred.expiresAt ?? "")
  if (Number.isFinite(at) && at - Date.now() <= EXPIRY_LEAD_MS && cred.refreshToken) {
    try {
      const next = await refreshOnce(use, (n) => persistAuth(key, toStored(n, record)))
      if (next) use = next
    } catch (e) {
      results.push({ provider: "officeace", key, note: `续期失败（用旧凭据尝试）：${String(e?.message ?? e).slice(0, 120)}` })
    }
  }
  const r = await officeaceCheckin(use)
  results.push({ provider: "officeace", key, ...r })
}

// ═══ ② 码道 CodeArts ═══════════════════════════════════════════
for (const key of Object.keys(auth).filter((k) => k.startsWith("codearts"))) {
  const record = auth[key]
  let cred = codearts._internal.credentialOf(record)
  if (!cred?.access_key_id) {
    results.push({ provider: "codearts", key, outcome: "failed", message: "not signed in" })
    continue
  }
  // 先续期：码道 STS 过期时签到会 401/400
  try {
    const renewed = await codearts._internal.refreshCredential(cred, fetch)
    if (renewed?.access_key_id) {
      cred = renewed
      record.access = JSON.stringify(renewed)
      record.refresh = renewed.refresh_token ?? record.refresh
      persistAuth(key, record)
      results.push({ provider: "codearts", key, note: "凭据已续期" })
    }
  } catch (e) {
    results.push({ provider: "codearts", key, note: `续期失败（用旧凭据尝试）：${String(e?.message ?? e).slice(0, 120)}` })
  }
  try {
    const ledgerKey =
      codearts._internal.accountIdentityOf(cred).id ||
      (await codearts._internal.accountSessionIds(cred)).sessionId
    const left = codearts._internal.readUnconfirmed(CODEARTS_LEDGER, ledgerKey)
    const r = await codearts._internal.dailyCheckin(cred, fetch, { unconfirmed: left })
    if (r.unconfirmed) {
      codearts._internal.recordUnconfirmed(CODEARTS_LEDGER, ledgerKey, r.unconfirmed)
    } else if (left && r.outcome !== "failed") {
      codearts._internal.recordUnconfirmed(CODEARTS_LEDGER, ledgerKey, null)
    }
    if (r.outcome === "claimed" && r.grant) {
      codearts._internal.recordGrant(CODEARTS_LEDGER, ledgerKey, r.grant)
    }
    results.push({ provider: "codearts", key, ...r })
  } catch (e) {
    results.push({ provider: "codearts", key, outcome: "failed", message: String(e?.message ?? e).slice(0, 300) })
  }
}

// ═══ ③ QuWork ═════════════════════════════════════════════════
for (const key of Object.keys(auth).filter((k) => k.startsWith("quwork"))) {
  const record = auth[key]
  const token = String(record.token ?? record.refresh ?? "").trim()
  if (!token) {
    results.push({ provider: "quwork", key, outcome: "ineligible", message: "只有模型 token，没有平台 token" })
    continue
  }
  try {
    const status = await fetchDailyRewardStatus({ platformBaseUrl: PLATFORM_BASE_URL, token })
    if (status.ok && status.claimed) {
      const streak = Number(status.consecutiveDays) || 0
      results.push({ provider: "quwork", key, outcome: "done", message: `今天已经签过了（连续 ${streak} 天）` })
      continue
    }
    if (status.ok && status.wechatRequired) {
      results.push({ provider: "quwork", key, outcome: "ineligible", message: "该账号签到需要先绑定微信" })
      continue
    }
    const r = await claimDailyReward({ platformBaseUrl: PLATFORM_BASE_URL, token })
    if (!r.ok) {
      const said = String(r.message ?? "")
      if (/已(经)?(签|领取)|今日已|already|claimed|repeated|重复/i.test(said)) {
        results.push({ provider: "quwork", key, outcome: "done", message: `今天已经签过了：${said}` })
      } else if (/wechat|微信|bind_required/i.test(said)) {
        results.push({ provider: "quwork", key, outcome: "ineligible", message: `需要先绑定微信：${said}` })
      } else {
        results.push({ provider: "quwork", key, outcome: "failed", message: said || "签到被上游拒绝" })
      }
      continue
    }
    const granted = Number(r.granted) || 0
    const streak = Number(r.consecutiveDays) || 0
    results.push({
      provider: "quwork", key, outcome: "claimed", credit: granted,
      message: `签到成功 +${granted} 积分（连续 ${streak} 天）`,
    })
  } catch (e) {
    results.push({ provider: "quwork", key, outcome: "failed", message: String(e?.message ?? e).slice(0, 300) })
  }
}

// ---- 汇总 ----
const ok = results.filter((r) => r.outcome === "claimed" || r.outcome === "done")
const failed = results.filter((r) => r.outcome === "failed")
const ineligible = results.filter((r) => r.outcome === "ineligible")

console.log("═══ 供应商模型签到结果 ═══")
for (const r of results) {
  const tag = { claimed: "✅ 已签到", done: "✅ 已签过", ineligible: "⚠️ 无资格", failed: "❌ 失败" }[r.outcome] ?? "❓"
  const note = r.note ? ` [${r.note}]` : ""
  console.log(`${tag}  ${r.provider}  ${r.key}${note}  ${r.message ?? ""}`)
}
console.log(`\n合计 ${results.length} 个账号：已签到/已签过 ${ok.length}，失败 ${failed.length}，无资格 ${ineligible.length}`)

// ---- 更新 magpie 的签到记录（plugin-checkin.json）----
try {
  const state = JSON.parse(fs.readFileSync(CHECKIN_STATE, "utf8"))
  const now = new Date().toISOString()
  for (const r of results) {
    if (r.outcome === undefined) continue
    state[`${r.provider}|${r.key}`] = {
      day: codearts._internal.beijingDay(),
      at: now,
      outcome: r.outcome,
      msg: r.message ?? "",
    }
  }
  fs.writeFileSync(CHECKIN_STATE, JSON.stringify(state, null, 2) + "\n")
  console.log(`\n签到记录已更新：${CHECKIN_STATE}`)
} catch (e) {
  console.log(`\n签到记录更新跳过：${String(e?.message ?? e).slice(0, 120)}`)
}

// 有失败时以非零退出码提示
if (failed.length > 0) process.exitCode = 1
