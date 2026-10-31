(async () => {
  const js = [...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('.js')))];
  const found = new Set();
  for (const u of js) {
    try {
      const t = await (await fetch(u)).text();
      const re = /["'`](\/[a-zA-Z0-9_\-]{3,120})["'`]/g;
      let m;
      while ((m = re.exec(t))) {
        if (/PriceComparing|price.*[Cc]ompar|nuclear/i.test(m[1])) found.add(m[1]);
      }
    } catch {}
  }
  return JSON.stringify({ jsCount: js.length, apis: [...found].sort() }, null, 1);
})()
