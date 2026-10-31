(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { attempts: [] };

  const wrapper = document.querySelector('[class*=autosizeWrapper]');
  if (!wrapper) return JSON.stringify({ error: 'no wrapper' });

  const input = wrapper.querySelector('input');
  const rc = wrapper.getBoundingClientRect();
  out.info = {
    wrapperCls: String(wrapper.className),
    inputCls: input ? String(input.className) : null,
    inputDisabled: input ? input.disabled : null,
    inputReadOnly: input ? input.readOnly : null,
    rect: { x: Math.round(rc.x), y: Math.round(rc.y), w: Math.round(rc.width), h: Math.round(rc.height) },
  };

  const fire = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: rc.x + 5, clientY: rc.y + 5 }));

  // 尝试 1: 完整鼠标序列
  fire(wrapper, 'mousedown');
  fire(wrapper, 'mouseup');
  fire(wrapper, 'click');
  await sleep(1500);
  let popups = document.querySelectorAll('[class*=dropdown],[class*=Dropdown],[class*=popper],[class*=option],[role=listbox]').length;
  out.attempts.push({ name: '完整序列', popups });

  if (!popups) {
    // 尝试 2: 点 input
    if (input) { input.focus(); fire(input, 'mousedown'); fire(input, 'click'); }
    await sleep(1500);
    popups = document.querySelectorAll('[class*=dropdown],[class*=Dropdown],[class*=popper],[class*=option],[role=listbox]').length;
    out.attempts.push({ name: '点 input', popups });
  }

  if (!popups) {
    // 尝试 3: 找父级链上所有元素点击
    let p = wrapper;
    for (let i = 0; i < 4 && p; i++) {
      fire(p, 'mousedown');
      p = p.parentElement;
    }
    await sleep(1500);
    popups = document.querySelectorAll('[class*=dropdown],[class*=Dropdown],[class*=popper],[class*=option],[role=listbox]').length;
    out.attempts.push({ name: '父级链', popups });
  }

  // dump 当前可见的下拉内容
  const visible = [...document.querySelectorAll('*')]
    .filter((e) => {
      const r = e.getBoundingClientRect();
      const cls = String(e.className || '');
      return r.width > 80 && r.height > 30 && /drop|pop|option|menu|list/i.test(cls);
    })
    .map((e) => ({ cls: String(e.className).slice(0, 50), text: (e.innerText || '').slice(0, 120) }))
    .slice(0, 5);
  out.visiblePopups = visible;

  return JSON.stringify(out, null, 1);
})()
