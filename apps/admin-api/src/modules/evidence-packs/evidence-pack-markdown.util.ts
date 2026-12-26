import type { EvidencePackBundle } from "./evidence-pack.types";
import { redactEvidenceText } from "./evidence-pack-redact.util";

const MAX_TABLE_ROWS = 50;

function escCell(value: unknown, maxLen = 120): string {
  if (value === null || value === undefined) return "-";
  const safe =
    typeof value === "string"
      ? (redactEvidenceText(value) ?? value)
      : String(value);
  const raw = safe.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
  if (!raw) return "-";
  return raw.length > maxLen ? `${raw.slice(0, maxLen - 1)}…` : raw;
}

export interface RenderMarkdownSummaryInput {
  bundle: EvidencePackBundle;
  sha256: string;
  sizeBytes: number;
  retentionUntil: Date | null;
}

/**
 * 渲染人可读执行摘要（Markdown），供审计员 / 交接接收人直接审阅并随包归档。
 */
export function renderEvidencePackMarkdown(
  input: RenderMarkdownSummaryInput,
): string {
  const { bundle, sha256, sizeBytes, retentionUntil } = input;
  const lines: string[] = [];

  lines.push(`# 合规与交接证据包：${escCell(bundle.title, 160)}`);
  lines.push("");
  lines.push("## 1. 档案元数据与完整性指纹");
  lines.push("");
  lines.push("| 字段 | 值 |");
  lines.push("| --- | --- |");
  lines.push(
    `| 归档范围 | \`${bundle.scope.type}\` / \`${escCell(bundle.scope.id)}\` |`,
  );
  lines.push(
    `| 主体名称 | ${escCell(bundle.scope.resolvedLabel ?? "(未解析到名称)")} |`,
  );
  lines.push(
    `| 覆盖周期 | \`${bundle.period.start}\` 至 \`${bundle.period.end}\` |`,
  );
  lines.push(`| 生成时间 | \`${bundle.generatedAt}\` |`);
  lines.push(
    `| 生成人 | \`${escCell(bundle.actor.id)}\`${bundle.actor.username ? ` (${escCell(bundle.actor.username)})` : ""} |`,
  );
  lines.push(
    `| 保留截止 | ${retentionUntil ? `\`${retentionUntil.toISOString()}\`` : "未设定"} |`,
  );
  lines.push(`| 证据包大小 | ${sizeBytes} bytes (canonical JSON) |`);
  lines.push(`| SHA-256 指纹 | \`${sha256}\` |`);
  lines.push("");

  lines.push("## 2. 汇总统计");
  lines.push("");
  lines.push("| 维度 | 数量 | 采集状态 | 是否截断 |");
  lines.push("| --- | ---: | --- | --- |");
  lines.push(
    `| 会话记录 (Sessions) | ${bundle.summaryCounts.sessions} | ${bundle.sectionHealth.sessions} | ${bundle.truncated.sessions ? "是" : "否"} |`,
  );
  lines.push(
    `| 交付物清单 (Deliverables) | ${bundle.summaryCounts.deliverables} | ${bundle.sectionHealth.deliverables} | ${bundle.truncated.deliverables ? "是" : "否"} |`,
  );
  lines.push(
    `| 审批与裁决 (Approvals) | ${bundle.summaryCounts.approvals} | ${bundle.sectionHealth.approvals} | ${bundle.truncated.approvals ? "是" : "否"} |`,
  );
  lines.push(
    `| 审计事件 (Audit Events) | ${bundle.summaryCounts.auditEvents} | ${bundle.sectionHealth.auditEvents} | ${bundle.truncated.auditEvents ? "是" : "否"} |`,
  );
  lines.push(
    `| 成本汇总 (Cost Summary) | $${bundle.costSummary.stepCostUsd.toFixed(6)} USD | ${bundle.sectionHealth.costSummary} | - |`,
  );
  lines.push("");

  if (bundle.degradedSections.length > 0) {
    lines.push("## ⚠ 降级提示（部分数据源读取失败，已容错归档）");
    lines.push("");
    for (const item of bundle.degradedSections) {
      lines.push(
        `- **${escCell(item.section)}**: ${escCell(item.reason, 240)}`,
      );
    }
    lines.push("");
  }

  lines.push("## 3. 会话摘要");
  lines.push("");
  if (bundle.sessions.length === 0) {
    lines.push("_本周期内无匹配会话记录。_");
  } else {
    lines.push("| 时间 | 类型 | 状态 | 标题 / 摘要 | 步数 | Tokens (In/Out) |");
    lines.push("| --- | --- | --- | --- | ---: | ---: |");
    for (const s of bundle.sessions.slice(0, MAX_TABLE_ROWS)) {
      const label = s.title || s.summary || s.id;
      lines.push(
        `| ${escCell(s.createdAt)} | ${escCell(s.kind)} | ${escCell(s.status)} | ${escCell(label, 90)} | ${s.totalSteps} | ${s.totalTokensIn}/${s.totalTokensOut} |`,
      );
    }
    if (bundle.sessions.length > MAX_TABLE_ROWS) {
      lines.push(
        `\n_仅展示前 ${MAX_TABLE_ROWS} 条，完整 ${bundle.sessions.length} 条记录见 JSON 证据包。_`,
      );
    }
  }
  lines.push("");

  lines.push("## 4. 交付物清单");
  lines.push("");
  if (bundle.deliverables.length === 0) {
    lines.push("_本周期内无匹配交付物记录。_");
  } else {
    lines.push("| 时间 | 路径 | 来源 | 变更 (+ / -) | 会话 / 轮次 |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const d of bundle.deliverables.slice(0, MAX_TABLE_ROWS)) {
      const delta = d.binary ? "binary" : `+${d.added}/-${d.deleted}`;
      lines.push(
        `| ${escCell(d.createdAt)} | \`${escCell(d.path, 100)}\` | ${escCell(d.source)} | ${delta} | \`${escCell(d.sessionId, 36)}\` #${d.turnSeq} |`,
      );
    }
    if (bundle.deliverables.length > MAX_TABLE_ROWS) {
      lines.push(
        `\n_仅展示前 ${MAX_TABLE_ROWS} 条，完整 ${bundle.deliverables.length} 条记录见 JSON 证据包。_`,
      );
    }
  }
  lines.push("");

  lines.push("## 5. 审批与治理记录");
  lines.push("");
  if (bundle.approvals.length === 0) {
    lines.push("_本周期内无匹配审批或裁决记录。_");
  } else {
    lines.push("| 时间 | 来源 | 主题 | 状态 | 处置人 | 理由 |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const a of bundle.approvals.slice(0, MAX_TABLE_ROWS)) {
      lines.push(
        `| ${escCell(a.createdAt)} | ${escCell(a.source)} | ${escCell(a.subject, 64)} | ${escCell(a.status)} | ${escCell(a.decidedBy)} | ${escCell(a.reason, 80)} |`,
      );
    }
    if (bundle.approvals.length > MAX_TABLE_ROWS) {
      lines.push(
        `\n_仅展示前 ${MAX_TABLE_ROWS} 条，完整 ${bundle.approvals.length} 条记录见 JSON 证据包。_`,
      );
    }
  }
  lines.push("");

  lines.push("## 6. 审计事件摘要");
  lines.push("");
  if (bundle.auditEvents.length === 0) {
    lines.push("_本周期内无匹配审计事件。_");
  } else {
    lines.push("| 时间 | 操作人 | 动作 | 资源 | 结果 | 哈希链 |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const e of bundle.auditEvents.slice(0, MAX_TABLE_ROWS)) {
      const res = e.resource
        ? `${e.resource}${e.resourceId ? `:${e.resourceId}` : ""}`
        : "-";
      lines.push(
        `| ${escCell(e.createdAt)} | ${escCell(e.username ?? e.userId)} | \`${escCell(e.action, 64)}\` | ${escCell(res, 64)} | ${escCell(e.result)} | ${e.hasHashChain ? "已链式签名" : "无"} |`,
      );
    }
    if (bundle.auditEvents.length > MAX_TABLE_ROWS) {
      lines.push(
        `\n_仅展示前 ${MAX_TABLE_ROWS} 条，完整 ${bundle.auditEvents.length} 条记录见 JSON 证据包。_`,
      );
    }
  }
  lines.push("");

  lines.push("## 7. 成本与用量概览");
  lines.push("");
  const cost = bundle.costSummary;
  lines.push(
    `- 累计模型步骤：${cost.totalSteps}（已计价 ${cost.pricedSteps} / 未计价 ${cost.unpricedSteps}）`,
  );
  lines.push(
    `- 累计 Token（Agent 步骤）：输入 ${cost.totalTokensIn} / 输出 ${cost.totalTokensOut}`,
  );
  lines.push(
    `- 步骤级落库成本：$${cost.stepCostUsd.toFixed(6)} USD（${cost.stepCostMicroUsd} µUSD）`,
  );
  if (cost.gatewayCalls > 0) {
    lines.push(
      `- LLM 网关调用：${cost.gatewayCalls} 次（输入 ${cost.gatewayTokensIn} / 输出 ${cost.gatewayTokensOut} tokens）`,
    );
  }
  if (cost.note) {
    lines.push(`- 说明：${escCell(cost.note, 200)}`);
  }
  if (cost.byModel.length > 0) {
    lines.push("");
    lines.push("| Provider | Model | 步数 | Tokens (In/Out) | 成本 (USD) |");
    lines.push("| --- | --- | ---: | ---: | ---: |");
    for (const m of cost.byModel.slice(0, 20)) {
      lines.push(
        `| ${escCell(m.provider)} | ${escCell(m.model)} | ${m.steps} | ${m.tokensIn}/${m.tokensOut} | $${m.costUsd.toFixed(6)} |`,
      );
    }
  }
  lines.push("");
  lines.push("---");
  lines.push(
    `_本摘要由系统自动脱敏生成，规范化 JSON 完整性指纹（SHA-256）：\`${sha256}\`。_`,
  );

  // 所有业务字段已由 bundle 脱敏 + escCell 二次脱敏；此处不再整篇套 HEX_LONG_RE，避免误抹合法 SHA-256 指纹。
  return lines.join("\n");
}
