(async () => {
  const out = [];
  // 找所有 ST_ 前缀元素（Temu 的 Select 组件）
  [...document.querySelectorAll('[class*=ST_]')].forEach((e) => {
    const rc = e.getBoundingClientRect();
    if (rc.width < 20) return;
    out.push({
      cls: String(e.className).slice(0, 60),
      tag: e.tagName,
      w: Math.round(rc.width),
      h: Math.round(rc.height),
      x: Math.round(rc.x),
      y: Math.round(rc.y),
      text: (e.innerText || '').slice(0, 20),
    });
  });

  // 也找 PP_ (Popover) 和 SE_ 相关
  const others = [...document.querySelectorAll('[class*=SE_],[class*=PP_trigger],[class*=trigger]')]
    .map((e) => {
      const rc = e.getBoundingClientRect();
      return { cls: String(e.className).slice(0, 50), w: Math.round(rc.width), y: Math.round(rc.y) };
    })
    .filter((x) => x.w > 20)
    .slice(0, 10);

  return JSON.stringify({ stElements: out.slice(0, 15), triggers: others }, null, 1);
})()
