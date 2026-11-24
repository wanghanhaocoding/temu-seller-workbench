/**
 * POD 出图 · 提示词生成
 *
 * 使用者的手工流程是：把实拍图丢给 Codex → Codex 看图写一段超详细中文提示词 → 贴到豆包出图。
 * 这里把「看图写描述」这一步自动化，调用**本机已装且已登录的 codex CLI**（走使用者已有的订阅，
 * 不新增任何凭据）。
 *
 * 两个刻意的设计：
 *   1. **只让 Codex 产出「图案描述」那一段**，不产出整段提示词。
 *      骨架（透视校正/满版铺满/不新增物体/尺寸）由模板保证逐字一致 —— 否则每次生成的
 *      骨架措辞都会漂，出图结果也就跟着漂。
 *   2. **提示词走 stdin（`-`）而不是命令行参数**。它是几百字的中文、含引号和换行，
 *      走命令行参数要处理 cmd.exe 的转义，极易出坑；路径参数则自己加引号。
 *
 * 三个必需的安全/环境参数：
 *   · `-s read-only`            —— 它只是要看图写字，不该有权改我们的仓库
 *   · `--ephemeral`             —— 别把几百次批量调用灌进使用者的 Codex 会话历史
 *   · `--skip-git-repo-check`   —— 本项目不是 git 仓库，不加这个 Codex 会拒绝运行
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 给 Codex 的话术：只要「图案描述」这一段 */
export const ASK_FOR_DETAIL = [
  '我做 POD 项目的，现在要把这张实拍图里商品的印刷图案提取出来，做成可直接印刷的平面图。',
  '请你只输出【图案本身的超详细中文描述】这一段，它会被拼进出图提示词里，因此必须满足：',
  '1) 一段话连续输出，不要分段、不要标题、不要编号、不要任何解释或前后缀；',
  '2) 覆盖：整体主题与风格、构图与各主要元素的相对位置、关键元素及其细节、画面上的文字（按原图准确拼写）、配色与色调、明暗层次；',
  '3) 只描述这张图里真实存在的内容，绝不新增原图没有的物体、文字、标志或装饰；',
  '4) 用于指导「忠实还原」：明确指出哪些元素、文字与布局必须保持原样。',
].join('\n');

/**
 * 提示词骨架 —— 与使用者手工在用的那段逐字对齐。
 * `{{SUBJECT}}` 商品名（门垫/沙滩巾…）；`{{DETAIL}}` 由 Codex 看图产出的描述。
 * 宽高比不在骨架里写死：官方推荐「指定档位 + 用自然语言描述宽高比」，
 * 所以比例由 buildPrompt 追加在句尾（对齐手工提示词结尾的「，3:2」）。
 */
export const DEFAULT_PROMPT_TEMPLATE = '生成图片：请以我提供的图片为唯一视觉参考，只提取{{SUBJECT}}表面完整的印刷图案，并将斜拍的透视画面校正为正视、平整、可直接用于 POD 商品印刷的单张平面图；按照{{SUBJECT}}本身的宽高比例保留原图构图，不按整张照片的比例裁切，不拉伸变形，不裁掉图案边缘或任何主体细节。完整保留原图主题：{{DETAIL}}忠实保留原图的配色与明暗层次，不新增物体、文字、标志或装饰，不改写文字，不改变各元素的布局。最终只输出一件商品对应的一张完整印刷平面图，不出现{{SUBJECT}}实物、房间、拍摄环境、透视角度、产品模型、展示场景、手、边框、留白、阴影、水印或多视图；图案从画布一边完整铺到另一边，四周全幅满版、无空白边、无额外边框，确保重要图案不被裁切，并呈现清晰、干净、适合印刷的高分辨率成品。';

/**
 * 用「骨架 + 描述」拼出最终提示词。
 * 说明：白空格会被压成单个空格 —— 提示词必须是一段连续的话；
 * 手工编辑模板时即使换行排版，拼出来也不会带着换行跑到模型那边。
 */
