/**
 * 审计报告渲染（`summary.md`）—— 从 `scripts/console-audit.mjs` 外提。
 *
 * 为什么单独成文件：`console-audit.mjs` 的非注释行越过 900 行阈值（本轮实测
 * 1004）。本段是报告渲染的**纯函数集**：没有 I/O、没有 chromium、没有
 * `page.evaluate`，只吃 `meta` / `rows` 两个入参并返回 Markdown 文本。外提之后
 * 主脚本只剩 CLI 解析、用例编排与文件落盘。
 *
 * 口径逐字保留：CHECK_WEIGHT 的七个权重值、pageWorst 的「前两项」
 * （`slice(0, 2)`）、rankPages 的三级排序、renderSummary 的每一行 Markdown
 * 文案与表列顺序、unstable 行的单列提示、contrast 噪声说明——全部原样搬移。
 *
 * 判定项键集与中文名来自 `./console-audit-constants.mjs`（与主脚本同一事实源）。
 * 本次启用的判定项子集（`--only` 的结果）由主脚本作为第三参传入——本文件不读
 * argv，避免同一参数在两处被解析出不同结果。
 */
import { ALL_CHECKS, CHECK_LABEL } from './console-audit-constants.mjs';

// 渲染：summary.md（按页面聚合）+ 控制台进度
// ─────────────────────────────────────────────────────────────────────────────
export const fmtPct = (n, d) => (d === 0 ? '—' : `${Math.round((n / d) * 100)}%`);

/**
 * 严重度权重：用来给「Top 10 问题页」排序。单纯按失败行数会让 30 个页面并列
 * 在 8/8 上（每页 8 行全部失败），排名没有信息量。权重按「用户能感知的程度」定：
 *   errors > hScroll > overlaps > h1 > clipped > tiny > contrast
 * contrast 最低——它本身是辅助信号，噪声大。
 */
export const CHECK_WEIGHT = {
  errors: 100,
  hScroll: 80,
  overlaps: 60,
  h1: 50,
  clipped: 30,
  tiny: 20,
  contrast: 5,
};

/** 每页最差项：按「严重度×次数」排序后取前两个，名字带权重排序而非纯次数。 */
export function pageWorst(row) {
  const cnt = Object.entries(row.failByCheck)
    .filter(([, v]) => v > 0)
    .sort((a, b) => (CHECK_WEIGHT[b[0]] || 0) * b[1] - (CHECK_WEIGHT[a[0]] || 0) * a[1]);
  if (cnt.length === 0) return '—';
  return cnt.slice(0, 2).map(([k, v]) => `${CHECK_LABEL[k]}(${v})`).join(' · ');
}

export function rankPages(rows) {
  const byPage = new Map();
  for (const r of rows) {
    if (!byPage.has(r.page)) {
      byPage.set(r.page, {
        page: r.page,
        url: r.url,
        rows: 0, failedRows: 0,
        failByCheck: Object.fromEntries(ALL_CHECKS.map((c) => [c, 0])),
        worstViewport: '—', worstViewportFails: 0,
        h1Sizes: new Set(), h1Counts: new Set(),
        structure: { cxCard: 0, cxKpi: 0, antCard: 0, antTable: 0, cxPageHead: 0 },
        structureByViewport: {},
        contrastAux: 0,
      });
    }
    const p = byPage.get(r.page);
    p.rows += 1;
    if (r.failCount > 0) p.failedRows += 1;
    for (const c of r.fails) p.failByCheck[c] += 1;
    // 严重度分：逐行累加「权重 × 该行该项失败」，固定视口/主题下的排名不受并列影响
    p.severity = (p.severity || 0) + r.fails.reduce((s, c) => s + (CHECK_WEIGHT[c] || 1), 0);
    p.contrastAux += r.counts.contrast;
    p.h1Sizes.add(r.h1.sizes.map((s) => `${s}`).join('/') || 'none');
    p.h1Counts.add(r.h1.count);
    // structure 取「各视口/主题下最大值」：移动端常隐藏卡片/表格，取 max 才代表
    // 「这页是否已用 V5 词汇实现」，取最后一次会随遍历顺序漂移。
    for (const k of Object.keys(p.structure)) {
      p.structure[k] = Math.max(p.structure[k], r.structure[k] || 0);
    }
    if (!p.structureByViewport[r.viewport]) {
      p.structureByViewport[r.viewport] = { ...r.structure };
    }
    const vpFails = r.failCount;
    if (vpFails > p.worstViewportFails) {
      p.worstViewportFails = vpFails;
      p.worstViewport = `${r.viewport}/${r.mode}`;
    }
  }
  return [...byPage.values()]
    // 分隔符不能用 ' | '：该值会进 Markdown 表格单元格，竖线会切断表格列。
    .map((p) => ({ ...p, worst: pageWorst(p), h1Sizes: [...p.h1Sizes].join('、'), h1Counts: [...p.h1Counts].sort().join(',') }))
    // 排序：严重度分优先（避免 8/8 并列），再按失败行数、最差视口
    .sort((a, b) => (b.severity || 0) - (a.severity || 0) || b.failedRows - a.failedRows || b.worstViewportFails - a.worstViewportFails);
}

