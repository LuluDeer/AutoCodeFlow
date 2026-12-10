/**
 * R295-B3 · 批准二次确认框正文（纯展示组件）。
 *
 * ## 为什么外提
 *
 * 配合 `ApprovalActions`：`AgentSessionsPage` 在 `check:size-caps` 基线上双顶格，
 * 确认框正文这段 JSX 留在页面上必然继续破顶 ⇒ 按 R199/R380 的做法等价外提。
 * 组件只渲染正文三件套（工具名 / 参数摘要 / 不可撤销 + 作用域说明），
 * `Modal.confirm` 装配、`onOk` 决策与摘要文本计算仍留在页面 `confirmGrant`。
 *
 * ## 口径约束
 *
 * · 组件内**不引 i18n、不写死中文**：文案由页面用 `t(...)` 解析后经 `labels` 传入；
 * · 段落间距、`Text` 类型、条件行（scope 分流）与外提前逐字等价；摘要文本由页面算好传入。
 */
import { Typography } from 'antd';

const { Text, Paragraph } = Typography;

/** 确认框正文文案（页面已用 `t(...)` 解析完成，组件只消费）。 */
export interface GrantConfirmBodyLabels {
  toolColon: string;
  argsColon: string;
  irreversible: string;
  irreversibleSession: string;
  onceScope: string;
  sessionScope: string;
}

export interface GrantConfirmBodyProps {
  toolName: string;
  summaryText: string;
  /** 缺省 = 旧单/不可派生；`once` / `session` 为 R295 派生免审分流。 */
  scope?: 'once' | 'session';
  labels: GrantConfirmBodyLabels;
}

export default function GrantConfirmBody({
  toolName,
  summaryText,
  scope,
  labels,
}: GrantConfirmBodyProps) {
  return (
    <div style={{ fontSize: 12 }}>
      <Paragraph style={{ marginBottom: 6 }}>
        <Text type="secondary">{labels.toolColon}</Text>
        <Text code>{toolName}</Text>
      </Paragraph>
      <Paragraph style={{ marginBottom: 6 }}>
        <Text type="secondary">{labels.argsColon}</Text>
        <Text>{summaryText}</Text>
      </Paragraph>
      <Paragraph style={{ marginBottom: scope === undefined ? 0 : 6 }}>
        <Text type="danger">
          {/* R295：session 派生会话免审时不能再用「只放行这一次」的原文案
              （语义自相矛盾）；once / 缺省沿用原不可撤销提示。 */}
          {scope === 'session'
            ? labels.irreversibleSession
            : labels.irreversible}
        </Text>
      </Paragraph>
      {/* R295：仅在可派生会话免审的工具上，确认框才追加作用域说明；
          旧后端 / 不可派生的单（scope 缺省）不显示这一行。 */}
      {scope !== undefined && (
        <Paragraph style={{ marginBottom: 0 }}>
          <Text type="secondary">
            {scope === 'once' ? labels.onceScope : labels.sessionScope}
          </Text>
        </Paragraph>
      )}
    </div>
  );
}
