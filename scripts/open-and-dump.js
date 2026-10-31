(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SEL = '[class*=DRP],[class*=dropdown],[class*=Dropdown],[role=listbox],[class*=option],[class*=Pnl],[class*=panel],[class*=Schema]';

  const dump = (tag) => [...document.querySelectorAll(SEL)]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.height > 20 && r.width > 60; })
    .map((e) => ({
      tag,
      cls: String(e.className).slice(0, 55),
      w: Math.round(e.getBoundingClientRect().width),
      h: Math.round(e.getBoundingClientRect().height),
      y: Math.round(e.getBoundingClientRect().y),
      text: (e.innerText || '').slice(0, 200),
    }));

  const before = dump('before');

  const el = document.querySelector('.ST_outerWrapper_5-125-0');
  if (!el) return JSON.stringify({ error: 'no select' });
  const rc = el.getBoundingClientRect();
  const fire = (t) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: rc.x + 30, clientY: rc.y + 14 }));
  fire('mousedown'); fire('mouseup'); fire('click');
  await sleep(2500);

  const after = dump('after');
  const added = after.filter((a) => !before.some((b) => b.cls === a.cls));

  return JSON.stringify({ beforeCount: before.length, afterCount: after.length, added: added.slice(0, 8) }, null, 1);
})()
