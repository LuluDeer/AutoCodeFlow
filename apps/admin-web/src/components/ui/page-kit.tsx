/**
 * 页面级原语（V3）——工作台 / 执行总览共用的唯一布局词汇表。
 *
 * 设计裁决：
 * - 只允许 antd 组件 + `theme.useToken()` 的 token，禁止自定义 hex / px 魔法数。
 * - 不引入任何 `wb2-*` / `dash-v2-*` / `dash-ux-*` 手写 CSS 层；那些层已随
 *   工作台/执行总览 V3 重构下线。
 * - 组件只接收已翻译好的文案，不内置任何字面量，i18n 静态扫描保持可判定。
 */
import type { CSSProperties, ReactNode } from 'react';
import { Card, Space, Typography, theme } from 'antd';

const { Text } = Typography;

const INTRO_TITLE_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 22,
  fontWeight: 600,
  lineHeight: 1.3,
  letterSpacing: '-0.02em',
  color: 'var(--acf-color-text)',
};

const INTRO_DESC_STYLE: CSSProperties = {
  margin: 0,
  maxWidth: 780,
  fontSize: 13,
  lineHeight: 1.5,
  color: 'var(--acf-color-text-secondary)',
};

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

/** 页面导语：与 PageHeader 统一的 22px h1 + 13px 描述 + 紧凑操作簇。 */
export function PageIntro({ title, description, extra, testId }: PageIntroProps) {
  return (
    <div
      className="acf-page-intro"
      data-testid={testId}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '10px 16px',
        flexWrap: 'wrap',
      }}
    >
      <div
        className="acf-page-heading"
        style={{
          display: 'flex',
          flex: '1 1 240px',
          flexDirection: 'column',
          gap: 4,
          minWidth: 0,
          overflowWrap: 'anywhere',
        }}
      >
        <h1 className="acf-page-title" style={INTRO_TITLE_STYLE}>
          {title}
        </h1>
        {description ? (
          <p className="acf-page-desc" style={INTRO_DESC_STYLE}>
            {description}
          </p>
        ) : null}
      </div>
      {extra ? (
        <div
          className="acf-page-actions"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
            maxWidth: '100%',
            minWidth: 0,
          }}
        >
          {extra}
        </div>
      ) : null}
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
  /** 无外框模式：包裹内部卡片网格或 MetricTile 时消除双边框与嵌套投影。 */
  plain?: boolean;
}

/** 分区容器：默认平铺细边框零投影；plain 模式省去外层卡片框消除 borderitis。 */
export function SectionBlock({
  title, description, extra, children, testId, height, plain = false,
}: SectionBlockProps) {
  if (plain) {
    return (
      <section
        className="acf-section-block acf-section-block--plain"
        data-testid={testId}
        style={{ height, minWidth: 0 }}
      >
        {(title || description || extra) && (
          <div className="acf-section-block__header">
            <div className="acf-section-block__heading">
              {title ? <h2 className="acf-section-block__title">{title}</h2> : null}
              {description ? <p className="acf-section-block__desc">{description}</p> : null}
            </div>
            {extra ? <div className="acf-page-actions">{extra}</div> : null}
          </div>
        )}
        {children}
      </section>
    );
  }

  const heading = title ? (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span
        style={{
          fontSize: 15,
          fontWeight: 600,
          lineHeight: 1.35,
          letterSpacing: '-0.01em',
          color: 'var(--acf-color-text)',
        }}
      >
        {title}
      </span>
      {description ? (
        <span
          style={{
            fontSize: 13,
            fontWeight: 400,
            lineHeight: 1.45,
            color: 'var(--acf-color-text-secondary)',
          }}
        >
          {description}
        </span>
      ) : null}
    </div>
  ) : undefined;

  return (
    <Card
      className="acf-section-block"
      data-testid={testId}
      size="small"
      title={heading}
      extra={extra}
      style={{ height, minWidth: 0, boxShadow: 'none' }}
      styles={{ body: { padding: title ? '14px 16px 16px' : '16px' } }}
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

/** 指标卡：等宽数字 24px 数值、统一 14px 16px 留白与等高拉伸，无嵌套双框。 */
export function MetricTile({
  label, value, hint, icon, testId, valueColor,
}: MetricTileProps) {
  return (
    <div
      className="acf-metric-tile"
      data-testid={testId}
      style={{
        height: '100%',
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 6,
        padding: '14px 16px',
        borderRadius: 'var(--acf-radius-lg, 12px)',
        border: '1px solid var(--acf-color-border)',
        background: 'var(--acf-color-surface)',
      }}
    >
      <div className="acf-metric-tile__head">
        <span className="acf-metric-tile__label">{label}</span>
        {icon ? (
          <span className="acf-metric-tile__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>
      <div
        className="acf-metric-tile__value"
        style={{
          fontSize: 24,
          fontWeight: 600,
          lineHeight: 1.25,
          letterSpacing: '-0.02em',
          fontVariantNumeric: 'tabular-nums',
          color: valueColor ?? 'var(--acf-color-text)',
        }}
      >
        {value}
      </div>
      {hint ? (
        <p className="acf-metric-tile__hint">
          {hint}
        </p>
      ) : null}
    </div>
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