export function renderSummary(meta, rows, CHECKS) {
  const perPage = rankPages(rows);
  const totalFails = rows.reduce((s, r) => s + r.failCount, 0);
  const failedRows = rows.filter((r) => r.failCount > 0).length;
  const byCheck = Object.fromEntries(
    ALL_CHECKS.map((c) => [c, rows.filter((r) => r.verdict[c]).length]),
  );
  const L = [];
  L.push('# 全中台浏览器审计 — summary');
  L.push('');
  L.push(`- 生成时间：${meta.generatedAt}`);
  L.push(`- 基座 URL：${meta.baseUrl}`);
  L.push(`- 用例：${meta.pages} 页 × ${meta.viewports.length} 视口 × ${meta.modes.length} 主题 = **${meta.total}** 次访问`);
  L.push(`- 视口：${meta.viewports.join(', ')}　主题：${meta.modes.join(', ')}`);
  L.push(`- 判定项：${CHECKS.map((c) => CHECK_LABEL[c]).join('、')}（structure 仅计数不计失败）`);
  L.push(`- 结果：**${rows.length - failedRows}/${rows.length} 行通过**，失败行 ${failedRows}，失败项合计 ${totalFails}`);
  L.push('');
  L.push('## 判定项失败行数（每条独立计数）');
  L.push('');
  L.push('| 判定项 | 失败行 | 占比 | 说明 |');
  L.push('| --- | ---: | ---: | --- |');
  const NOTE = {
    hScroll: 'documentElement 横向溢出 >1px',
    overlaps: '可见交互元素两两相交 >2px',
    tiny: '可见 leaf 文本 <11px',
    clipped: 'overflow 裁切且含文本',
    errors: 'pageerror + console.error（已滤噪声）',
    h1: '可见 h1 数量 ≠ 1',
    contrast: 'WCAG 对比度不足（**辅助信号**，见噪声说明）',
  };
  for (const c of CHECKS) L.push(`| ${CHECK_LABEL[c]} | ${byCheck[c]} | ${fmtPct(byCheck[c], rows.length)} | ${NOTE[c]} |`);
  L.push('');
  L.push('## Top 10 问题页（按严重度加权排序：errors > hScroll > overlaps > h1 > clipped > tiny > contrast）');
  L.push('');
  L.push('| # | 页面 | 路径 | 失败行/总行 | 最差视口 | 最差项 | h1 字号 | cx-card | cx-kpi | ant-table |');
  L.push('| ---: | --- | --- | ---: | --- | --- | --- | ---: | ---: | ---: |');
  perPage.slice(0, 10).forEach((p, i) => {
    L.push(`| ${i + 1} | ${p.page} | ${p.url} | ${p.failedRows}/${p.rows} | ${p.worstViewport} | ${p.worst} | ${p.h1Sizes} | ${p.structure.cxCard} | ${p.structure.cxKpi} | ${p.structure.antTable} |`);
  });
  L.push('');
  L.push('## 全页面聚合表');
  L.push('');
  L.push('| 页面 | 路径 | 失败行 | 溢出 | 重叠 | 小字 | 裁切 | 错误 | h1 | 对比度 | h1 字号 | cx-card | cx-kpi | ant-card | ant-table | cx-page-head |');
  L.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |');
  for (const p of perPage) {
    L.push(
      `| ${p.page} | ${p.url} | ${p.failedRows}/${p.rows} | ${p.failByCheck.hScroll} | ${p.failByCheck.overlaps} | ${p.failByCheck.tiny} | ${p.failByCheck.clipped} | ${p.failByCheck.errors} | ${p.failByCheck.h1} | ${p.contrastAux} | ${p.h1Sizes} | ${p.structure.cxCard} | ${p.structure.cxKpi} | ${p.structure.antCard} | ${p.structure.antTable} | ${p.structure.cxPageHead} |`,
    );
  }
  L.push('');
  L.push('## V5 词汇迁移度（structure 计数，不计失败）');
  L.push('');
  const migrated = perPage.filter((p) => p.structure.cxCard + p.structure.cxKpi > 0).length;
  L.push(`- 已出现 .cx-card / .cx-kpi 的页面：**${migrated}/${perPage.length}**`);
  L.push(`- 仍以 .ant-card 为主的页面：${perPage.filter((p) => p.structure.antCard > 0 && p.structure.cxCard === 0).map((p) => p.page).join(', ') || '（无）'}`);
  L.push('');
  // 环境不干净的行单列：这些行的失败项不可作为缺陷证据
  const unstableRows = rows.filter((r) => r.unstable);
  if (unstableRows.length) {
    L.push('## ⚠ 环境不干净（采集时页面仍是空壳 / vite 遮罩，等满超时）');
    L.push('');
    L.push(`共 ${unstableRows.length} 行，其失败项**不可作为缺陷证据**。常见原因：跑审计时有别的进程在改源码，vite 触发整页重载。`);
    L.push('建议：等改动落盘、dev server 静置后重跑这几行（`--pages` 过滤）。');
    L.push('');
    L.push('| 用例 | bodyChars | settle(ms) | 失败项 |');
    L.push('| --- | ---: | ---: | --- |');
    for (const r of unstableRows) {
      L.push(`| ${r.tag} | ${r.bodyChars} | ${r.settleMs ?? '—'} | ${r.fails.join(', ') || '（无）'} |`);
    }
    L.push('');
  }

  L.push('## 页头尺度（h1 字号）— 「页头尺度统一」验收口径');
  L.push('');
  L.push('> 要求：每页**恰好 1 个可见 h1**，且字号收敛到设计令牌（当前基线 26px / 22px / 24px 三档）。');
  L.push('> 「h1 数量」计入失败项；「字号分散」只记录，不判失败（供人工定档）。');
  L.push('');
  L.push('| 页面 | h1 数量(去重) | h1 字号(去重) | 判定 |');
  L.push('| --- | --- | --- | --- |');
  for (const p of perPage) {
    const okCount = p.h1Counts === '1';
    const sizes = p.h1Sizes.split('、');
    const tierNote = sizes.length > 1 ? `跨视口不一致(${sizes.length} 档)` : '';
    L.push(`| ${p.page} | ${p.h1Counts} | ${p.h1Sizes} | ${okCount ? '✓ 数量合规' : '✗ 数量不合规'}${tierNote ? ` · ${tierNote}` : ''} |`);
  }
  L.push('');
  const allSizes = [...new Set(perPage.flatMap((p) => p.h1Sizes.split('、').filter((s) => s && s !== 'none')))].sort();
  L.push(`- 全站出现的 h1 字号档位：**${allSizes.join(', ') || '（无）'}** —— 档位越少说明页头尺度越统一。`);
  const noH1 = perPage.filter((p) => p.h1Counts === '0').map((p) => p.page);
  const multiH1 = perPage.filter((p) => p.h1Counts.split(',').some((c) => Number(c) > 1)).map((p) => p.page);
  L.push(`- 缺失 h1 的页面：${noH1.join(', ') || '（无）'}`);
  L.push(`- 多个 h1 的页面：${multiH1.join(', ') || '（无）'}`);
  L.push('');
  L.push('## 附：contrast 为辅助信号');
  L.push('');
  L.push('对比度检测依赖 `getComputedStyle` 采样 —— 半透明叠层、背景图、渐变、antd 伪元素遮罩都会让「沿祖先链找到的第一个非透明背景」偏离真实视觉底色。');
  L.push('因此 contrast 项按「像素级噪声候选」对待：修复前请以截图为证，不要直接按行数排优先级。');
  L.push('');
  return L.join('\n');
}
