import type { CSSProperties, ReactNode } from 'react';
import { Breadcrumb } from 'antd';
import { Link } from 'react-router-dom';
import '../styles/page-header.css';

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

const PAGE_TITLE_STYLE: CSSProperties = {
  margin: 0,
  fontSize: 22,
  fontWeight: 600,
  lineHeight: 1.3,
  letterSpacing: '-0.02em',
  color: 'var(--acf-color-text)',
};

const PAGE_DESC_STYLE: CSSProperties = {
  margin: 0,
  maxWidth: 780,
  fontSize: 13,
  lineHeight: 1.5,
  color: 'var(--acf-color-text-secondary)',
};

/**
 * UI-03：页头标准化组件（计划书 §6.1③）。
 * 统一各页「标题 / 描述 / 操作区 / 面包屑」的排版结构，与 page-kit PageIntro
 * 共享同一套 22px 标题 / 13px 副标题 / 8px 间距操作组排版尺度。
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
          {/* A11Y：页级根标题保持语义 h1，屏幕阅读器按 "h" 键跳转仍落在根大纲里。 */}
          <h1 className="acf-page-title" style={PAGE_TITLE_STYLE}>
            {title}
          </h1>
          {description != null && (
            <p className="acf-page-desc" style={PAGE_DESC_STYLE}>
              {description}
            </p>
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
