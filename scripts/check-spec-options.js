(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  out.url = location.href;

  // 找「父规格」相关元素
  const texts = [...document.querySelectorAll('*')]
    .filter((e) => {
      const t = (e.innerText || '').trim();
      const rc = e.getBoundingClientRect();
      return rc.width > 0 && rc.height > 0 && t.length < 30 && /父规格|主销售|销售规格|规格/.test(t) && e.children.length <= 2;
    })
    .map((e) => ({ t: (e.innerText || '').trim(), cls: String(e.className).slice(0, 45), y: Math.round(e.getBoundingClientRect().y) }))
    .filter((x, i, a) => a.findIndex((y) => y.t === x.t) === i)
    .slice(0, 12);
  out.specElements = texts;

  // 整页文本找规格区
  const body = document.body.innerText;
  const i = body.indexOf('商品规格');
  out.specSection = i >= 0 ? body.slice(i, i + 500) : '(未找到商品规格区)';

  return JSON.stringify(out, null, 1);
})()
