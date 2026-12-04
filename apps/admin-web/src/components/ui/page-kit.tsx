/**
 * 页面级原语（V3）——工作台 / 执行总览共用的唯一布局词汇表。
 *
 * 设计裁决：
 * - 只允许 antd 组件 + `theme.useToken()` 的 token，禁止自定义 hex / px 魔法数。
 * - 不引入任何 `wb2-*` / `dash-v2-*` / `dash-ux-*` 手写 CSS 层；那些层已随
 *   工作台/执行总览 V3 重构下线。
 * - 组件只接收已翻译好的文案，不内置任何字面量，i18n 静态扫描保持可判定。
 */
import type { ReactNode } from 'react';
import { Card, Space, Statistic, Typography, theme } from 'antd';

const { Title, Text, Paragraph } = Typography;

export interface PageCanvasProps {
  children: ReactNode;
  testId?: string;
}

/** 页面画布：统一最大宽度与纵向节奏，替代各页自造的 `*-page` 容器。
 *  水平/纵向内边距由外层容器（MainLayout Content 已有 20/24）负责，
 *  这里再叠一层会让本页内容比其它页多缩进 24px、h1 也对不齐。 */
export function PageCanvas({ children, testId }: PageCanvasProps) {
  const { token } = theme.useToken();
  return (
    <div
      data-testid={testId}
      style={{
        width: '100%',
        maxWidth: 1600,
        margin: '0 auto',
        paddingInline: 0,
        paddingBlock: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: token.paddingLG,
      }}
    >
      {children}
    </div>
  );
}

export interface PageIntroProps {
  title: ReactNode;
  description?: ReactNode;
  extra?: ReactNode;
  testId?: string;
}

/** 页面导语：单一 h1 + 描述 + 操作区，替代 wb2-top / dash-v2 自绘页头。 */
export function PageIntro({ title, description, extra, testId }: PageIntroProps) {
  const { token } = theme.useToken();
  return (
    <div
      data-testid={testId}
      style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: token.paddingLG, flexWrap: 'wrap' }}
    >
      <Space orientation="vertical" size={token.sizeXS} style={{ minWidth: 0 }}>
        <Title level={1} style={{ margin: 0, fontSize: token.fontSizeHeading3, lineHeight: 1.3 }}>
          {title}
        </Title>
        {description ? (
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {description}
          </Text>
        ) : null}
      </Space>
      {extra ? <Space wrap size={token.sizeSM}>{extra}</Space> : null}
    </div>
  );
}

export interface SectionBlockProps {
  title?: ReactNode;
  description?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  testId?: string;
  /** 让同排卡片等高时由调用方传 '100%'；默认自然高度。 */
  height?: string | number;
}

/** 分区卡片：统一标题层级、说明节奏、边框与留白。 */
export function SectionBlock({
  title, description, extra, children, testId, height,
}: SectionBlockProps) {
  const { token } = theme.useToken();
  const heading = title ? (
    <Space orientation="vertical" size={0} style={{ minWidth: 0 }}>
      <Text strong style={{ fontSize: token.fontSizeLG }}>{title}</Text>
      {description ? (
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          {description}
        </Text>
      ) : null}
    </Space>
  ) : undefined;

  return (
    <Card
      data-testid={testId}
      size="small"
      title={heading}
      extra={extra}
      style={{ height, minWidth: 0 }}
      styles={{ body: { paddingTop: title ? token.paddingSM : token.padding } }}
    >
      {children}
    </Card>
  );
}

export interface MetricTileProps {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  testId?: string;
  valueColor?: string;
}

/** 指标卡：统一数值字号、标签色与辅佐行，替代 KpiFootnote / ui09-kpi-stat 自绘。 */
export function MetricTile({
  label, value, hint, icon, testId, valueColor,
}: MetricTileProps) {
  const { token } = theme.useToken();
  return (
    <SectionBlock testId={testId} height="100%">
      <Statistic
        title={<Text style={{ fontSize: token.fontSizeSM }}>{label}</Text>}
        value={typeof value === 'string' || typeof value === 'number' ? value : ''}
        formatter={() => value}
        prefix={icon}
        styles={{ content: { color: valueColor ?? token.colorText, fontSize: token.fontSizeHeading3 } }}
      />
      {hint ? (
        <Paragraph type="secondary" style={{ fontSize: token.fontSizeSM, margin: `${token.sizeXS}px 0 0` }}>
          {hint}
        </Paragraph>
      ) : null}
    </SectionBlock>
  );
}

export interface QuickStartCardProps {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  onClick: () => void;
  testId?: string;
}

/** 起步卡：统一 antd Button 语义，替代原生 `<button class="wb2-starter">`。 */
export function QuickStartCard({
  icon, title, description, onClick, testId,
}: QuickStartCardProps) {
  const { token } = theme.useToken();
  return (
    <Card
      data-testid={testId}
      hoverable
      onClick={onClick}
      size="small"
      style={{ minWidth: 220, textAlign: 'left', cursor: 'pointer' }}
    >
      <Space orientation="vertical" size={token.sizeXS} style={{ width: '100%' }}>
        <Space size={token.sizeSM} align="center">
          <span aria-hidden="true" style={{ color: token.colorPrimary }}>{icon}</span>
          <Text strong>{title}</Text>
        </Space>
        {description ? (
          <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {description}
          </Text>
        ) : null}
      </Space>
    </Card>
  );
}