export function buildPrompt({ template, subject = '商品', ratio = '3:2', detail = '' } = {}) {
  const body = String(template ?? DEFAULT_PROMPT_TEMPLATE)
    .replaceAll('{{SUBJECT}}', subject)
    .replaceAll('{{DETAIL}}', String(detail).trim())
    .replace(/\s+/g, ' ')
    .trim()
    // 骨架结尾是「…高分辨率成品。」，直接接比例会拼出「成品。，1:1」这种明显的拼接痕迹
    .replace(/[。．.，,；;、：:]+$/, '');
  return `${body}，${ratio}`;
}

/** 提示词结尾的比例段（buildPrompt 保证它就是最后一个「，」之后那段） */
const RATIO_TAIL = /^[\d.]+:[\d.]+$/;

/**
 * 只把已有的提示词结尾的比例换掉，**不重跑 Codex**。
 * 理由：比例只影响结尾那一段，而 Codex 看图一次要 60s —— 为了改个 3:2 → 3:4 重跑不值。
 * 手工把结尾改得不像比例时原样返回，不硬改。
 */
export function replaceRatio(prompt, ratio) {
  const text = String(prompt ?? '');
  const at = text.lastIndexOf('，');
  if (!ratio || at < 0) return text;
  const tail = text.slice(at + 1).trim();
  if (!RATIO_TAIL.test(tail)) return text;
  return `${text.slice(0, at + 1)}${ratio}`;
}

/** cmd.exe 下给参数加引号（只允许不含双引号的值，含则直接拒绝） */
function quoteArg(v) {
  const s = String(v);
  if (s.includes('"')) throw new Error(`路径不能含双引号：${s}`);
  return `"${s}"`;
}

/**
 * 上游渠道瞬时不可用（HTTP 503 / No available channel / overloaded …）。
 *
 * 这类失败与「图/提示词/额度」无关：请求根本没到模型，几秒后通常就恢复，
 * 所以重试既安全又不消耗额度；401/403/model 不存在/额度不足 则重试也没用。
 * 抛出时用 `error.code` 打标记（不用 errorCode：引擎契约里带 errorCode 的错误一律不重试）。
 */
export const UPSTREAM_TRANSIENT = 'UPSTREAM_TRANSIENT';
const UPSTREAM_TRANSIENT_RE = /upstream_status:\s*(?:HTTP\s*)?(?:429|5\d\d)|\bHTTP\s*(?:429|5\d\d)\b|no available channel|overloaded|service unavailable|bad gateway|gateway timeout|too many requests|rate limit(?:ed)?|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed|connection (?:reset|refused)/i;

export function isUpstreamTransient(message) {
  return UPSTREAM_TRANSIENT_RE.test(String(message ?? ''));
}

/** 可被 shouldAbort 提前打断的等待（停止任务时不必干等下一次重试） */
async function waitOrAbort(ms, shouldAbort) {
  let left = Math.max(0, Number(ms) || 0);
  while (left > 0) {
    if (shouldAbort?.()) return false;
    await new Promise((r) => setTimeout(r, Math.min(500, left)));
    left -= 500;
  }
  return !shouldAbort?.();
}

/**
 * 调 codex CLI 看图产出描述。
 *
 * 多张参考图：`imagePaths` 里的每一张都会用 `-i` 挂上去（codex 支持多次 -i）。
 * 单张调用仍用 `imagePath`（既有调用方不用改）。多图时会在指令末尾补一句
 * 「这些是同一商品的不同角度」，否则模型会把它们当成不同商品分别描述。
 *
 * 上游瞬时不可用（503 / No available channel）自动重试 `retry.maxRetry` 次（默认 3），
 * 退避 `retry.delays`（默认 5s / 15s / 30s）；其余错误原样抛出，不重试。
 * `shouldAbort()` 返回 true 时不再继续重试（任务被停止时用）。
 *
 * @returns {Promise<string>} 纯描述文本（已去掉可能的换行）
 */
