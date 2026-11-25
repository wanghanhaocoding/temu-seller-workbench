import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import {
  SWAP_OUT_DIR,
  saveSwapInput,
  generateSwap
} from './pattern-swap.mjs';

const DB_PATH = process.env.TEMU_DB_PATH || 'data/temu.db';

// 复用单一连接并在访问前补齐幂等键列，兼容未执行过迁移的旧库文件
let dbInstance = null;
function getDb() {
  if (!dbInstance) {
    dbInstance = new Database(DB_PATH);
    const cols = dbInstance.prepare('PRAGMA table_info(skc_sku_bindings)').all();
    const hasIdemCol = cols.some((c) => c.name === 'job_idempotency_key');
    if (!hasIdemCol) {
      dbInstance.exec('ALTER TABLE skc_sku_bindings ADD COLUMN job_idempotency_key TEXT');
    }
  }
  return dbInstance;
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isNonEmptyFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return false;
  }
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function getFileMtimeMs(filePath) {
  try {
    return Math.floor(fs.statSync(filePath).mtimeMs);
  } catch {
    return 0;
  }
}

function resolveOutPath(outFile) {
  if (!outFile) {
    return '';
  }
  return path.isAbsolute(outFile) ? outFile : path.join(SWAP_OUT_DIR, outFile);
}

/**
 * 统一归一化调用方传入的 patterns：
 * 支持传本地路径字符串数组，也支持传 { skuId, path } 显式指定 SKU 对应图案，
 * 避免多 SKU 同批次出图时只能共用单张图案或顺序错位。
 */
function normalizePatternEntries(patterns) {
  if (!Array.isArray(patterns)) {
    return [];
  }
  return patterns
    .map((item) => {
      if (typeof item === 'string' && item.trim()) {
        return { skuId: null, patternPath: item.trim() };
      }
      if (item && typeof item === 'object') {
        const p = item.patternPath || item.path || item.filePath || item.file;
        if (typeof p === 'string' && p.trim()) {
          return {
            skuId: item.skuId ? String(item.skuId) : null,
            patternPath: p.trim()
          };
        }
      }
      return null;
    })
    .filter(Boolean);
}

/**
 * 为指定 (skcId, skuId) 解析本次套图所用的本地图案路径与哈希：
 * 优先匹配显式绑定 skuId 的图案，其次按绑定顺序轮询传入的图案列表，
 * 最后回退到 skc_assets 中可用的在盘原印刷图。
 */
function resolvePatternForSku(skuId, skuIndex, patternEntries, fallbackAsset) {
  const explicit = patternEntries.find((p) => p.skuId && p.skuId === String(skuId));
  const positional = patternEntries.length > 0
    ? patternEntries[skuIndex % patternEntries.length]
    : null;
  const chosen = explicit || positional;

  if (chosen) {
    if (!isNonEmptyFile(chosen.patternPath)) {
      return {
        error: `图案文件不存在或为空: ${chosen.patternPath}`
      };
    }
    return {
      patternPath: chosen.patternPath,
      patternSha256: sha256File(chosen.patternPath),
      patternMtime: getFileMtimeMs(chosen.patternPath),
      fromFallbackAsset: false
    };
  }

  if (fallbackAsset && isNonEmptyFile(fallbackAsset.local_path)) {
    return {
      patternPath: fallbackAsset.local_path,
      patternSha256: fallbackAsset.file_sha256 || sha256File(fallbackAsset.local_path),
      patternMtime: Number(fallbackAsset.file_mtime) || getFileMtimeMs(fallbackAsset.local_path),
      fromFallbackAsset: true
    };
  }

  return {
    error: '未提供有效图案文件且 SKC 无在盘可用原图'
  };
}

/**
 * 同步更新 SKC 主台账替换状态：
 * 仅当所有绑定均已生成有效产物且时间戳晚于最近出单与原图修改时间时标记为已核验，
 * 防止部分成功误标整款完成。
 */
