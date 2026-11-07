#!/usr/bin/env node
/**
 * 外部 VLM 判定通道的回归门禁（provider = vlm）
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 这条门禁守的是什么
 *   provider=vlm 是 app 里**唯一能真跑出侵权判定**的通道（doubao-web / ark 都只实现
 *   了出图，选它们只会拿到明确报错）。它的价值全在两件事上：
 *     ① 请求形状对（两种协议、图片两种传法）—— 错了就是连不上模型；
 *     ② **绝不返回编造的分** —— 模型没给分时必须报错，不能凑一个默认值。
 *   ② 比 ① 重要得多：一个编造的分会被当成真结论写进任务日志，比连不上危险得多。
 *
 * 怎么做到离线可复现
 *   起一个**本地 mock VLM 服务**，只替换「模型」这一环 —— 传输、协议、header、
 *   解析、失败路径全部是真代码。不发任何外部请求，不依赖任何 key。
 *
 * 为什么不用真模型跑
 *   真跑需要用户自备 key（VLM_API_KEY / data/ai-config.json），不能在门禁里硬依赖 ——
 *   否则门禁会因外部凭证缺失而红，而那不是代码问题。真跑验收另行单独做。
 * ══════════════════════════════════════════════════════════════════════════
 */

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'vlm-provider.json');
const JUDGE_FILE = path.join(ROOT, 'server', 'ai-judge.mjs');

const checks = [];
function check(name, ok, actual, expected) {
  checks.push({ name, ok: !!ok, actual, expected });
}

/** 1×1 透明 PNG，避免依赖外部图片资源 */
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const ENV_KEYS = ['VLM_PROTOCOL', 'VLM_API_KEY', 'VLM_MODEL', 'VLM_IMG_MODE', 'VLM_BASE_URL', 'VLM_PRESET'];

