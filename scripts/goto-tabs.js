(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { tabs: [], calls: [] };

  // 找标签页
  const tabs = [...document.querySelectorAll('*')].filter((e) => {
    const t = (e.innerText || '').trim();
    const rc = e.getBoundingClientRect();
    return rc.width > 0 && rc.height > 0 && e.children.length <= 2 && /^[^\n]{2,12}$/.test(t) && /待|已|核价|调价|处理|全部|商品/.test(t);
  }).map((e) => (e.innerText || '').trim());
  out.tabs = [...new Set(tabs)].slice(0, 15);

  // 依次点击标签，记录请求
  const clickables = [...document.querySelectorAll('div')].filter((e) => {
    const t = (e.innerText || '').trim();
    const rc = e.getBoundingClientRect();
    return rc.width > 30 && rc.height > 20 && rc.height < 60 && t.length < 14 && /^[^\n]{2,12}$/.test(t) && /待核价|已核价|核价中|待处理|全部|调价/.test(t);
  });
  for (const el of clickables.slice(0, 4)) {
    const label = (el.innerText || '').trim();
    el.click();
    await sleep(3000);
    out.tabs.push('clicked:' + label);
  }
  out.calls = (window.__cap || []).slice(-10);
  out.finalUrl = location.href;
  return JSON.stringify(out, null, 1);
})()