function syncLedgerStatus(db, skcId) {
  const ledger = db
    .prepare('SELECT skc_id, last_order_at FROM skc_ledger WHERE skc_id = ?')
    .get(skcId);
  if (!ledger) {
    return;
  }

  const rows = db
    .prepare('SELECT mockup_path, mockup_mtime, job_state FROM skc_sku_bindings WHERE skc_id = ?')
    .all(skcId);
  if (rows.length === 0) {
    return;
  }

  const assetRow = db
    .prepare(
      `SELECT MAX(file_mtime) AS max_mtime
       FROM skc_assets
       WHERE skc_id = ? AND asset_status = 'active'`
    )
    .get(skcId);

  const minFreshTs = Math.max(
    Number(ledger.last_order_at) || 0,
    Number(assetRow?.max_mtime) || 0
  );

  let validDoneCount = 0;
  for (const r of rows) {
    const ok =
      r.job_state === 'done' &&
      isNonEmptyFile(r.mockup_path) &&
      Number(r.mockup_mtime) >= minFreshTs;
    if (ok) {
      validDoneCount += 1;
    }
  }

  const now = Date.now();
  let nextStatus = 'unreplaced';
  if (validDoneCount === rows.length) {
    nextStatus = 'replaced_verified';
  } else if (validDoneCount > 0) {
    nextStatus = 'partial_replaced';
  }

  db.prepare(
    `UPDATE skc_ledger
     SET replaced_status = ?,
         replaced_at = CASE WHEN ? = 'replaced_verified' THEN ? ELSE replaced_at END,
         updated_at = ?
     WHERE skc_id = ?`
  ).run(nextStatus, nextStatus, now, now, skcId);
}

/**
 * 1. 按 (skc_id, sku_id) 规划批量套图任务并执行幂等跳过检查：
 * 对同一 SKC 下的重复订单行按 (skc_id, sku_id) 合并出图，避免同一尺码反复调用豆包扣时长；
 * 已 done 且产物存在且 mtime 同时不早于原图和 last_order_at 的条目直接计入 skipped。
 */
