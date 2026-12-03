// 把 magpie 网关上可用的供应商模型同步进 pi 的 models.json（magpie provider）
// 元数据来源：
//   context/output/images —— magpie providers-state.json（供应商目录声明）
//   efforts（推理档位）   —— `magpie model efforts <model>` 的权威输出
//                             （"no reasoning levels known" → 只映射 off，同 loomy/spark-x2.6 惯例）
// 风格对齐：models.json 里已有的 loomy 条目
import fs from "node:fs"

const MODELS = "C:/Users/wanghanhao/.pi/agent/models.json"
const STATE = "D:/DevCache/.cache/magpie/providers-state.json"

const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"]
const effortMap = (efforts) => {
  const map = { off: null }
  for (const l of LEVELS) map[l] = efforts.includes(l) ? l : null
  return map
}

// `magpie model efforts <model>` 实测输出（2026-11-24）
const EFFORTS = {
  "officeace/deepseek-v4.1-flash": ["low", "high", "max"],
  "officeace/glm-5.3": ["low", "high", "max"],
  "officeace/glm-5.2": ["high", "max"],
  "officeace/openpangu-2.1-pro": [],
  "officeace/kimi-k3.1-pro-highspeed": ["low", "high", "max"],
  "officeace/kimi-k3": ["low", "high", "max"],
  "officeace/glm-5.3-flash": ["low", "high", "max"],
  "officeace/deepseek-v4-flash-0731": ["low", "high", "max"],
  // qwenwork 全部：has no reasoning levels known
  "qwenwork/flash": [], "qwenwork/pro": [], "qwenwork/qwen4-max": [],
  "qwenwork/qwen3.8-max-preview": [], "qwenwork/qwen3.8-flash": [],
  "qwenwork/glm-5.4": [], "qwenwork/ling-3.1-flash": [],
  "qwenwork/deepseek-flash": [], "qwenwork/deepseek-v4-pro": [],
  "qwenwork/glm-5.3": [], "qwenwork/glm-5.3-flash": [],
  "qwenwork/kimi-k3.1-pro": [], "qwenwork/minimax-m3.1-flash": [], "qwenwork/step-5-preview": [],
  // codearts 全部：has no reasoning levels known
  "codearts/openpangu-2.0-flash": [], "codearts/openpangu-2.0-pro": [], "codearts/openpangu-2.1-pro": [],
  "codearts/glm-5.3": [], "codearts/glm-5.3-flash": [], "codearts/glm-5.2-sft-harmony": [],
  "codearts/deepseek-v4.1-flash": [], "codearts/kimi-k3": [], "codearts/kimi-k3.1-pro": [], "codearts/speed": [],
  // auto 组：档位来自 `magpie models pi` 显示（组成员推导）
  "auto/deepseek-v4.1-flash": ["low", "high", "max"],
  "auto/glm-5.3-flash": ["low", "high", "max"],
  "auto/qwen3.8-flash": ["low", "medium", "xhigh"],
  "auto/glm-5.2": ["high", "max"],
  "auto/openpangu-2.1-pro": [],
  "auto/glm-5.3": ["low", "high", "max"],
  "auto/kimi-k3": ["low", "high", "max"],
  "auto/kimi-k3.1-pro": [],
}

// quwork：目录登录后从平台 API 动态拉取（缓存无 context/output，用 1M/128K 默认）
// 档位来自 `magpie models pi`；已实测剔除 3 个不可用的（glm-4.7 目录幽灵 404 /
// Doubao-Seed-2.0-Code 端点不通 / MiniMax-H3 价格未配置）及全部图片视频模型
const QUWORK_CHAT = [
  "Doubao-Seed-2.0-pro", "deepseek-flash", "deepseek-v4-flash", "deepseek-v4-pro",
  "glm-5", "glm-5.1", "glm-5.2", "glm-5.3-flash",
  "gpt-5.6-sol", "gpt-5.6-terra", "MiniMax-M2.5",
]
const QUWORK_EFFORTS = {
  "Doubao-Seed-2.0-pro": ["low", "medium", "high"],
  "deepseek-flash": ["low", "high", "max"],
  "deepseek-v4-flash": ["low", "high", "max"],
  "deepseek-v4-pro": ["low", "high", "max"],
  "glm-5": [], "glm-5.1": [],
  "glm-5.2": ["high", "max"],
  "glm-5.3-flash": ["low", "high", "max"],
  "gpt-5.6-sol": ["low", "medium", "high", "xhigh", "max"],
  "gpt-5.6-terra": ["low", "medium", "high", "xhigh", "max"],
  "MiniMax-M2.5": [],
}

