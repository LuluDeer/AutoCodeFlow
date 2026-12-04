/**
 * 有界尾读 selftest（executor-runtime 审计 2026-12-01 发现 8 / P2-2）。
 *
 * 背景：`apps:log:read` 首读走 `scanLogTail` 全量顺序扫描**无上限**的 `app.log`
 * （该文件只在 daemon 启动时轮转，常驻应用永不轮转 ⇒ 可到 GB 级，实测 1GB ≈
 * 2.7s 同步阻塞主进程）；增量分支 `Buffer.allocUnsafe(size - offset)` 同样无上界，
 * 且 `lastNl === -1`（尾部是尚未落盘的超长单行）时既不前进也不短路，每个轮询
 * 周期把同一段重新 alloc + 读 + 解码 + 丢弃。
 *
 * 本 selftest 钉住三条不变量：
 *   a) 首读有界：只读文件末尾 LOG_TAIL_SCAN_MAX_BYTES（默认 8MB），truncated=true，
 *      并回报**实际扫描起点**（scannedFromBytes）——用 /proc/self/io 的 rchar 增量
 *      证明真的没读全文件（不是"只返回尾部"但背后照读 32MB）。
 *   b) 增量无进展短路：尾部超长单行且文件没长时，offset 不前进、也不重复读
 *      （读次数计数证明）；单行超过单次上限时改为单调推进，不再无限重读。
 *   c) 最后一行无换行时不丢数据：offset 停在最后一个 \n 之后，补齐换行后整行交付。
 *
 * 为什么增量逻辑是本文件的 SYNC 副本：`readLogIncremental` 住在 ipc-handlers.ts，
 * 该文件顶层 import electron，裸 node 下加载即失败（与 log-incremental.selftest.ts /
 * log-tail.selftest.ts 同一处置）。副本与生产实现逐字对齐，并由文末 SOURCE GUARD
 * 直接钉住 ipc-handlers.ts 里的实现片段——任一侧漂移（改回无界 alloc / 去掉短路）
 * 立即变红。`scanLogTail` 是纯 Node 模块，本文件**直接 import 真实现**，无副本。
 *
 * Run: cd apps/executor-desktop && node src/main/log-tail-scan.selftest.mjs
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  LOG_INCREMENTAL_MAX_BYTES,
  LOG_TAIL_MAX_LINES,
  LOG_TAIL_SCAN_MAX_BYTES,
  scanLogTail,
} from './log-tail-scan.ts';

// ── SYNC：与 src/main/ipc-handlers.ts 的 readLogIncremental 等价实现 ──
// 与生产实现逐字对齐；唯一的增量是 readSyncs 计数与 peekedBytes 短路分支上的
// 「是否真的没读」断言用计数器（生产侧只看行为，计数在副本里做）。
const logCursors = new Map();
let readSyncs = 0;

function readLogIncremental(filePath, fromLine) {
  try {
    const { size } = fs.statSync(filePath);
    let cursor = logCursors.get(filePath);
    let freshCursor = false;
    if (!cursor || size < cursor.offset) {
      cursor = { offset: 0, totalLines: 0 };
      logCursors.set(filePath, cursor);
      freshCursor = true;
    }
    if (fromLine === 0 && cursor.totalLines !== 0) {
      cursor = { offset: 0, totalLines: 0 };
      logCursors.set(filePath, cursor);
      freshCursor = true;
    }
    if (fromLine === 0 && (freshCursor || cursor.totalLines === 0)) {
      const scan = scanLogTail(filePath);
      if (scan) {
        cursor.offset = scan.consumedBytes;
        cursor.totalLines = scan.totalLines;
        cursor.peekedBytes = scan.consumedBytes;
        return {
          lines: scan.lines,
          totalLines: scan.totalLines,
          truncated: scan.truncated,
          ...(scan.truncated ? { truncatedFrom: scan.scannedFromBytes } : {}),
        };
      }
    }
    if (fromLine > cursor.totalLines) {
      const scan = scanLogTail(filePath);
      if (!scan) {
        return { lines: [], totalLines: 0, missing: true };
      }
      cursor.offset = scan.consumedBytes;
      const total = Math.max(cursor.totalLines, scan.totalLines);
      cursor.totalLines = total;
      cursor.peekedBytes = scan.consumedBytes;
      const skip = Math.max(0, fromLine - (scan.totalLines - scan.lines.length));
      return {
        lines: scan.lines.slice(skip),
        totalLines: total,
        truncated: scan.truncated,
        ...(scan.truncated ? { truncatedFrom: scan.scannedFromBytes } : {}),
      };
    }

    const pending = size - cursor.offset;
    if (pending <= 0) {
      return { lines: [], totalLines: cursor.totalLines };
    }
    const peeked = cursor.peekedBytes ?? 0;
    if (peeked >= size && peeked > cursor.offset) {
      return { lines: [], totalLines: cursor.totalLines };
    }
    const length = Math.min(pending, LOG_INCREMENTAL_MAX_BYTES);
    const fd = fs.openSync(filePath, 'r');
    let chunk;
    try {
      const buf = Buffer.allocUnsafe(length);
      readSyncs += 1;
      const read = fs.readSync(fd, buf, 0, length, cursor.offset);
      chunk = buf.subarray(0, read).toString('utf-8');
    } finally {
      fs.closeSync(fd);
    }

    const lastNl = chunk.lastIndexOf('\n');
    if (lastNl === -1) {
      if (length < pending) {
        cursor.offset += Buffer.byteLength(chunk, 'utf-8');
        cursor.peekedBytes = cursor.offset;
        return { lines: [], totalLines: cursor.totalLines, truncated: true }; // mutation-residue-ok: 夹具断言超长行场景的确定性返回值
      }
      cursor.peekedBytes = size;
      return { lines: [], totalLines: cursor.totalLines };
    }
    const consumable = chunk.slice(0, lastNl);
    const newLines = consumable.split('\n').filter((l) => l.length > 0);

    cursor.offset += Buffer.byteLength(chunk.slice(0, lastNl + 1), 'utf-8');
    cursor.totalLines += newLines.length;
    cursor.peekedBytes = cursor.offset;

    const skip = Math.max(0, fromLine - (cursor.totalLines - newLines.length));
    return { lines: newLines.slice(skip), totalLines: cursor.totalLines };
  } catch {
    return { lines: [], totalLines: 0, missing: true };
  } finally {
    while (logCursors.size > 64) {
      const oldest = logCursors.keys().next();
      if (oldest.done) break;
      logCursors.delete(oldest.value);
    }
  }
}

// ── 工具 ─────────────────────────────────────────────────────────────
/** Linux 有效读字节计数（rchar）：用来证明「只读了尾部」不是嘴上说说。 */
function ioRchar() {
  try {
    const text = fs.readFileSync('/proc/self/io', 'utf-8');
    const m = /^rchar:\s*(\d+)$/m.exec(text);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

function bytesToMb(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-logtailscan-'));
const stats = [];
function report(name, value) {
  stats.push(`${name}: ${value}`);
}

try {
  // ── a) 32MB 假日志：首读只读 8MB、truncated=true、回报实际起点 ──────────
  {
    const f = path.join(dir, 'app-32mb.log');
    const line = (i) =>
      `[2026-12-01T00:00:00.000Z] [info] worker#${String(i % 97).padStart(2, '0')} tick ${String(i).padStart(8, '0')} ` +
      'payload-0123456789abcdef0123456789abcdef0123456789abcdef\n';
    // 一行约 130B ⇒ 32MB ≈ 25 万行；按 1MB 块写入，避免脚本自己占几百 MB 堆。
    const perBlock = 4096;
    let i = 0;
    const fdW = fs.openSync(f, 'w');
    try {
      while (fs.fstatSync(fdW).size < 32 * 1024 * 1024) {
        let block = '';
        for (let k = 0; k < perBlock; k++) block += line(i++);
        fs.writeSync(fdW, block);
      }
    } finally {
      fs.closeSync(fdW);
    }
    const size = fs.statSync(f).size;
    const totalFileLines = i; // 每行都以 \n 结尾
    assert.ok(size >= 31 * 1024 * 1024 && size < 40 * 1024 * 1024, `夹具应为 ~32MB，实际 ${bytesToMb(size)}MB`);

    const before = ioRchar();
    const t0 = process.hrtime.bigint();
    const scan = scanLogTail(f);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const after = ioRchar();
    assert.ok(scan, '32MB 文件必须能正常扫描');

    // 不变量：只扫尾部窗口。
    assert.strictEqual(scan.truncated, true, '有界尾读必须如实上报 truncated=true');
    assert.strictEqual(scan.totalLinesEstimated, true, '有界尾读的 totalLines 是估算值，必须标记');
    assert.ok(
      scan.scannedFromBytes >= size - LOG_TAIL_SCAN_MAX_BYTES,
      `扫描起点不得早于 size-8MB（实际起点 ${scan.scannedFromBytes}，size=${size}）`,
    );
    assert.ok(
      scan.scannedFromBytes <= size - LOG_TAIL_SCAN_MAX_BYTES + 128,
      `扫描起点应贴住 size-8MB（行边界对齐最多多跳一行，实际 ${scan.scannedFromBytes}）`,
    );
    assert.strictEqual(scan.consumedBytes, size, '游标偏移必须落在 EOF（文件以 \\n 结尾）');
    assert.strictEqual(scan.lines.length, LOG_TAIL_MAX_LINES, '尾窗行数上限必须生效');
    assert.strictEqual(scan.lines[scan.lines.length - 1], line(totalFileLines - 1).slice(0, -1), '末行内容错位');
    // 估算精度：本夹具行长均匀，估算值与真实行数应在 5% 内。
    const errPct = Math.abs(scan.totalLines - totalFileLines) / totalFileLines;
    assert.ok(
      errPct < 0.05,
      `totalLines 估算偏差过大：估 ${scan.totalLines} vs 实 ${totalFileLines}（${(errPct * 100).toFixed(1)}%）`,
    );

    // 真的只读了 8MB 左右（不是"只返回尾部但背后照读全文件"）。
    if (before !== null && after !== null) {
      const readBytes = after - before;
      assert.ok(
        readBytes < 16 * 1024 * 1024,
        `首读实际读取 ${bytesToMb(readBytes)}MB，远超 8MB 窗口（仍在全量扫）`,
      );
      assert.ok(readBytes >= 7 * 1024 * 1024, `首读只读了 ${bytesToMb(readBytes)}MB，尾窗不完整`);
      report('32MB 首读读取量', `${bytesToMb(readBytes)}MB (窗口 8MB，全文件 32MB)`);
    } else {
      report('32MB 首读读取量', '/proc/self/io 不可用，仅断言 scannedFromBytes');
    }
    report('32MB 首读耗时', `${ms.toFixed(1)}ms`);
    report('32MB 估算行数', `估 ${scan.totalLines} / 实 ${totalFileLines}`);
  }

  // ── a2) 小于窗口的文件：行为必须与改前完全一致（向后兼容锚点）──────────
  {
    const f = path.join(dir, 'small.log');
    fs.writeFileSync(f, 'l1\n\nl2\nl3\n');
    const scan = scanLogTail(f);
    assert.ok(scan);
    assert.deepStrictEqual(scan.lines, ['l1', 'l2', 'l3'], '小文件尾窗应等于全文件');
    assert.strictEqual(scan.totalLines, 3, '小文件 totalLines 仍是精确值');
    assert.strictEqual(scan.totalLinesEstimated, false, '未截断时不得标记估算');
    assert.strictEqual(scan.truncated, false);
    assert.strictEqual(scan.scannedFromBytes, 0, '未截断时必须从头扫（起点 0）');
    assert.strictEqual(scan.consumedBytes, fs.statSync(f).size, '游标必须落在 EOF');
  }

  // ── a3) 自定义窗口：把 1MB 上限套在 32MB 文件上（默认窗口的可复现缩小版）──
  {
    const f = path.join(dir, 'app-window1mb.log');
    const rows = [];
    for (let i = 0; i < 40000; i++) rows.push(`row-${String(i).padStart(6, '0')}-${'x'.repeat(40)}`);
    fs.writeFileSync(f, rows.join('\n') + '\n');
    const size = fs.statSync(f).size;
    const scan = scanLogTail(f, LOG_TAIL_MAX_LINES, 1024 * 1024);
    assert.ok(scan);
    assert.strictEqual(scan.truncated, true);
    assert.ok(scan.scannedFromBytes >= size - 1024 * 1024, '自定义窗口起点错位');
    assert.strictEqual(scan.consumedBytes, size);
    assert.strictEqual(scan.lines[scan.lines.length - 1], rows[rows.length - 1], '窗口内末行错位');
    assert.strictEqual(scan.lines.length, LOG_TAIL_MAX_LINES, '尾窗行数上限');
  }

  // ── b) 增量：尾部超长单行 + 文件不再长 ⇒ 不前进、不重读 ────────────────
  {
    const f = path.join(dir, 'inc-pending.log');
    fs.writeFileSync(f, 'first\n');
    let r = readLogIncremental(f, 0);
    assert.deepStrictEqual(r.lines, ['first'], '首读必须交付首行');
    assert.strictEqual(r.totalLines, 1);
    const offsetAfterFirst = logCursors.get(f).offset;
    assert.strictEqual(offsetAfterFirst, 6);

    // 追加一段没有换行的半行（< 单次上限）——不能交付，也不能推进 offset。
    fs.appendFileSync(f, 'B'.repeat(256 * 1024));
    readSyncs = 0;
    r = readLogIncremental(f, 1);
    assert.deepStrictEqual(r.lines, [], '未终结的半行不得交付');
    assert.strictEqual(logCursors.get(f).offset, offsetAfterFirst, '半行 case：offset 不得前进');
    const readsFirstPoll = readSyncs;
    assert.strictEqual(readsFirstPoll, 1, '首次探测必须读一次');

    // 文件没长：再轮询两次 —— 一次读都不该发生（原实现每轮重读同一段）。
    r = readLogIncremental(f, 1);
    r = readLogIncremental(f, 1);
    assert.deepStrictEqual(r.lines, []);
    assert.strictEqual(readSyncs, readsFirstPoll, '无新数据时不得重读（读次数必须为 0）');
    assert.strictEqual(logCursors.get(f).offset, offsetAfterFirst, '无新数据时 offset 不得前进');

    // 补齐换行：整行一次交付，offset 落到 EOF（不丢字节、不重复行）。
    fs.appendFileSync(f, '\n');
    r = readLogIncremental(f, 1);
    assert.strictEqual(r.lines.length, 1, '半行补齐后必须交付一行');
    assert.strictEqual(r.lines[0], 'B'.repeat(256 * 1024), '半行内容不得丢失/截断');
    assert.strictEqual(r.totalLines, 2);
    assert.strictEqual(logCursors.get(f).offset, fs.statSync(f).size, 'offset 必须落到 EOF');
  }

  // ── b2) 增量：单行超过单次读上限 ⇒ 窗口满即推进（不无限重读同一窗口）──
  // 语义：满窗口（4MB）内仍无换行 ⇒ 判定为超长行的中段，丢弃并推进 offset
  // （进度必须单调，否则永远停摆）；剩余不足一个窗口时按 b) 的口径保留半行、
  // 不再重读。该行最终落盘时只交付「最后一个窗口之后」的尾部——超长行本就
  // 不可能完整过桥，用 truncated 让 UI 如实提示。
  {
    const f = path.join(dir, 'inc-overlong.log');
    fs.writeFileSync(f, 'head\n');
    readLogIncremental(f, 0); // 先让游标落在 'head\n' 之后（offset=5）
    const overlong = LOG_INCREMENTAL_MAX_BYTES + 2 * 1024 * 1024;
    fs.appendFileSync(f, 'C'.repeat(overlong));
    const total = fs.statSync(f).size;

    readSyncs = 0;
    let r = readLogIncremental(f, 1);
    const afterFirst = logCursors.get(f).offset;
    assert.strictEqual(afterFirst, 5 + LOG_INCREMENTAL_MAX_BYTES, '满窗口无换行时必须推进恰好一个上限');
    assert.strictEqual(readSyncs, 1, '首轮只读一次，且读量不超过上限');
    assert.strictEqual(r.truncated, true, '超长行丢弃必须能被 UI 感知（truncated）');
    assert.deepStrictEqual(r.lines, [], '中段不得当行交付');

    // 剩余 2MB（不足一个上限）：保留为半行、offset 不前进。
    r = readLogIncremental(f, r.totalLines);
    const afterSecond = logCursors.get(f).offset;
    assert.strictEqual(afterSecond, afterFirst, '剩余不足一个上限时不得丢弃（offset 不前进）');
    assert.deepStrictEqual(r.lines, []);

    // 文件没再长：一次读都不发生（原实现每轮重读同一批字节）。
    readSyncs = 0;
    readLogIncremental(f, r.totalLines);
    readLogIncremental(f, r.totalLines);
    assert.strictEqual(readSyncs, 0, '超长行未落盘时不得重复读');

    // 补齐换行：尾部（4MB 之后的 2MB）作为一行交付，其后的行正常。
    fs.appendFileSync(f, '\nafter\n');
    r = readLogIncremental(f, r.totalLines);
    assert.strictEqual(r.lines.length, 2, '补齐后应交付「超长行尾部」+ 后续行（断言不带巨型字符串）');
    assert.strictEqual(r.lines[0].length, total - afterSecond, '超长行尾部长度错位（丢了前缀之后的字节）');
    assert.strictEqual(r.lines[0][0], 'C');
    assert.strictEqual(r.lines[1], 'after', '超长行之后的行必须正常交付');
    report('超长行轮询', `满窗口推进 1 次（${bytesToMb(LOG_INCREMENTAL_MAX_BYTES)}MB），余量保留 ${bytesToMb(total - afterSecond)}MB`);
  }

  // ── c) 最后一行无换行时不丢数据（首读 + 增量两条路径）─────────────────
  {
    const f = path.join(dir, 'no-tail-newline.log');
    fs.writeFileSync(f, 'l1\nl2\nunterminated-tail');
    const scan = scanLogTail(f);
    assert.ok(scan);
    assert.deepStrictEqual(scan.lines, ['l1', 'l2'], '未终结的尾行不得提前交付');
    assert.strictEqual(scan.totalLines, 2);
    assert.strictEqual(scan.consumedBytes, 6, 'offset 必须停在最后一个 \\n 之后');
    assert.strictEqual(scan.truncated, false, '小文件未截断');

    // 增量路径同一口径：补齐换行后整行交付，一个字节都不丢。
    let r = readLogIncremental(f, 0);
    assert.deepStrictEqual(r.lines, ['l1', 'l2']);
    assert.strictEqual(r.totalLines, 2);
    fs.appendFileSync(f, '-done\n');
    r = readLogIncremental(f, r.totalLines);
    assert.deepStrictEqual(r.lines, ['unterminated-tail-done'], '半行补齐后内容必须完整（不丢前缀）');
    assert.strictEqual(r.totalLines, 3);
    assert.strictEqual(logCursors.get(f).offset, fs.statSync(f).size);
  }

  // ── c2) 增量单次上限：一次追加远大于上限时逐窗口交付、不丢不重 ─────────
  // 场景是「轮询间隔内 app.log 暴涨」：游标已在文件中部，一次追加 12MB。
  {
    const f = path.join(dir, 'inc-burst.log');
    fs.writeFileSync(f, 'seed\n');
    let fromLine = readLogIncremental(f, 0).totalLines; // 游标先落到 'seed\n' 之后
    const written = [];
    const CHUNK = 200 * 1024; // 每行 200KB ⇒ 4MB 上限下每轮约 20 行
    for (let i = 0; i < 60; i++) written.push(`burst-${i}-${'z'.repeat(CHUNK - 20)}`);
    fs.appendFileSync(f, written.join('\n') + '\n');

    const got = [];
    let rounds = 0;
    let maxReadBytes = 0;
    for (;;) {
      const before = logCursors.get(f).offset;
      const res = readLogIncremental(f, fromLine);
      got.push(...res.lines);
      fromLine = res.totalLines;
      maxReadBytes = Math.max(maxReadBytes, logCursors.get(f).offset - before);
      rounds += 1;
      if (logCursors.get(f).offset >= fs.statSync(f).size) break;
      assert.ok(rounds < 20, '逐窗口消费未收敛');
    }
    assert.ok(rounds > 1, '超过单次上限时必须分多轮交付（说明上限没生效）');
    assert.ok(
      maxReadBytes <= LOG_INCREMENTAL_MAX_BYTES,
      `单轮消费 ${bytesToMb(maxReadBytes)}MB 越过单次上限`,
    );
    assert.strictEqual(got.length, written.length, `突发追加丢行/重复（${got.length}/${written.length}）`);
    for (let i = 0; i < written.length; i++) {
      assert.strictEqual(got[i].length, written[i].length, `第 ${i} 行长度错位`);
      assert.ok(got[i].startsWith(`burst-${i}-`), `第 ${i} 行内容错位（行序漂移）`);
    }
    report('12MB 突发追加', `${rounds} 轮交付 ${written.length} 行，单轮最大 ${bytesToMb(maxReadBytes)}MB`);
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── SOURCE GUARD：ipc-handlers.ts 必须仍走「有界尾读 + 增量上限 + 无进展短路」──
// 副本与生产的一致性靠这里钉住：任一侧漂移（改回无界 allocUnsafe(size) / 去掉
// peekedBytes 短路 / 首读回到全量扫描）立即变红。
const here = path.dirname(new URL(import.meta.url).pathname);
const ipcSource = fs.readFileSync(path.join(here, 'ipc-handlers.ts'), 'utf-8');
for (const needle of [
  // 首读尾窗的接线锚点保持原样（log-tail.selftest.ts 的 SYNC GUARD 逐字钉住）；
  // 上限常量另起一行 import，不合并进那行。
  "import { scanLogTail } from './log-tail-scan';",
  "import { LOG_INCREMENTAL_MAX_BYTES } from './log-tail-scan';",
  'pending = size - cursor.offset',
  'Math.min(pending, LOG_INCREMENTAL_MAX_BYTES)',
  'const peeked = cursor.peekedBytes ?? 0',
  'if (peeked >= size && peeked > cursor.offset) {',
  'cursor.peekedBytes = size;',
  'const scan = scanLogTail(filePath);',
  'const lastNl = chunk.lastIndexOf',
  'cursor.offset += Buffer.byteLength',
  'truncated: scan.truncated',
  'truncatedFrom: scan.scannedFromBytes',
]) {
  assert.ok(ipcSource.includes(needle), `SOURCE GUARD: ipc-handlers.ts 缺少有界读实现片段: ${needle}`);
}
// 首读/重建分支不得回到 readFileSync 全量整读（发现 8 的原始形态）。
const readFnStart = ipcSource.indexOf('function readLogIncremental(');
assert.ok(readFnStart !== -1, 'SOURCE GUARD: 找不到 readLogIncremental');
const readFnEnd = ipcSource.indexOf('function readLastLines(', readFnStart);
assert.ok(readFnEnd > readFnStart, 'SOURCE GUARD: 找不到 readLogIncremental 的结束边界');
// 负断言只看**代码**：注释里提到旧实现（readFileSync 整读）是留证，不是回归。
const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const readFnBody = stripComments(ipcSource.slice(readFnStart, readFnEnd));
assert.ok(!readFnBody.includes('readFileSync'), 'SOURCE GUARD: readLogIncremental 内仍有 readFileSync 整读');
assert.ok(
  !/Buffer\.allocUnsafe\(\s*(?:size\s*-\s*cursor\.offset|pending)\s*\)/.test(readFnBody),
  'SOURCE GUARD: 增量分支退回了无上界的 allocUnsafe(待读字节)',
);

console.log('log-tail-scan selftest: all assertions passed');
for (const line of stats) console.log(`  · ${line}`);