export function planBatch({ skcId, presetFile, patterns = [] }) {
  if (!skcId) {
    throw new Error('planBatch 缺少必填参数 skcId');
  }
  if (!presetFile) {
    throw new Error('planBatch 缺少必填参数 presetFile');
  }

  const db = getDb();
  const ledger = db
    .prepare('SELECT skc_id, last_order_at FROM skc_ledger WHERE skc_id = ?')
    .get(skcId);
  const lastOrderAt = Number(ledger?.last_order_at) || 0;

  const activeAssets = db
    .prepare(
      `SELECT id, file_key, local_path, file_sha256, file_mtime
       FROM skc_assets
       WHERE skc_id = ? AND asset_status = 'active'
       ORDER BY file_mtime DESC, id DESC`
    )
    .all(skcId);

  const fallbackAsset = activeAssets.find((a) => isNonEmptyFile(a.local_path)) || null;
  const maxAssetMtime = activeAssets.reduce(
    (max, a) => Math.max(max, Number(a.file_mtime) || 0),
    0
  );

  const rawBindings = db
    .prepare(
      `SELECT id, skc_id, order_id, sku_id, spec_raw, size_cm_max,
              mockup_path, mockup_mtime, job_state, job_idempotency_key
       FROM skc_sku_bindings
       WHERE skc_id = ?
       ORDER BY size_cm_max DESC, id ASC`
    )
    .all(skcId);

  // 按 (skc_id, sku_id) 聚合多笔订单，同一 SKU 只出一次图，写回时同步更新该组全部订单行
  const groupsBySku = new Map();
  for (const row of rawBindings) {
    const key = `${row.skc_id}::${row.sku_id}`;
    if (!groupsBySku.has(key)) {
      groupsBySku.set(key, {
        skcId: row.skc_id,
        skuId: row.sku_id,
        specRaw: row.spec_raw,
        sizeCmMax: row.size_cm_max,
        rows: []
      });
    }
    groupsBySku.get(key).rows.push(row);
  }

  const patternEntries = normalizePatternEntries(patterns);
  const tasks = [];
  const skipped = [];
  let skuIndex = 0;

  for (const group of groupsBySku.values()) {
    const resolved = resolvePatternForSku(group.skuId, skuIndex, patternEntries, fallbackAsset);
    skuIndex += 1;

    if (resolved.error) {
      tasks.push({
        skcId: group.skcId,
        skuId: group.skuId,
        specRaw: group.specRaw,
        sizeCmMax: group.sizeCmMax,
        bindingIds: group.rows.map((r) => r.id),
        presetFile,
        patternPath: null,
        patternSha256: null,
        idempotencyKey: null,
        precheckError: resolved.error
      });
      continue;
    }

    const idempotencyKey = crypto
      .createHash('sha256')
      .update(`${group.skcId}|${group.skuId}|${resolved.patternSha256}|${presetFile}`)
      .digest('hex');

    const freshBaseline = Math.max(lastOrderAt, maxAssetMtime, resolved.patternMtime);

    // 组内只要有一条已 done 且幂等键匹配、产物完好且足够新，整组 (skc_id, sku_id) 均可安全跳过
    const reusableRow = group.rows.find((r) => {
      if (r.job_state !== 'done') {
        return false;
      }
      if (r.job_idempotency_key && r.job_idempotency_key !== idempotencyKey) {
        return false;
      }
      if (!isNonEmptyFile(r.mockup_path)) {
        return false;
      }
      const outMtime = Number(r.mockup_mtime) || getFileMtimeMs(r.mockup_path);
      return outMtime >= freshBaseline;
    });

    if (reusableRow) {
      // 若同 SKU 存在其他未同步的订单行，顺手把已有产物路径对齐过去，避免重复跑豆包
      const unsyncedIds = group.rows
        .filter((r) => r.id !== reusableRow.id && r.job_state !== 'done')
        .map((r) => r.id);
      if (unsyncedIds.length > 0) {
        const syncStmt = db.prepare(
          `UPDATE skc_sku_bindings
           SET mockup_path = ?, mockup_mtime = ?, job_state = 'done', job_idempotency_key = ?
           WHERE id = ?`
        );
        for (const id of unsyncedIds) {
          syncStmt.run(
            reusableRow.mockup_path,
            reusableRow.mockup_mtime,
            idempotencyKey,
            id
          );
        }
      }

      skipped.push({
        skcId: group.skcId,
        skuId: group.skuId,
        specRaw: group.specRaw,
        bindingIds: group.rows.map((r) => r.id),
        mockupPath: reusableRow.mockup_path,
        mockupMtime: reusableRow.mockup_mtime,
        idempotencyKey,
        reason: 'already_done_and_fresh'
      });
      continue;
    }

    tasks.push({
      skcId: group.skcId,
      skuId: group.skuId,
      specRaw: group.specRaw,
      sizeCmMax: group.sizeCmMax,
      bindingIds: group.rows.map((r) => r.id),
      presetFile,
      patternPath: resolved.patternPath,
      patternSha256: resolved.patternSha256,
      idempotencyKey
    });
  }

  return { tasks, skipped };
}

/**
 * 2. 串行执行批量套图任务：
 * 严格单条顺序执行（避免并行触发豆包网页端风控或状态错乱）；
 * 支持调用方通过 shouldStop() 在任意两张图之间安全中断，已完成的进度实时落库不丢失。
 */