const PREFIX = { officeace: "果办", qwenwork: "QwenWork", codearts: "码道", auto: "Auto", quwork: "QuWork" }
const cleanName = (raw) => String(raw || "").split("·")[0].trim()

const state = JSON.parse(fs.readFileSync(STATE, "utf8"))
const byId = new Map()
for (const p of state.providers.providers) {
  for (const m of p.models || []) byId.set(`${p.id}/${m.id}`, { provider: p.id, ...m })
}

// auto 组成员（来自 `magpie groups`）：组条目取成员的 context/output/images 最大值
const autoMembers = {
  "auto/deepseek-v4.1-flash": ["loomy/DeepSeek-V4.1-Flash", "codearts/deepseek-v4.1-flash", "officeace/deepseek-v4.1-flash"],
  "auto/glm-5.3-flash": ["loomy/GLM-5.3-Flash", "codearts/glm-5.3-flash", "officeace/glm-5.3-flash", "qwenwork/glm-5.3-flash"],
  "auto/qwen3.8-flash": ["loomy/qwen3.8-flash", "qwenwork/qwen3.8-flash"],
  "auto/glm-5.2": ["codearts/GLM-5.2", "officeace/glm-5.2"],
  "auto/openpangu-2.1-pro": ["codearts/openpangu-2.1-pro", "officeace/openpangu-2.1-pro"],
  "auto/glm-5.3": ["codearts/glm-5.3", "officeace/glm-5.3", "qwenwork/glm-5.3"],
  "auto/kimi-k3": ["codearts/kimi-k3", "officeace/kimi-k3"],
  "auto/kimi-k3.1-pro": ["codearts/kimi-k3.1-pro", "qwenwork/kimi-k3.1-pro"],
}

// codearts/GLM-5.2：体验版上游无权调用（TM.000010051），不同步
const SKIP = new Set(["codearts/GLM-5.2"])

const wanted = []
for (const p of ["officeace", "qwenwork", "codearts"]) {
  for (const m of state.providers.providers.find((x) => x.id === p).models || []) {
    const id = `${p}/${m.id}`
    if (!SKIP.has(id)) wanted.push(id)
  }
}
wanted.push(...Object.keys(autoMembers))
wanted.push(...QUWORK_CHAT.map((id) => `quwork/${id}`))

const entries = []
for (const id of wanted) {
  let ctx, out, images, name
  if (id.startsWith("quwork/")) {
    const modelId = id.split("/")[1]
    ctx = 1048576
    out = 131072
    images = false
    name = modelId
    entries.push({ id, name: `QuWork ${name}`, contextWindow: ctx, maxTokens: out,
      input: ["text"], reasoning: true,
      thinkingLevelMap: effortMap(QUWORK_EFFORTS[modelId] || []) })
    continue
  }
  if (id.startsWith("auto/")) {
    const members = autoMembers[id].map((m) => byId.get(m)).filter(Boolean)
    if (!members.length) { console.error("skip", id); continue }
    ctx = Math.max(...members.map((m) => m.context || 0)) || 1048576
    out = Math.max(...members.map((m) => m.output || 0)) || 131072
    images = members.some((m) => m.images)
    name = id.split("/")[1]
  } else {
    const src = byId.get(id)
    if (!src) { console.error("skip", id); continue }
    ctx = src.context || 1048576
    out = src.output || 131072
    images = !!src.images
    name = cleanName(src.name) || id.split("/")[1]
  }
  entries.push({
    id,
    name: `${PREFIX[id.split("/")[0]]} ${name}`,
    contextWindow: ctx,
    maxTokens: out,
    input: images ? ["text", "image"] : ["text"],
    reasoning: true,
    thinkingLevelMap: effortMap(EFFORTS[id] || []),
  })
}

const doc = JSON.parse(fs.readFileSync(MODELS, "utf8"))
const existing = new Set((doc.providers.magpie.models || []).map((m) => m.id))
const fresh = entries.filter((e) => !existing.has(e.id))
doc.providers.magpie.models.push(...fresh)
fs.writeFileSync(MODELS, JSON.stringify(doc, null, 2) + "\n")
console.log(`added ${fresh.length}; magpie provider now has ${doc.providers.magpie.models.length} models`)
for (const e of fresh) console.log(" +", e.id, "|", e.name, "| ctx", e.contextWindow, "| out", e.maxTokens, "| img", e.input.length > 1)
