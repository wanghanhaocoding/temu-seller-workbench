/**
 * content-localhost.js —— 只在本机前端（localhost:5173 / 127.0.0.1:5173）运行的内容脚本。
 *
 * 职责：把扩展后台投递过来的采集原始数据交给采集页，并把采集页的真实结果回送给后台。
 *   ① 接收后台 {type:'deliverCollect', payload}（采集箱页**已打开**时零跳转直达）→
 *      window.postMessage({source:'temu-collect', payload}, location.origin) 交给采集页；
 *   ② 兜底：从 chrome.storage.local['pendingCollect'] 读出（读完即清）→ 同上 postMessage
 *      （后台**首次后台新建**采集箱页时用：页刚打开，没有 deliverCollect 消息）；
 *   ③ 监听采集页回传的 {source:'temu-collect-result'}（校验 source/origin）→
 *      chrome.runtime.sendMessage({type:'collectResult', ok, count, error}) 交给后台，
 *      由后台转回发起采集的 Temu 标签，让用户**在原商品页**看到真实结果。
 *
 * 采集页（src/views/collect/index.vue）拿到原始数据后调 POST /api/collect/import-raw ——
 *   令牌由前端持有，扩展全程不接触令牌、不直连 8787（保持现有安全边界）。
 *
 * 触发时机：① 页面加载时；② storage.onChanged（本页已开着，后台刚写入）；③ 页面 load 事件兜底。
 */
(() => {
  const KEY = 'pendingCollect';

  // 已处理的采集 nonce：storage 路径与 deliverCollect 消息路径可能都触发，按 nonce 去重防重复导入
  const seen = new Set();

  function deliver(payload) {
    if (!payload) return;
    const id = payload.nonce || (payload.goodsId + '@' + payload.stashedAt);
    if (id && seen.has(id)) return;
    try {
      window.postMessage({ source: 'temu-collect', payload }, location.origin);
      if (id) seen.add(id);
    } catch {
      // postMessage 失败（极端情况）时把 payload 放回，下一次仍可重试
      chrome.storage.local.set({ [KEY]: payload });
    }
  }

  function deliverFromStorage() {
    chrome.storage.local.get(KEY, (data) => {
      if (chrome.runtime.lastError) return;
      const payload = data && data[KEY];
      if (!payload) return;
      // 读完即清，避免重复导入
      chrome.storage.local.remove(KEY, () => deliver(payload));
    });
  }

  // ① 后台投递直达（采集箱页已打开 → 零跳转）
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'deliverCollect' && msg.payload) {
      deliver(msg.payload);
      sendResponse({ ok: true });
      return true;
    }
    return undefined;
  });

  // ③ 采集页真实结果 → 回送后台（仅接受本页自己 postMessage 的消息，防第三方注入）
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== 'temu-collect-result') return;
    chrome.runtime.sendMessage(
      { type: 'collectResult', ok: !!data.ok, count: Number(data.count) || 0, error: data.error || '' },
      () => { void chrome.runtime.lastError; },
    );
  });

  deliverFromStorage();
  window.addEventListener('load', deliverFromStorage);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY] && changes[KEY].newValue) deliverFromStorage();
  });
})();
