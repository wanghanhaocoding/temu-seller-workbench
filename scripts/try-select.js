(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SEL = '[class*=DRP_],[class*=dropdown],[class*=Dropdown],[role=listbox],[class*=option]';
  const visible = () => [...document.querySelectorAll(SEL)].filter((e) => e.getBoundingClientRect().height > 0);
  const results = [];

  for (const cls of ['ST_outerWrapper_5-125-0', 'ST_head_5-125-0', 'ST_selectValueMultiple_5-125-0']) {
    const el = document.querySelector('.' + cls);
    if (!el) { results.push({ cls, found: false }); continue; }
    const rc = el.getBoundingClientRect();
    const fire = (t) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: rc.x + rc.width / 2, clientY: rc.y + rc.height / 2 }));
    fire('mousedown'); fire('mouseup'); fire('click');
    await sleep(2200);
    const list = visible();
    results.push({ cls, popups: list.length });
    if (list.length) {
      return JSON.stringify({
        results,
        opened: String(list[0].className).slice(0, 60),
        content: (list[0].innerText || '').slice(0, 400),
      }, null, 1);
    }
  }
  return JSON.stringify({ results, opened: null }, null, 1);
})()
