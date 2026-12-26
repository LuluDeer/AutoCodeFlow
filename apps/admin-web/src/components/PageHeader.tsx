import type { ReactNode } from 'react';
import { Typography, Breadcrumb } from 'antd';
import { Link } from 'react-router-dom';
import '../styles/page-header.css';

const { Title, Text } = Typography;

/** UI-03：面包屑项——title 支持字符串或自定义节点；to 提供时渲染为路由链接 */
export interface PageHeaderCrumb {
  title: ReactNode;
  to?: string;
}

export interface PageHeaderProps {
  /** 页面主标题（原各页 Typography.Title level=4 的统一收口） */
  title: ReactNode;
  /** 可选描述行（原页头下方的 secondary Text） */
  description?: ReactNode;
  /** 右侧操作区（原页头行内按钮整体迁入） */
  extra?: ReactNode;
  /**
   * 面包屑：显式传参（选实现简单的方案——MainLayout 头部已有路径自动面包屑，
   * 页内面包屑只在二级/三级页面（详情/编辑/新建）由页面自行声明层级语义）。
   * 不传则不渲染面包屑行。
   */
  breadcrumb?: PageHeaderCrumb[];
}

/**
 * UI-03：页头标准化组件（计划书 §6.1③）。
 * 统一各页「标题 / 描述 / 操作区 / 面包屑」的排版结构，样式消费 UI-01 主题
 * 分面令牌（亮暗面跟随 theme store），替代各页硬编码的 Typography.Title 区块。
 *
 * VISUAL-REFRESH（2026-11-30）：排版尺度从内联魔法数迁至 page-header.css，
 * 组件只保留语义 className、A11Y 大纲与数据契约。
 */
export default function PageHeader({ title, description, extra, breadcrumb }: PageHeaderProps) {
  const crumbItems = breadcrumb?.map((c, i) => {
    const isLast = i === breadcrumb.length - 1;
    if (!isLast && c.to) return { title: <Link to={c.to}>{c.title}</Link> };
    return { title: c.title };
  });

  return (
    <div className="acf-page-header" data-testid="page-header">
      {crumbItems && crumbItems.length > 0 && (
        <Breadcrumb className="acf-page-crumb" items={crumbItems} />
      )}
      <div className="acf-page-header-row">
        <div className="acf-page-heading">
          {/* A11Y（2026-10-27）：页级根标题保持 level={1}，屏幕阅读器按 "h" 键跳转
              仍落在有父节点的大纲里。视觉字号 / 字重 / 行高不再由内联样式接管，
              统一交给 page-header.css 的 .acf-page-title（VISUAL-REFRESH 令牌）。 */}
          <Title level={1} className="acf-page-title">
            {title}
          </Title>
          {description != null && (
            <Text type="secondary" className="acf-page-desc">
              {description}
            </Text>
          )}
        </div>
        {/* 直接排列各操作：无需给隐藏的播报节点或未渲染的条件操作留出间距。 */}
        {extra != null && <div className="acf-page-actions">{extra}</div>}
      </div>
      {/* 分隔线：色值由 CSS var(--color-border) 跟随亮暗主题，不再由 JS 分支注入 */}
      <div className="acf-page-divider" />
    </div>
  );
}
