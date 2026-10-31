(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { steps: [] };
  out.url = location.href;
  out.bodyLen = document.body.innerText.length;

  // 找规格相关
  const specEls = [...document.querySelectorAll('*')]
    .filter((e) => {
      const t = (e.innerText || '').trim();
      const rc = e.getBoundingClientRect();
      return rc.width > 0 && rc.height > 0 && t.length < 26 && /父规格|主销售|销售规格/.test(t) && e.children.length <= 2;
    })
    .map((e) => ({ t: (e.innerText || '').trim(), y: Math.round(e.getBoundingClientRect().y) }))
    .filter((x, i, a) => a.findIndex((y) => y.t === x.t) === i)
    .slice(0, 10);
  out.specElements = specEls;

  const body = document.body.innerText;
  const i = body.indexOf('商品规格');
  out.specSection = i >= 0 ? body.slice(i, i + 400) : '(未找到规格区)';
  return JSON.stringify(out, null, 1);
})()