export async function runBatch({
  tasks = [],
  prompt = '',
  ratio,
  onProgress,
  shouldStop
}) {
  const db = getDb();
  const list = Array.isArray(tasks) ? tasks : [];
  const summary = {
    done: 0,
    skipped: 0,
    failed: 0,
    errors: []
  };

  if (list.length === 0) {
    return summary;
  }

  const markStateStmt = db.prepare(
    'UPDATE skc_sku_bindings SET job_state = ?, job_idempotency_key = ? WHERE id = ?'
  );
  const markDoneStmt = db.prepare(
    `UPDATE skc_sku_bindings
     SET mockup_path = ?, mockup_mtime = ?, job_state = 'done', job_idempotency_key = ?
     WHERE id = ?`
  );
  const markFailedStmt = db.prepare(
    `UPDATE skc_sku_bindings
     SET job_state = 'failed', job_idempotency_key = ?
     WHERE id = ?`
  );

  // 同一批次多 SKU 共用同一张本地图案时只落盘到 SWAP_IN_DIR 一次，减少重复复制与哈希前缀冗余
  const uploadedPatternCache = new Map();
  const touchedSkcs = new Set();

  for (let i = 0; i < list.length; i += 1) {
    if (typeof shouldStop === 'function' && shouldStop()) {
      const remaining = list.length - i;
      summary.skipped += remaining;
      if (typeof onProgress === 'function') {
        onProgress({
          type: 'stopped',
          index: i,
          total: list.length,
          remaining,
          summary: { ...summary }
        });
      }
      break;
    }

    const task = list[i];
    const bindingIds = Array.isArray(task.bindingIds) ? task.bindingIds : [];
    if (task.skcId) {
      touchedSkcs.add(task.skcId);
    }

    if (typeof onProgress === 'function') {
      onProgress({
        type: 'start',
        index: i,
        total: list.length,
        task
      });
    }

    if (task.precheckError || !task.patternPath) {
      const errMsg = task.precheckError || '缺少有效图案路径';
      for (const id of bindingIds) {
        markFailedStmt.run(task.idempotencyKey || null, id);
      }
      summary.failed += 1;
      summary.errors.push({
        skcId: task.skcId,
        skuId: task.skuId,
        bindingIds,
        error: errMsg
      });
      if (typeof onProgress === 'function') {
        onProgress({
          type: 'error',
          index: i,
          total: list.length,
          task,
          error: errMsg
        });
      }
      continue;
    }

    for (const id of bindingIds) {
      markStateStmt.run('running', task.idempotencyKey || null, id);
    }

    try {
      const cacheKey = `${task.patternPath}::${task.patternSha256 || ''}`;
      let patternName = uploadedPatternCache.get(cacheKey);
      if (!patternName) {
        const buffer = fs.readFileSync(task.patternPath);
        const filename = path.basename(task.patternPath);
        const saved = await saveSwapInput('pattern', filename, buffer);
        patternName = typeof saved === 'string' ? saved : saved?.file || saved?.name;
        if (!patternName) {
          throw new Error('saveSwapInput 未返回有效的 patternName');
        }
        uploadedPatternCache.set(cacheKey, patternName);
      }

      const out = await generateSwap({
        baseName: task.presetFile,
        patternName,
        prompt,
        ratio,
        onStep: (stepInfo) => {
          if (typeof onProgress === 'function') {
            onProgress({
              type: 'step',
              index: i,
              total: list.length,
              task,
              step: stepInfo
            });
          }
        }
      });

      const mockupPath = resolveOutPath(out?.file);
      if (!isNonEmptyFile(mockupPath)) {
        throw new Error(`套图产物未落盘或为空文件: ${mockupPath || out?.file || 'unknown'}`);
      }

      const mockupMtime = getFileMtimeMs(mockupPath) || Date.now();
      for (const id of bindingIds) {
        markDoneStmt.run(mockupPath, mockupMtime, task.idempotencyKey || null, id);
      }

      summary.done += 1;
      if (typeof onProgress === 'function') {
        onProgress({
          type: 'done',
          index: i,
          total: list.length,
          task,
          mockupPath,
          mockupMtime,
          output: out
        });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      for (const id of bindingIds) {
        markFailedStmt.run(task.idempotencyKey || null, id);
      }
      summary.failed += 1;
      summary.errors.push({
        skcId: task.skcId,
        skuId: task.skuId,
        bindingIds,
        error: errMsg
      });
      if (typeof onProgress === 'function') {
        onProgress({
          type: 'error',
          index: i,
          total: list.length,
          task,
          error: errMsg
        });
      }
    }
  }

  for (const skcId of touchedSkcs) {
    syncLedgerStatus(db, skcId);
  }

  return summary;
}
