(async () => {
  // 已在 /goods/list 页面时执行
  const links = [...document.querySelectorAll('a,button,span,div')]
    .filter((e) => {
      const t = (e.innerText || '').trim();
      const rc = e.getBoundingClientRect();
      return rc.width > 20 && rc.height > 10 && t.length < 12 && /库存|stock/i.test(t);
    })
    .map((e) => ({ t: (e.innerText || '').trim(), tag: e.tagName, cls: String(e.className).slice(0, 40), y: Math.round(e.getBoundingClientRect().y) }))
    .slice(0, 15);
  return JSON.stringify({ url: location.href, found: links, bodyLen: document.body.innerText.length }, null, 1);
})()
