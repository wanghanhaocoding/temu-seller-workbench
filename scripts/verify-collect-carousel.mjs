/**
 * 采集箱「轮播图编辑」验证套件（server/collect-carousel.mjs + 4 条路由 + 发布链补 token）
 *
 * 为什么需要它：这条链是本仓唯一会**改 detail_json 里的东西**的写入口（别处都走行级列白名单）。
 * 它一旦漂了，现象是「面板看着改好了，发布出去的草稿还是旧图」—— 极难定位。故锁三类不变量：
 *   ① 存储与鉴权口径：扩展名白名单 / 路径穿越 / 字节上限 / 落盘名由服务端生成 /
 *      图片路由仍要 X-API-Token（**没有**开免鉴权旁路）。
 *   ② 写回语义：只动 carousel.bannerList + 三个自述键；**留底只在第一次写**；envelope 其余键一字不改；
 *      顺序原样落库（第一张 = 平台主图位）。
 *   ③ 拒绝路径：空列表 / 超上限 / 非 http(s) / 非数组 / 商品不存在 / 无详情 —— 一律显式 4xx。
 *
 * 手法与 scripts/verify-security-boundary.mjs 同源：**起一个隔离实例**（独立端口 + TEMU_DB_PATH
 * 指向临时库），全程不碰真实库、不占 8787。上传的图落在真实 data/collect-images/（该目录没有
 * env 覆盖），所以按上传应答里的文件名**逐个删除**，不留孤儿。
 *
 * 只读 + 不联网 + 零新依赖（只用 node:fs / node:os / node:path / node:crypto / node:child_process）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { localAuthHeaders } from '../server/temu-material.mjs';

const ROOT = process.cwd();
const PROBE_PORT = 8798; // 刻意不用 8787：不与在跑的正式实例抢端口
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'collect-carousel.json');
const IMAGES_DIR = path.join(ROOT, 'data', 'collect-images');
const TEST_ID = '990000000000901';
const NO_DETAIL_ID = '990000000000902';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

const checks = [];
const check = (name, actual, expected) => {
  checks.push({ name, actual, expected, ok: JSON.stringify(actual) === JSON.stringify(expected) });
};
/** 谓词型断言（期望值是「必须成立」的布尔，不是可打印的常量） */
const checkTrue = (name, ok, note) => {
  checks.push({ name, actual: ok ? 'ok' : `不成立${note ? '(' + note + ')' : ''}`, expected: 'ok', ok: !!ok });
};
const fmt = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ORIGINAL = [
  { url: 'https://img.kwcdn.com/product/open/orig-a.jpeg', type: 1 },
  { url: 'https://img.kwcdn.com/product/open/orig-b.jpeg', type: 1 },
  { url: 'https://img.kwcdn.com/product/open/orig-c.jpeg', type: 1 },
];

const uploaded = [];

