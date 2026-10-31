(() => {
  const items = [...document.querySelectorAll('a,div,span')]
    .map((e) => ({ t: (e.innerText || '').trim(), h: e.getAttribute && e.getAttribute('href') }))
    .filter((x) => x.t && x.t.length < 16 && /核价|价格|调价|报价/.test(x.t));
  const uniq = [...new Map(items.map((x) => [x.t + '|' + (x.h || ''), x])).values()];
  return JSON.stringify({ url: location.href, found: uniq.slice(0, 20) }, null, 1);
})()
