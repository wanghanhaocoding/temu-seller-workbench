(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};

  const openAndRead = async (idx, label) => {
    const sels = [...document.querySelectorAll('.ST_outerWrapper_5-125-0')];
    const el = sels[idx];
    if (!el) return { label, error: 'not found' };
    const rc = el.getBoundingClientRect();
    const fire = (t) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: rc.x + 30, clientY: rc.y + 14 }));
    fire('mousedown'); fire('mouseup'); fire('click');
    await sleep(2200);
    const panel = document.querySelector('.ST_dropdownPanel_5-125-0');
    const text = panel ? (panel.innerText || '').trim().slice(0, 200) : '(无面板)';
    // 关闭
    fire('mousedown'); fire('mouseup'); fire('click');
    await sleep(800);
    return { label, text, empty: /无结果|暂无/.test(text) };
  };

  out.site = await openAndRead(0, '站点');
  out.warehouse = await openAndRead(1, '发货仓');
  out.pageText = document.body.innerText.slice(0, 400);
  return JSON.stringify(out, null, 1);
})()
