/**
 * popup.js —— 扩展弹窗：展示当前状态（已就绪 / 已采集 / 最近一次结果+模式）+ 打开采集箱按钮。
 * 纯展示，不直连后端。MV3 CSP 禁内联脚本，故由 <script src> 引入本文件。
 * 打开采集箱不会激活/抢焦点（见 background.js 的“不跳转/不抢焦点”硬约束）。
 *
 * 也展示：① 本扩展的固定 ID（= chrome.runtime.id，由 manifest 的 `key` 决定）；
 *        ② 采集模式（直连本机后端 / 回退本机页转交），以及为什么只放行了这两个来源。
 */
const KEY_PENDING = 'pendingCollect';
const KEY_LAST = 'lastCollectResult';

function fmtTime(ts) {
  if (!ts) return '-';
  try { return new Date(ts).toLocaleString(); } catch { return String(ts); }
}

function modeText(mode) {
  if (mode === 'direct') return '直连本机后端（127.0.0.1:8787）';
  if (mode === 'page') return '经本机采集页（回退，localhost:5173）';
  return '未采集过';
}

// popup.html 不在本次改动范围内，动态补一行“扩展 ID + 说明”，无需改 html。
function ensureExtIdLine() {
  let el = document.getElementById('extid');
  if (!el) {
    el = document.createElement('div');
    el.id = 'extid';
    el.className = 'hint';
    el.style.wordBreak = 'break-all';
    const anchor = document.querySelector('.hint');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor.nextSibling);
    else document.body.appendChild(el);
  }
  const id = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) ? chrome.runtime.id : '(未知)';
  el.textContent = '扩展 ID：' + id
    + '\n本扩展只被允许访问 127.0.0.1:8787 / localhost:8787（host_permissions）与 chrome-extension://'
    + id + '（后端 CORS 白名单里的唯一扩展来源）。';
  return el;
}

function render(pending, last) {
  const statusEl = document.getElementById('status');
  const lastEl = document.getElementById('last');

  if (pending && pending.goodsId) {
    statusEl.dataset.kind = 'pending';
    statusEl.textContent = '已采集：goodsId ' + pending.goodsId + '（不跳转/不抢焦点）';
  } else {
    statusEl.dataset.kind = 'ready';
    statusEl.textContent = '已就绪：在 Temu 商品页点「采集到我的采集箱」（直连本机后端，就地出结果，不跳转/不抢焦点）';
  }

  lastEl.textContent = last && last.goodsId
    ? '最近一次：goodsId ' + last.goodsId
      + '\n时间 ' + fmtTime(last.stashedAt)
      + '\n模式 ' + modeText(last.mode)
      + '\n来源 ' + (last.readFrom || '-') + (last.waitedMs != null ? '（等待 ' + last.waitedMs + 'ms）' : '')
    : '最近一次：无';

  ensureExtIdLine();
}

chrome.storage.local.get([KEY_PENDING, KEY_LAST], (data) => {
  if (chrome.runtime.lastError) {
    document.getElementById('status').textContent = '读取状态失败：' + chrome.runtime.lastError.message;
    return;
  }
  render(data && data[KEY_PENDING], data && data[KEY_LAST]);
});

// 「打开我的采集箱」：确保采集箱页已打开。已打开则复用（**不激活/不抢焦点**），未打开则
// 后台新建（active:false）—— 与后台主动投递一致，服从“不跳转/不抢焦点”硬约束。
document.getElementById('open').addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'openCollectBox' }, () => {
    void chrome.runtime.lastError;
    window.close();
  });
});
