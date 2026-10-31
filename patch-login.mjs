import fs from 'node:fs';
let s = fs.readFileSync('auto-login.mjs', 'utf8');

// 在最后的成功提示前加关闭浏览器
const anchor = "log(`\n✅ 全部完成`);";
if (!s.includes(anchor)) { console.log('未找到锚点'); process.exit(1); }

s = s.replace(anchor, `// 关闭浏览器（登录已完成，不需要保持）
const closeBrowser = process.argv.includes('--keep-open') ? false : true;
if (closeBrowser) {
  try {
    const tabs = await (await fetch(\`http://127.0.0.1:\${PORT}/json/list\`)).json();
    // 关闭所有页面即可让浏览器退出
    for (const t of tabs) {
      if (t.type === 'page') {
        await fetch(\`http://127.0.0.1:\${PORT}/json/close/\${t.id}\`, { method: 'PUT' }).catch(() => {});
      }
    }
    log('\n  浏览器已关闭（加 --keep-open 可保留）');
  } catch {}
}

${anchor}`);

fs.writeFileSync('auto-login.mjs', s);
console.log('已加入浏览器自动关闭');
