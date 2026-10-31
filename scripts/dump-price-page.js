(() => {
  const out = { url: location.href };
  // 页面主体文本（排除侧边栏）
  const main = document.querySelector('[class*=content],[class*=Content],main') || document.body;
  out.mainText = (main.innerText || '').slice(0, 900);
  // 标签页候选（Temu 的 tab 组件）
  out.tabs = [...document.querySelectorAll('[class*=tab],[class*=Tab]')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 30 && r.height > 20 && r.height < 70; })
    .map((e) => ({ t: (e.innerText || '').trim().slice(0, 20), cls: String(e.className).slice(0, 45), y: Math.round(e.getBoundingClientRect().y) }))
    .filter((x) => x.t)
    .slice(0, 12);
  return JSON.stringify(out, null, 1);
})()