export async function askCodex({
  imagePath, imagePaths, ask = ASK_FOR_DETAIL, cwd, model, timeoutMs = 300000,
  retry = null, shouldAbort = null,
} = {}) {
  const rawImgs = Array.isArray(imagePaths) && imagePaths.length ? imagePaths : [imagePath];
  const imgs = rawImgs.filter(Boolean).map((p) => path.resolve(p));
  if (!imgs.length) throw new Error('askCodex：至少需要一张参考图');
  const askText = imgs.length > 1
    ? `${ask}

（本次提供 ${imgs.length} 张参考图，它们是**同一个商品**的不同角度或局部细节：请综合全部图片判断商品的完整形态、结构与被遮挡的部分，不要把它们当作多个商品分别描述。）`
    : ask;

  const { maxRetry = 3, delays = [5000, 15000, 30000] } = retry ?? {};
  const attempts = 1 + Math.max(0, Number(maxRetry) || 0);
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await runCodexOnce({ imgs, askText, cwd, model, timeoutMs });
    } catch (e) {
      lastErr = e;
      if (e?.code !== UPSTREAM_TRANSIENT || attempt >= attempts) break;
      const wait = delays[Math.min(attempt - 1, delays.length - 1)];
      console.warn(`[codex] 上游瞬时不可用，${Math.round(wait / 1000)}s 后重试（第 ${attempt}/${attempts - 1} 次）：${String(e.message).slice(-140)}`);
      if (!(await waitOrAbort(wait, shouldAbort))) break;
    }
  }
  throw lastErr;
}

/** 单次 codex 调用（不含重试） */
function runCodexOnce({ imgs, askText, cwd, model, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const workDir = cwd ?? path.join(os.tmpdir(), 'pod-codex-cwd');
    fs.mkdirSync(workDir, { recursive: true });
    const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pod-codex-')), 'last.txt');

    const args = ['exec', ...imgs.flatMap((p) => ['-i', quoteArg(p)]), '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '--color', 'never', '-o', quoteArg(outFile)];
    if (model) args.push('-m', quoteArg(model));
    args.push('-'); // 提示词从 stdin 读

    let child;
    try {
      // shell: true 才能在 Windows 上解析 npm 全局装的 codex.cmd
      child = spawn('codex', args, { cwd: workDir, shell: true, windowsHide: true });
    } catch (e) {
      return reject(new Error(`启动 codex 失败：${e.message}`));
    }

    let stderr = '';
    let stdoutTail = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* 已退出 */ }
      reject(new Error(`codex 超时（${Math.round(timeoutMs / 1000)}s）未返回`));
    }, timeoutMs);

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve(val);
    };

    child.stderr?.on('data', (d) => { stderr += d.toString(); });
    child.stdout?.on('data', (d) => { stdoutTail = (stdoutTail + d.toString()).slice(-2000); });

    child.on('error', (e) => finish(new Error(`无法执行 codex（装了吗？）：${e.message}`)));

    child.on('close', (code) => {
      if (code !== 0) {
        const why = (stderr.trim() || stdoutTail.trim() || '无输出').replace(/\s+/g, ' ').slice(-300);
        const err = new Error(`codex 退出码 ${code}：${why}`);
        // 只有「上游渠道瞬时不可用」才打上可重试标记；鉴权/额度/参数类错误保持原样
        if (isUpstreamTransient(why)) err.code = UPSTREAM_TRANSIENT;
        return finish(err);
      }
      let text = '';
      try {
        text = fs.readFileSync(outFile, 'utf8');
      } catch {
        text = stdoutTail; // -o 没落文件时退回 stdout 末尾
      }
      const clean = text.replace(/\s+/g, ' ').trim();
      if (!clean) return finish(new Error('codex 返回空描述'));
      finish(null, clean);
    });

    child.stdin?.on('error', () => { /* 子进程提前退出时忽略 EPIPE */ });
    child.stdin?.end(askText);
  });
}
