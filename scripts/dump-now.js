(() => {
  const SEL = '[class*=DRP_],[class*=dropdown],[class*=Dropdown],[role=listbox],[class*=option],[class*=Pnl],[class*=panel]';
  const vis = [...document.querySelectorAll(SEL)].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.height > 0 && r.width > 50;
  }).map((e) => ({
    cls: String(e.className).slice(0, 60),
    w: Math.round(e.getBoundingClientRect().width),
    h: Math.round(e.getBoundingClientRect().height),
    y: Math.round(e.getBoundingClientRect().y),
    text: (e.innerText || '').slice(0, 250),
  }));
  return JSON.stringify({ url: location.href, count: vis.length, items: vis.slice(0, 8) }, null, 1);
})()
