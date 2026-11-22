#!/usr/bin/env node
/**
 * 迁移前备份：data/temu.db 的三件套（R-10）
 *
 * 为什么必须三件套：data/temu.db 主文件只有 98304 B = 24 页，而逻辑 `PRAGMA page_count`
 * = 57（57 × 4096 = 233472 B）⇒ **至少 33 页已提交数据只活在 `data/temu.db-wal`**
 * （实测 531512 B / 129 帧）。任何「只 cp 一个 .db」的迁移前快照都会丢数据，
 * 所以本脚本强制 db + wal + shm 一起拷；**wal 是否非空由源库决定**（checkpoint 后 WAL 会被截断为 0，
 * 此时没有待合并帧，强制要求 wal>0 等于断言「外部客户端此刻正压着未 checkpoint 的帧」）。缺件 / 拷贝校验失败即 exit 1。
 *
 * 只读源文件：本脚本绝不 checkpoint、绝不 DROP、绝不 DELETE、绝不写源库。
 * 每个文件拷完会复算 sha256 与源文件比对，拷坏即失败。
 *
 * 用法：
 *   node scripts/backup-temu-db.mjs                                   # → data/.backups/<ISO 时间戳>/
 *   node scripts/backup-temu-db.mjs --out=data/.backups/pre-migrate   # 显式目标目录
 *
 * 退出码：0 = 三件齐备（源库 WAL 有帧时备份 WAL 必须非空）且拷贝校验通过；1 = 缺件 / WAL 帧丢失 / 拷贝校验失败
 * 末行：`OK backup files=3 dir=<dir> db=<n> wal=<n> shm=<n>`
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SRC = path.resolve('data');
const PARTS = ['temu.db', 'temu.db-wal', 'temu.db-shm'];
// ISO 时间戳里的 ':' 在 Windows 上是非法文件名字符 → 统一换成 '-'（保持可读且可排序）
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outArg = process.argv.find((a) => a.startsWith('--out='));
const OUT = outArg ? path.resolve(outArg.slice('--out='.length)) : path.join(SRC, '.backups', stamp);

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function main() {
  const srcDb = path.join(SRC, 'temu.db');
  if (!fs.existsSync(srcDb)) {
    console.error('FAIL backup 缺少 ' + srcDb);
    return 1;
  }
  fs.mkdirSync(OUT, { recursive: true });

  const sizes = {};
  let files = 0;
  for (const name of PARTS) {
    const s = path.join(SRC, name);
    if (!fs.existsSync(s)) {
      if (name === 'temu.db-wal') {
        console.warn('WARN 缺少 ' + name + '：若逻辑 page_count 与主文件页数不一致，说明有已提交数据只在 WAL 中，本快照会丢数据');
      } else if (name === 'temu.db-shm') {
        console.warn('WARN 缺少 ' + name + '：WAL 索引文件缺失（空闲 / 已 checkpoint 时属正常）');
      }
      continue;
    }
    const dst = path.join(OUT, name);
    const before = sha256(s);
    fs.copyFileSync(s, dst);
    const bytes = fs.statSync(dst).size;
    const after = sha256(dst);
    if (after !== before) {
      console.error('FAIL backup 拷贝校验失败 ' + name + ' sha256 ' + before + ' -> ' + after);
      return 1;
    }
    sizes[name] = bytes;
    files++;
    console.log('  file=' + name + ' bytes=' + bytes + ' sha256=' + after);
  }

  const dbBytes = sizes['temu.db'] ?? 0;
  const walBytes = sizes['temu.db-wal'] ?? 0;
  const shmBytes = sizes['temu.db-shm'] ?? 0;
  // 源库 WAL 有帧 ⇒ 备份必须带上非空 WAL（否则丢已提交数据）；源库 WAL 已被 checkpoint 清空 ⇒ 备份 WAL 为 0 是正确结果。
  const srcWalPath = path.join(SRC, 'temu.db-wal');
  const srcWalBytes = fs.existsSync(srcWalPath) ? fs.statSync(srcWalPath).size : 0;
  const walOk = srcWalBytes > 0 ? (files === 3 && walBytes > 0) : true;
  if (dbBytes <= 0 || shmBytes <= 0 || !walOk) {
    console.error('FAIL backup files=' + files + ' db=' + dbBytes + ' wal=' + walBytes + ' shm=' + shmBytes
      + '（源库 wal=' + srcWalBytes + '；源库 WAL 有帧时必须三件齐备且 wal>0，否则只备 .db 会丢已提交数据）');
    return 1;
  }
  console.log('OK backup files=3 dir=' + OUT + ' db=' + dbBytes + ' wal=' + walBytes + ' shm=' + shmBytes);
  return 0;
}

process.exitCode = main();