async function main() {
  const imgPath = path.join(os.tmpdir(), 'verify-vlm-' + process.pid + '.png');
  fs.writeFileSync(imgPath, Buffer.from(PNG_B64, 'base64'));

  const seen = [];
  let reply = '```json\n{"infringement_index": 73, "reason": "mock"}\n```';

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body || '{}'); } catch { /* 记录原始 */ }
      seen.push({ path: req.url, headers: req.headers, body: parsed, raw: body });
      const isAnthropic = req.url.includes('/v1/messages');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(isAnthropic
        ? { content: [{ type: 'text', text: reply }] }
        : { choices: [{ message: { role: 'assistant', content: reply } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;

  const setEnv = ({ protocol = 'openai', clear = false } = {}) => {
    for (const k of ENV_KEYS) delete process.env[k];
    if (clear) return;
    process.env.VLM_BASE_URL = base;
    process.env.VLM_PROTOCOL = protocol;
    process.env.VLM_API_KEY = 'k-test';
    process.env.VLM_MODEL = 'mock-model';
    process.env.VLM_IMG_MODE = 'base64';
  };

  const AI = await import(pathToFileURL(JUDGE_FILE).href);

  // ── ① 未配置：必须报错且指出缺什么 ──────────────────────────
  try {
    setEnv({ clear: true });
    const cfg = AI.resolveVlmConfig();
    check('vlm.missingListedWhenUnconfigured', cfg.missing.length > 0 && cfg.configured === false, cfg.missing, '非空 missing 且 configured=false');
    const blk = String(await AI.judgeProviderBlocker({ provider: 'vlm' }) ?? '');
    check('vlm.blockerIsActionable', /缺/.test(blk) && /ai-config\.json/.test(blk), blk.slice(0, 50), '含「缺」与配置路径');
    let threw = null;
    try { await AI.judgeImages({ provider: 'vlm', imagePaths: [imgPath] }); } catch (e) { threw = e.message; }
    check('vlm.unconfiguredThrowsNoFabricatedScore', /AI 判定通道不可用/.test(String(threw)), String(threw).slice(0, 50), 'threw=AI 判定通道不可用…');

    // ── ② openai 协议：请求形状 + 解析 + 索引 ─────────────────
    setEnv({ protocol: 'openai' });
    seen.length = 0;
    const r = await AI.judgeImages({ provider: 'vlm', imagePaths: [imgPath], subTaskId: 7 });
    check('vlm.openaiEndpoint', seen[0]?.path === '/chat/completions', seen[0]?.path, '/chat/completions');
    check('vlm.openaiBearerAuth', String(seen[0]?.headers?.authorization ?? '').startsWith('Bearer '), seen[0]?.headers?.authorization, 'Bearer …');
    check('vlm.openaiModelPassed', seen[0]?.body?.model === 'mock-model', seen[0]?.body?.model, 'mock-model');
    const oc = seen[0]?.body?.messages?.[0]?.content ?? [];
    check('vlm.openaiPromptFirst', oc[0]?.type === 'text' && /侵权/.test(oc[0]?.text ?? ''), oc[0]?.type, 'text(含侵权)');
    check('vlm.openaiImagePart', oc[1]?.type === 'image_url', oc[1]?.type, 'image_url');
    check('vlm.base64IsDataUrl', String(oc[1]?.image_url?.url ?? '').startsWith('data:image/png;base64,'), String(oc[1]?.image_url?.url ?? '').slice(0, 24), 'data:image/png;base64,…');
    check('vlm.indexParsed', r.index === 73, r.index, 73);
    check('vlm.providerTagged', r.provider === 'vlm', r.provider, 'vlm');
    check('vlm.subTaskIdPassthrough', r.subTaskId === 7, r.subTaskId, 7);
    check('vlm.rawIsModelText', /infringement_index/.test(r.raw), r.raw.slice(0, 30), '含 infringement_index');

    // ── ③ anthropic 协议：请求形状 ────────────────────────────
    setEnv({ protocol: 'anthropic' });
    seen.length = 0;
    const ra = await AI.judgeImages({ provider: 'vlm', imagePaths: [imgPath] });
    check('vlm.anthropicEndpoint', seen[0]?.path === '/v1/messages', seen[0]?.path, '/v1/messages');
    check('vlm.anthropicApiKeyHeader', seen[0]?.headers?.['x-api-key'] === 'k-test', seen[0]?.headers?.['x-api-key'], 'k-test');
    check('vlm.anthropicVersionHeader', !!seen[0]?.headers?.['anthropic-version'], seen[0]?.headers?.['anthropic-version'], '2023-06-01');
    const ac = seen[0]?.body?.messages?.[0]?.content ?? [];
    check('vlm.anthropicImageFirst', ac[0]?.type === 'image', ac[0]?.type, 'image');
    check('vlm.anthropicBase64Source', ac[0]?.source?.type === 'base64' && ac[0]?.source?.media_type === 'image/png', ac[0]?.source?.type, 'base64/image/png');
    check('vlm.anthropicIndexParsed', ra.index === 73, ra.index, 73);

    // ── ④ 失败路径：绝不返回编造的分 ──────────────────────────
    setEnv({ protocol: 'openai' });
    for (const [label, bad, pattern] of [
      ['非 JSON 文本', '我觉得这张图没问题', /不是 JSON/],
      ['有 JSON 但没有分', '```json\n{"reason":"x"}\n```', /没有有效/],
      ['空文本', '   ', /空文本/],
    ]) {
      reply = bad;
      let e2 = null;
      try { await AI.judgeImages({ provider: 'vlm', imagePaths: [imgPath] }); } catch (e) { e2 = e.message; }
      check('vlm.noFabricatedScore:' + label, e2 !== null && pattern.test(e2), String(e2).slice(0, 60), 'threw=' + pattern);
    }
    reply = 'ok';

    // ── ⑤ HTTP 错误码必须带状态码抛出 ─────────────────────────
    const errSrv = http.createServer((req, res) => { res.writeHead(429, { 'Content-Type': 'application/json' }); res.end('{"error":"rate limited"}'); });
    await new Promise((r2) => errSrv.listen(0, '127.0.0.1', r2));
    process.env.VLM_BASE_URL = 'http://127.0.0.1:' + errSrv.address().port;
    let e3 = null;
    try { await AI.judgeImages({ provider: 'vlm', imagePaths: [imgPath] }); } catch (e) { e3 = e.message; }
    check('vlm.httpErrorCarriesStatus', /HTTP 429/.test(String(e3)), String(e3).slice(0, 50), 'threw=HTTP 429…');
    errSrv.close();

    // ── ⑥ 没有图片 → 报错 ────────────────────────────────────
    setEnv({ protocol: 'openai' });
    let e4 = null;
    try { await AI.judgeImages({ provider: 'vlm' }); } catch (e) { e4 = e.message; }
    check('vlm.missingImageThrows', /没有可判定的图片/.test(String(e4)), String(e4).slice(0, 40), 'threw=没有可判定的图片');

    // ── ⑦ provider 列表与默认值（供前端 select）──────────────
    check('vlm.registeredInProviderList', AI.JUDGE_PROVIDERS.some((p) => p.value === 'vlm'), AI.JUDGE_PROVIDERS.map((p) => p.value).join(','), '含 vlm');
    check('vlm.isDefaultProvider', AI.DEFAULT_JUDGE_PROVIDER === 'vlm', AI.DEFAULT_JUDGE_PROVIDER, 'vlm');
    // 默认通道必须是「真能跑出判定」的那条 —— 默认成一条只会报错的通道等于默认不可用
    check('vlm.defaultIsAWorkingChannel', AI.JUDGE_PROVIDERS[0].value === AI.DEFAULT_JUDGE_PROVIDER, AI.JUDGE_PROVIDERS[0].value, AI.DEFAULT_JUDGE_PROVIDER);
  } finally {
    server.close();
    for (const k of ENV_KEYS) delete process.env[k];
    try { fs.unlinkSync(imgPath); } catch { /* ignore */ }
  }

  checks.sort((a, b) => a.name.localeCompare(b.name));
  const failed = checks.filter((c) => !c.ok);
  const passed = checks.length - failed.length;
  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify({
    checks: checks.map((c) => ({ actual: c.actual, expected: c.expected, name: c.name, ok: c.ok })),
    failed, passed, total: checks.length,
  }, null, 2) + '\n', 'utf8');

  for (const c of checks) {
    console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : `  ${JSON.stringify(c.actual)} != ${JSON.stringify(c.expected)}`}`);
  }
  console.log(`evidence=${EVIDENCE_FILE}`);
  console.log(`外部 VLM 判定通道：${passed}/${checks.length} 一致`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`✗ VLM 通道套件中止：${e.message}`);
  process.exitCode = 1;
});
