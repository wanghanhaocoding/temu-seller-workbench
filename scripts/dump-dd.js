(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 先点开
  const el = document.querySelector('.ST_outerWrapper_5-125-0');
  if (el) {
    const rc = el.getBoundingClientRect();
    const fire = (t) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: rc.x + rc.width / 2, clientY: rc.y + rc.height / 2 }));
    fire('mousedown'); fire('mouseup'); fire('click');
  }
  await sleep(2500);

  // dump 所有可见的、位于页面下方的新面板
  const panels = [...document.querySelectorAll('div')]
    .filter((e) => {
      const r = e.getBoundingClientRect();
      const cls = String(e.className || '');
      return r.height > 60 && r.width > 150 && /DRP|Pnl|Panel|panel|dropdown|Dropdown/.test(cls);
    })
    .map((e) => ({
      cls: String(e.className).slice(0, 55),
      w: Math.round(e.getBoundingClientRect().width),
      h: Math.round(e.getBoundingClientRect().height),
      text: (e.innerText || '').slice(0, 200),
    }))
    .slice(0, 6);

  return JSON.stringify(panels, null, 1);
})()
