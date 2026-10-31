(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__cap = window.__cap || [];

  const tabs = [...document.querySelectorAll('[class*=TAB_tabItem]')];
  const out = { clicked: [], calls: [] };

  for (const el of tabs) {
    const label = (el.innerText || '').trim();
    if (!/成功|失败|全部/.test(label)) continue;
    el.click();
    await sleep(3500);
    out.clicked.push(label);
    const last = window.__cap[window.__cap.length - 1];
    if (last) out.calls.push({ tab: label, url: last.url, b: last.b, resp: String(last.r || '').slice(0, 300) });
  }
  return JSON.stringify(out, null, 1);
})()
