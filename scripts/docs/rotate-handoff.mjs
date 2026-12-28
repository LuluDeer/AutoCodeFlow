#!/usr/bin/env node
/**
 * AGENT_HANDOFF 滚动归档：把主文件里较早的交接段按月份滚入
 * `docs/archive/handoffs/agent-handoff-<YYYY-MM>.md`。
 *
 * 为什么需要它：`docs/AGENT_HANDOFF.md` 的「滚动归档规则」写在文件头，但**没有执行者**——
 * 规则只说「保留近 30 天」，而近 30 天里一天能写十几段，增量无界：2026-12-24 实测
 * 7518 行 / 1387KB（≈645k tokens），没有任何 agent 能一次读进来，只能 grep 找「本次交接」。
 * 规则漏掉的是**体积**这一维：时间窗口到了，文件照样能长到读不动。
 *
 * 判据（`scripts/docs/check-docs.mjs` 的 `budget`）只回答「超没超」；
 * 本脚本负责「超了怎么切」：
 *   1. 主文件 = 头（规则块 + 方向来源）+ 交接段（新的在上）+ 尾部归档索引；
 *   2. 从头开始累加，保留总量 ≤ `--max-kb`（默认 100KB）的新段，其余为待归档；
 *   3. 按段标题里的月份分组写入对应归档文件（同月已有文件则**前置**新段、重写头），
 *      归档正文**逐字保留**，只把相对链接按新位置重写：
 *        `x` / `./x`（相对 docs/）→ `../../x`
 *        `../x`（相对 docs/ 的仓库根写法）→ `../../../x`
 *      http(s) / `#anchor` / `/abs` 不动；代码围栏里的不碰；
 *   4. 主文件尾部的「历史交接归档」索引按归档目录实际内容重写。
 *
 * 用法：
 *   node scripts/docs/rotate-handoff.mjs                # 按默认 100KB 切
 *   node scripts/docs/rotate-handoff.mjs --max-kb=100   # 指定主文件预算
 *   node scripts/docs/rotate-handoff.mjs --dry-run      # 只打印将发生什么，不写盘
 *   node scripts/docs/rotate-handoff.mjs --root=<dir>   # 测试注入
 *
 * 幂等：主文件已经 ≤ 预算时什么都不做（exit 0）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainEntry } from "../lib/script-entry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..", "..");

export const HANDOFF_REL = "docs/AGENT_HANDOFF.md";
export const ARCHIVE_DIR_REL = "docs/archive/handoffs";
export const DEFAULT_MAX_BYTES = 100 * 1024;

export const ARCHIVE_HEADER_SENTINEL = "本文件是历史快照，不再更新";
const ARCHIVE_HEADING = "## 历史交接归档";
const SECTION_START = "## 本次交接";
const DATED_HEADING = /^## .*（(\d{4})-(\d{2})-(\d{2})/;

/** 把主文件拆成 head（头部说明）/ sections（按出现顺序，新的在前）/ tail（归档索引段）。 */
export function splitMain(text) {
  const tailAt = text.indexOf(ARCHIVE_HEADING);
  const body = tailAt >= 0 ? text.slice(0, tailAt) : text;
  const tail = tailAt >= 0 ? text.slice(tailAt) : "";
  const parts = body.split(/^(?=## 本次交接)/m);
  const head = parts[0];
  const sections = parts.slice(1);
  // 最后一段尾部可能挂着「---」分隔线，剥掉以免归档文件尾部多一条孤立分隔线
  if (sections.length) sections[sections.length - 1] = sections[sections.length - 1].replace(/\n---\s*$/, "\n");
  return { head, sections, tail };
}

/** 段标题里的日期（`## 本次交接（2026-12-20 · …）`）→ `YYYY-MM-DD` / null。 */
export function sectionDate(section) {
  const first = section.split("\n", 1)[0];
  const m = DATED_HEADING.exec(first);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** 按新位置重写一段正文里的相对链接（跳过代码围栏）。 */
export function rewriteLinks(sectionText) {
  const lines = sectionText.split("\n");
  const out = [];
  let fence = null;
  for (const line of lines) {
    const t = line.trimStart();
    if (fence) {
      out.push(line);
      if (t.startsWith(fence)) fence = null;
      continue;
    }
    if (t.startsWith("```") || t.startsWith("~~~")) {
      fence = t.startsWith("```") ? "```" : "~~~";
      out.push(line);
      continue;
    }
    out.push(line.replace(/\]\(([^)\s]+)\)/g, (all, dest) => `](${rewriteDest(dest)})`));
  }
  return out.join("\n");
}

/** 归档区位于 docs/archive/handoffs/：相对 docs/ 的链接前置 `../../`，仓库根写法前置 `../../../`。 */
export function rewriteDest(dest) {
  if (/^(https?:|mailto:|#|\/)/.test(dest)) return dest;
  const hashAt = dest.indexOf("#");
  const pathPart = hashAt >= 0 ? dest.slice(0, hashAt) : dest;
  const anchor = hashAt >= 0 ? dest.slice(hashAt) : "";
  if (pathPart.startsWith("../")) return `../../../${pathPart.slice(3)}${anchor}`;
  if (pathPart.startsWith("./")) return `../../${pathPart.slice(2)}${anchor}`;
  return `../../${pathPart}${anchor}`;
}

/** 把待归档段按月份分组（保持原顺序：新的在前）。 */
export function groupByMonth(sections) {
  const groups = new Map();
  for (const s of sections) {
    const date = sectionDate(s);
    const month = date ? date.slice(0, 7) : "unknown";
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(s);
  }
  return groups;
}

function archiveHeader(month, sections) {
  const dates = sections.map(sectionDate).filter(Boolean);
  const newest = dates[0];
  const oldest = dates[dates.length - 1];
  return [
    `# AutoCodeFlow Agent Handoff（历史归档：${month}）`,
    "",
    `> **${ARCHIVE_HEADER_SENTINEL}。** 本文件收录 ${sections.length} 段交接（${oldest} ~ ${newest}），由`,
    "> [`docs/AGENT_HANDOFF.md`](../../AGENT_HANDOFF.md) 滚动切分而来，保留用于追溯当时的决策与验证证据。",
    "> 当前活跃交接请回 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)。",
    ">",
    "> 归档理由：主文件长期 append-only 增长到读不动（2026-12 实测 1387KB / 7518 行），",
    "> 而接手时真正需要的是近期上下文，更早的段落属于历史证据。",
    "",
    "---",
    "",
    "",
  ].join("\n");
}

/**
 * 选一个**可写**的月度归档文件名。
 *
 * 为什么不复用已存在的月度文件：归档区一旦写盘就会进 git，而历史归档里难免留着
 * 早期（代号制之前）的真名。再往同一个文件里追加，等于把整份历史重新提交一遍——
 * 提交前的参考库泄漏检查按「改动文件全文」扫描，会把这些旧命中算成新命中，
 * 于是滚动归档永远做不了（R75 实测因此回退过一次）。所以：**已存在的月度文件只读**，
 * 同月再归档就另起一把 `agent-handoff-<YYYY-MM>-<n>.md`（n 从 2 起，取第一个不存在的）。
 */
export function pickArchiveFile(archiveDir, month) {
  const first = path.join(archiveDir, `agent-handoff-${month}.md`);
  if (!fs.existsSync(first)) return first;
  for (let n = 2; ; n++) {
    const next = path.join(archiveDir, `agent-handoff-${month}-${n}.md`);
    if (!fs.existsSync(next)) return next;
  }
}

/** 写一个月度归档文件（新文件；已有月度文件只读不追加）；正文逐字保留，只重写链接。 */
export function writeArchiveMonth(archiveDir, month, newSections) {
  const file = pickArchiveFile(archiveDir, month);
  const all = newSections.map(rewriteLinks);
  const body = archiveHeader(month, all) + all.join("").replace(/\s+$/, "") + "\n";
  return { file, count: newSections.length, total: all.length, body };
}

/** 按归档目录里实际存在的月度文件重建主文件尾部的「历史交接归档」索引。 */
export function buildArchiveIndex(archiveDir) {
  if (!fs.existsSync(archiveDir)) return "";
  const files = fs
    .readdirSync(archiveDir)
    .filter((f) => /^agent-handoff-\d{4}-\d{2}(-\d+)?\.md$/.test(f))
    .sort();
  if (!files.length) return "";
  const rows = files.map((f) => {
    const raw = fs.readFileSync(path.join(archiveDir, f), "utf8");
    const dates = raw
      .split("\n")
      .map((l) => DATED_HEADING.exec(l))
      .filter(Boolean)
      .map((m) => `${m[1]}-${m[2]}-${m[3]}`)
      .sort();
    const range = dates.length ? `${dates[0]} ~ ${dates[dates.length - 1]}` : "";
    return `- [${f}](archive/handoffs/${f})${range ? `（${range}）` : ""}`;
  });
  return [
    ARCHIVE_HEADING,
    "",
    "按月份滚动归档（原文逐字保留、只重写相对链接；归档区不再更新）：",
    "",
    ...rows,
    "",
    "（历史快照，仅供追溯；当前事实以本文件上半部分为准。）",
    "",
  ].join("\n");
}

const RULE_BLOCK = [
  "> **滚动归档规则**：本文件只保留「最近 30 天」且总量 **≤ 100KB**（先到为准，新的加在最上面）。",
  "> 超出后运行 `node scripts/docs/rotate-handoff.mjs`：较早段落按月份滚入",
  "> `docs/archive/handoffs/agent-handoff-<YYYY-MM>.md`，原文逐字保留、只重写相对链接。",
  "> 上限由 `scripts/docs/check-docs.mjs` 的 `budget` 判据把守（>140KB / 1200 行即判红）。不要删除历史段——归档，不是丢弃。",
];

/** 把 head 里的「滚动归档规则」段替换成当前口径（旧文件头可能是旧文案）。 */
export function refreshRuleBlock(head) {
  const lines = head.split("\n");
  const at = lines.findIndex((l) => l.includes("**滚动归档规则**"));
  if (at < 0) return head;
  let end = at + 1;
  while (end < lines.length && lines[end].startsWith("> ") && lines[end].trim() !== ">") end++;
  return [...lines.slice(0, at), ...RULE_BLOCK, ...lines.slice(end)].join("\n");
}

/**
 * 主入口：返回一份计划 / 结果，不做 IO 之外的事。
 * @returns {{changed:boolean, kept:number, archived:number, files:string[]}}
 */
export function rotate(root = REPO_ROOT, { maxBytes = DEFAULT_MAX_BYTES, dryRun = false } = {}) {
  const mainPath = path.join(root, HANDOFF_REL);
  const archiveDir = path.join(root, ARCHIVE_DIR_REL);
  const text = fs.readFileSync(mainPath, "utf8");
  const { head, sections, tail: _oldTail } = splitMain(text);

  // 预算是主文件的**最终**体积：头部规则块与尾部归档索引占掉的部分要先扣掉
  const reserve = Buffer.byteLength(refreshRuleBlock(head), "utf8") + 2048;
  const sectionBudget = Math.max(0, maxBytes - reserve);
  let kept = sections.length;
  let bytes = 0;
  for (let i = 0; i < sections.length; i++) {
    bytes += Buffer.byteLength(sections[i], "utf8");
    if (bytes > sectionBudget) {
      kept = i;
      break;
    }
  }
  if (kept === sections.length) {
    return { changed: false, kept, archived: 0, files: [] };
  }
  const keptSections = sections.slice(0, kept);
  const toArchive = sections.slice(kept);
  const groups = groupByMonth(toArchive);

  const files = [];
  for (const [month, part] of groups) {
    const res = writeArchiveMonth(archiveDir, month, part);
    files.push(path.relative(root, res.file));
    if (!dryRun) {
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.writeFileSync(res.file, res.body, "utf8");
    }
  }

  const newMain = [
    refreshRuleBlock(head),
    keptSections.join(""),
    "\n",
    buildArchiveIndex(archiveDir) || `${ARCHIVE_HEADING}\n`,
  ].join("");
  if (!dryRun) fs.writeFileSync(mainPath, newMain, "utf8");
  return { changed: true, kept, archived: toArchive.length, files };
}

function main(argv) {
  const arg = (name) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : undefined;
  };
  const root = arg("root") ? path.resolve(arg("root")) : REPO_ROOT;
  const maxKb = Number(arg("max-kb") ?? 100);
  if (!Number.isFinite(maxKb) || maxKb <= 0) {
    console.error("最大体积必须为正数（KB）");
    return 2;
  }
  const dryRun = argv.includes("--dry-run");
  const res = rotate(root, { maxBytes: maxKb * 1024, dryRun });
  if (!res.changed) {
    console.log(`主文件已在预算内（≤ ${maxKb}KB），无需归档。`);
    return 0;
  }
  const verb = dryRun ? "（dry-run，未写盘）" : "";
  console.log(
    `保留 ${res.kept} 段，归档 ${res.archived} 段 → ${res.files.join("、")} ${verb}`.trim(),
  );
  return 0;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