async function main() {
  // ── 隔离库（verify-all 会传 TEMU_DB_PATH；单独跑就自建一个）────────────
  const usingInherited = !!process.env.TEMU_DB_PATH;
  const dbPath = usingInherited
    ? path.resolve(process.env.TEMU_DB_PATH)
    : path.join(os.tmpdir(), `temu-carousel-verify-${process.pid}`, 'temu.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const child = spawn(process.execPath, ['server/api-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PROBE_PORT), TEMU_DB_PATH: dbPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childErr = '';
  child.stderr.on('data', (d) => { childErr += d.toString('utf8'); });

  const base = `http://127.0.0.1:${PROBE_PORT}`;
  let token = '';
  try {
    // ── 等就绪 ──────────────────────────────────────────────────
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`${base}/api/handshake`);
        if (r.ok) { token = (await r.json()).token; break; }
      } catch { /* 还没起来 */ }
      await sleep(250);
    }
    checkTrue('probe.ready', !!token, childErr.slice(-160));
    if (!token) throw new Error('隔离实例未就绪：' + (childErr.slice(-200) || '(无 stderr)'));

    const H = { 'X-API-Token': token };
    const jget = async (p, headers = H) => {
      const r = await fetch(base + p, { headers });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const jpost = async (p, body) => {
      const r = await fetch(base + p, {
        method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };

    // ── 造临时行（只写隔离库）────────────────────────────────────
    const db = new Database(dbPath);
    db.pragma('busy_timeout = 8000');
    const now = new Date().toISOString();
    db.prepare('DELETE FROM collected_goods WHERE goods_id IN (?,?)').run(TEST_ID, NO_DETAIL_ID);
    db.prepare('INSERT INTO collected_goods (goods_id, title, first_seen, last_seen, detail_json, image) VALUES (?,?,?,?,?,?)')
      .run(TEST_ID, '【验证】轮播图临时行', now, now, JSON.stringify({
        goodsId: TEST_ID, fetchStatus: 'ok', url: `https://www.temu.com/g-${TEST_ID}.html`,
        identity: { title: '【验证】临时行' }, carousel: { bannerList: ORIGINAL }, _meta: { note: '验证套件造的，勿当真' },
      }), 'https://img.kwcdn.com/product/open/orig-a.jpeg');
    db.prepare('INSERT INTO collected_goods (goods_id, title, first_seen, last_seen, detail_json) VALUES (?,?,?,?,NULL)')
      .run(NO_DETAIL_ID, '【验证】无详情行', now, now);

    const readEnv = () => JSON.parse(
      db.prepare('SELECT detail_json FROM collected_goods WHERE goods_id = ?').get(TEST_ID).detail_json,
    );

    // ── ① 读出口 ────────────────────────────────────────────────
    const r1 = await jget(`/api/collect/goods/${TEST_ID}/carousel`);
    check('read.status', r1.status, 200);
    check('read.bannerCount', r1.body?.bannerList?.length, 3);
    check('read.limit', r1.body?.limit, 10);
    check('read.notEditedYet', [r1.body?.editedAt, r1.body?.collectedCount], [null, null]);

    // ── ② 上传（raw 二进制）─────────────────────────────────────
    const up = await fetch(`${base}/api/collect/carousel-image?name=my-photo.png`, { method: 'POST', headers: H, body: PNG });
    const upBody = await up.json();
    check('upload.status', up.status, 200);
    checkTrue('upload.serverNamed', /^car-[0-9a-z]+-[0-9a-f]{8}\.png$/.test(upBody.name ?? ''), upBody.name);
    checkTrue('upload.localUrl', /^http:\/\/127\.0\.0\.1:8798\/api\/collect\/carousel-image\?name=/.test(upBody.url ?? ''), upBody.url);
    if (upBody.name) uploaded.push(upBody.name);

    // ── ③ 图片下发 + 鉴权边界（不许为图片开免鉴权旁路）────────────
    const noTok = await fetch(upBody.url);
    check('image.noToken401', noTok.status, 401);
    const withTok = await fetch(upBody.url, { headers: H });
    check('image.withToken200', withTok.status, 200);
    check('image.contentType', withTok.headers.get('content-type'), 'image/png');
    const gotBytes = Buffer.from(await withTok.arrayBuffer());
    checkTrue('image.bytesIdentical', gotBytes.equals(PNG), `${gotBytes.length} vs ${PNG.length}`);

    // ── ④ 发布链下载本机图必须补 token（否则本地新图永远进不了平台）──
    checkTrue('localAuth.loopbackHasToken', !!localAuthHeaders(upBody.url)?.['X-API-Token']);
    checkTrue('localAuth.localhostHasToken', !!localAuthHeaders('http://localhost:8798/api/x')?.['X-API-Token']);
    checkTrue('localAuth.externalNoHeaders', localAuthHeaders('https://img.kwcdn.com/product/open/a.jpeg') === undefined);
    checkTrue('localAuth.garbageNoThrow', localAuthHeaders('这不是网址') === undefined);

    // ── ⑤ 写回：本机图放第 1 位（= 平台主图位）+ 删掉 1 张 ──────────
    const newList = [{ url: upBody.url, type: 1 }, { ...ORIGINAL[2] }];
    const w1 = await jpost(`/api/collect/goods/${TEST_ID}/carousel`, { bannerList: newList });
    check('write.status', w1.status, 200);
    check('write.bannerCount', w1.body?.bannerList?.length, 2);
    check('write.firstIsLocal', w1.body?.bannerList?.[0]?.url, upBody.url);
    check('write.keptOriginalCount', w1.body?.collectedCount, 3);
    checkTrue('write.editedAtSet', typeof w1.body?.editedAt === 'string');

    // ── ⑥ 库里的真相（不只看接口回显）───────────────────────────
    const env1 = readEnv();
    check('db.bannerCount', env1.carousel.bannerList.length, 2);
    check('db.keptCount', env1.carousel.collectedBannerList.length, 3);
    check('db.keptFirstUrl', env1.carousel.collectedBannerList[0].url, ORIGINAL[0].url);
    check('db.editedBy', env1.carousel.editedBy, 'manual');
    check('db.fetchStatusUntouched', env1.fetchStatus, 'ok');
    check('db.metaUntouched', env1._meta.note, '验证套件造的，勿当真');
    check('db.identityUntouched', env1.identity.title, '【验证】临时行');

    // ── ⑦ 二次编辑：留底不得被覆盖 ──────────────────────────────
    const w2 = await jpost(`/api/collect/goods/${TEST_ID}/carousel`, { bannerList: [ORIGINAL[1], ORIGINAL[2]] });
    check('write2.status', w2.status, 200);
    const env2 = readEnv();
    check('db.keptSurvivesSecondEdit', env2.carousel.collectedBannerList.length, 3);
    check('db.keptSurvivesSecondEditFirst', env2.carousel.collectedBannerList[0].url, ORIGINAL[0].url);
    check('db.orderPersisted', env2.carousel.bannerList.map((b) => b.url), [ORIGINAL[1].url, ORIGINAL[2].url]);

    // ── ⑧ 拒绝路径（一律显式 4xx，不静默）────────────────────────
    check('reject.empty', (await jpost(`/api/collect/goods/${TEST_ID}/carousel`, { bannerList: [] })).status, 400);
    const e2 = await jpost(`/api/collect/goods/${TEST_ID}/carousel`, {
      bannerList: Array.from({ length: 11 }, (_, i) => ({ url: `https://x.com/${i}.jpg` })),
    });
    check('reject.overLimit', [e2.status, /最多 10 张/.test(e2.body?.error ?? '')], [400, true]);
    const e3 = await jpost(`/api/collect/goods/${TEST_ID}/carousel`, { bannerList: [{ url: 'ftp://x/y.jpg' }] });
    check('reject.nonHttp', [e3.status, /http/.test(e3.body?.error ?? '')], [400, true]);
    check('reject.notArray', (await jpost(`/api/collect/goods/${TEST_ID}/carousel`, { bannerList: 'x' })).status, 400);
    check('reject.unknownGoods', (await jget('/api/collect/goods/990000000000999/carousel')).status, 404);

    // ── ⑨ 上传拒绝路径 ─────────────────────────────────────────
    check('reject.badExt', (await fetch(`${base}/api/collect/carousel-image?name=x.exe`, { method: 'POST', headers: H, body: PNG })).status, 400);
    check('reject.emptyBytes', (await fetch(`${base}/api/collect/carousel-image?name=e.png`, { method: 'POST', headers: H, body: Buffer.alloc(0) })).status, 400);
    const trav = await fetch(`${base}/api/collect/carousel-image?name=${encodeURIComponent('../escape.png')}`, { method: 'POST', headers: H, body: PNG });
    const travBody = await trav.json();
    // 客户端那个 name 只用来取扩展名；落盘名服务端生成 ⇒ 构不成穿越
    checkTrue('upload.traversalNameIgnored', trav.status === 200 && path.basename(travBody.name ?? 'x') === travBody.name, travBody.name);
    if (travBody.name) uploaded.push(travBody.name);
    check('reject.readTraversal', (await jget(`/api/collect/carousel-image?name=${encodeURIComponent('../escape.png')}`)).status, 400);
    check('reject.readMissing', (await jget('/api/collect/carousel-image?name=nope.png')).status, 404);

    // ── ⑩ 无详情行不能编辑轮播图 ─────────────────────────────────
    const n1 = await jget(`/api/collect/goods/${NO_DETAIL_ID}/carousel`);
    check('noDetail.read404', [n1.status, /detail_json/.test(n1.body?.error ?? '')], [404, true]);
    check('noDetail.write404', (await jpost(`/api/collect/goods/${NO_DETAIL_ID}/carousel`, { bannerList: [{ url: 'https://x.com/a.jpg' }] })).status, 404);

    db.close();
  } finally {
    child.kill();
    await sleep(300);
    for (const n of uploaded) {
      try { fs.unlinkSync(path.join(IMAGES_DIR, n)); } catch { /* 不在就算了 */ }
    }
    if (!usingInherited) {
      try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }); } catch { /* 临时目录清不掉不致命 */ }
    }
  }

  // ── 汇总 ──────────────────────────────────────────────────────
  const failed = checks.filter((c) => !c.ok);
  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify({
    suite: 'collect-carousel',
    probePort: PROBE_PORT,
    dbIsolated: !usingInherited,
    checks: checks.map(({ name, ok }) => ({ name, ok })),
  }, null, 2), 'utf8');

  for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ` ${fmt(c.actual)} != ${fmt(c.expected)}`}`);
  console.log(`evidence=${EVIDENCE_FILE}`);
  // 末行必须是汇总行（计划对末行做正则匹配）
  console.log(failed.length === 0
    ? `轮播图编辑：${checks.length}/${checks.length} 一致`
    : `轮播图编辑：${checks.length - failed.length}/${checks.length} 不一致`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`✗ 轮播图编辑套件中止：${e.message}`);
  process.exitCode = 1;
});
