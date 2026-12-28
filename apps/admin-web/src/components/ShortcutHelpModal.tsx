/**
 * HOTKEY-01 + UX-OPT-3：全站分组快捷键速查 Modal（? / Shift+/ 唤起，Esc 关闭）。
 *
 * ── 交互 ───────────────────────────────────────────────────────────────────
 *   ?（Shift+/）唤起/再按切换（由 useGlobalHotkeys 调 onToggleHelp 承担）；
 *   Esc 关闭——antd Modal keyboard 默认行为之外，再显式挂一层 document 级
 *   keydown 兜底，保证任意 antd 版本下 Esc 均生效且可单测。
 *
 * ── 分组与路由高亮 ──────────────────────────────────────────────────────────
 *   双栏响应式分组速查卡覆盖三大高频模块：
 *     ① 全局导航（直接消费 GOTO_HOTKEYS，唯一事实源永不漂移）；
 *     ② 工作台会话与输入（Alt+1..8 键帽浮标 / Alt+9 跳末标签 / Alt+W 安全关闭等）；
 *     ③ 审批与执行日志（抽屉/弹层关闭、焦点操作、列表首尾定位等）。
 *   根据 useLocation().pathname 自动判定当前模块，将其卡片高亮置顶并标「当前页面」badge；
 *   若在无 Router 上下文的孤立单测中挂载，自动退回 window.location.pathname。
 *
 * ── 样式 ───────────────────────────────────────────────────────────────────
 *   全部走 antd 6 token（colorPrimaryBg/colorPrimaryBorder/colorBgContainer/
 *   colorBorder/colorText…），亮/暗双主题自动跟随，零硬编码色。
 */
import { useEffect, useMemo } from 'react';
import { Modal, Typography, theme } from 'antd';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import '../i18n';
import { getVisibleGoToHotkeys } from '../hooks/useGlobalHotkeys';
import type { GoToHotkey } from '../hooks/useGlobalHotkeys';
import { isAdminUser, useAuthStore } from '../store/auth';
import { isMacPlatform, searchShortcutHint } from '../layouts/shortcut-hint';
import { WorkbenchKbd } from '@autocodeflow/workbench-ui';

const { Text } = Typography;

export type ShortcutSectionId = 'navigation' | 'workbench' | 'approvalsLogs';

export interface ShortcutHelpModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface HotkeyRow {
  keys: string;
  label: string;
}

interface HotkeySubGroup {
  id: string;
  subtitle?: string;
  rows: readonly HotkeyRow[];
}

interface HotkeySection {
  id: ShortcutSectionId;
  title: string;
  subGroups: readonly HotkeySubGroup[];
}

/** 根据当前路由路径解析高亮置顶的快捷键分组。 */
export function resolveShortcutSectionFromPath(pathname: string): ShortcutSectionId {
  const normalized = (pathname || '/').trim().toLowerCase();
  if (/^\/(workbench|workbench-pins|agent-sessions|agent-grants)(\/|$)/.test(normalized)) {
    return 'workbench';
  }
  if (
    /^\/(approval-center|approval-delegations|inbox|employee-decisions|access-reviews|doc-review|executions|audit)(\/|$)/.test(
      normalized,
    ) ||
    /\/executions(\/|$)/.test(normalized)
  ) {
    return 'approvalsLogs';
  }
  return 'navigation';
}

/** 跳转目标 → i18n 键（静态键面，供 i18n-source-guard 守卫成对校验） */
function gotoLabel(t: TFunction, id: GoToHotkey['id']): string {
  switch (id) {
    case 'workbench':
      return t('nav.workbench');
    case 'inbox':
      return t('inbox.title');
    case 'sops':
      return t('nav.sops');
    case 'dashboard':
      return t('hotkeys.goto.dashboard');
    case 'tasks':
      return t('hotkeys.goto.tasks');
    case 'orchestrationGraphs':
      return t('nav.orchestrationGraphs');
    case 'artifacts':
      return t('nav.artifacts');
    case 'employees':
      return t('nav.employees');
    case 'executors':
      return t('hotkeys.goto.executors');
    case 'executions':
      return t('hotkeys.goto.executions');
    case 'applications':
      return t('hotkeys.goto.applications');
  }
}

/** 平台相关的搜索快捷键提示（Mac ⌘K / 其他 Ctrl K）；navigator 缺席时按非 Mac */
function searchKeysHint(): string {
  try {
    return searchShortcutHint(isMacPlatform(navigator.platform, navigator.userAgent));
  } catch {
    return searchShortcutHint(false);
  }
}

interface ShortcutHelpModalContentProps extends ShortcutHelpModalProps {
  pathname: string;
}

function ShortcutHelpModalContent({
  open,
  onOpenChange,
  pathname,
}: ShortcutHelpModalContentProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const user = useAuthStore((s) => s.user);
  // 已登录非管理员屏蔽 adminOnly 快捷键（避免 403）；孤立单测未设 user 时展示全集。
  const showAdminHotkeys = user === null ? true : isAdminUser(user);

  // Esc 显式关闭（见头注：兜底 antd keyboard 默认行为 + 提供可单测的关闭路径）
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  const activeSectionId = resolveShortcutSectionFromPath(pathname);

  const orderedSections = useMemo<readonly HotkeySection[]>(() => {
    const globalRows: HotkeyRow[] = [
      { keys: searchKeysHint(), label: t('hotkeys.palette') },
      { keys: '?', label: t('hotkeys.help') },
    ];
    const gotoRows: HotkeyRow[] = getVisibleGoToHotkeys(showAdminHotkeys).map((h) => ({
      keys: `g ${h.secondKey}`,
      label: gotoLabel(t, h.id),
    }));

    const workbenchRows: HotkeyRow[] = [
      { keys: 'Alt+1..8', label: t('hotkeys.workbench.switchTab') },
      { keys: 'Alt+9', label: t('hotkeys.workbench.lastTab') },
      { keys: 'Alt+W', label: t('hotkeys.workbench.closeTab') },
      { keys: 'Enter', label: t('hotkeys.workbench.send') },
      { keys: '/ · @', label: t('hotkeys.workbench.triggers') },
      { keys: '← / →', label: t('hotkeys.workbench.tabArrows') },
    ];

    const approvalsLogsRows: HotkeyRow[] = [
      { keys: 'Space / Enter', label: t('hotkeys.approvalsLogs.activateDecision') },
      { keys: '↑ / ↓', label: t('hotkeys.approvalsLogs.navigateRows') },
      { keys: 'Home / End', label: t('hotkeys.approvalsLogs.jumpBounds') },
      { keys: 'Esc', label: t('hotkeys.approvalsLogs.closeOverlay') },
    ];

    const baseSections: HotkeySection[] = [
      {
        id: 'navigation',
        title: t('hotkeys.section.navigation'),
        subGroups: [
          { id: 'global', subtitle: t('hotkeys.group.global'), rows: globalRows },
          { id: 'goto', subtitle: t('hotkeys.group.goto'), rows: gotoRows },
        ],
      },
      {
        id: 'workbench',
        title: t('hotkeys.section.workbench'),
        subGroups: [{ id: 'workbench-main', rows: workbenchRows }],
      },
      {
        id: 'approvalsLogs',
        title: t('hotkeys.section.approvalsLogs'),
        subGroups: [{ id: 'approvals-logs-main', rows: approvalsLogsRows }],
      },
    ];

    const pinned = baseSections.find((s) => s.id === activeSectionId);
    if (!pinned) return baseSections;
    return [pinned, ...baseSections.filter((s) => s.id !== activeSectionId)];
  }, [activeSectionId, showAdminHotkeys, t]);

  // 键帽：共享 WorkbenchKbd 承担语义结构；tokens.css 只在工作台路由加载，
  // 速查弹窗可在任意页面打开，故沿用 antd token 驱动的内联键帽样式（暗色跟随、
  // 底部加厚立体感均不变）。
  const kbdStyle: React.CSSProperties = {
    display: 'inline-block',
    minWidth: 38,
    padding: '1px 8px',
    textAlign: 'center',
    fontSize: 12,
    lineHeight: '20px',
    borderRadius: 6,
    border: `1px solid ${token.colorBorder}`,
    borderBottomWidth: 2,
    background: token.colorBgLayout,
    color: token.colorText,
    flexShrink: 0,
    whiteSpace: 'nowrap',
  };

  const renderRows = (rows: readonly HotkeyRow[], isHighlightedCard: boolean) => {
    const useGrid = isHighlightedCard || rows.length > 6;
    return (
      <div
        style={
          useGrid
            ? {
                display: 'grid',
                gridTemplateColumns: isHighlightedCard
                  ? 'repeat(auto-fit, minmax(220px, 1fr))'
                  : 'repeat(auto-fit, minmax(176px, 1fr))',
                columnGap: 18,
                rowGap: 4,
              }
            : {
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }
        }
      >
      {rows.map((row) => (
        <div
          key={row.keys}
          role="listitem"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '6px 4px',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <WorkbenchKbd style={kbdStyle}>{row.keys}</WorkbenchKbd>
          <Text style={{ color: token.colorText, textAlign: 'right', fontSize: 13 }}>
            {row.label}
          </Text>
        </div>
      ))}
    </div>
    );
  };

  const subGroupTitleStyle: React.CSSProperties = {
    display: 'block',
    fontSize: 12,
    color: token.colorTextSecondary,
    padding: '6px 4px 2px',
  };

  return (
    <Modal
      open={open}
      onCancel={() => onOpenChange(false)}
      title={t('hotkeys.title')}
      footer={null}
      width={760}
      style={{ maxWidth: 'calc(100vw - 32px)' }}
      destroyOnHidden
      data-testid="shortcut-help-modal"
      styles={{ body: { paddingTop: 10 } }}
    >
      <div
        role="list"
        aria-label={t('hotkeys.aria.list')}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 12,
        }}
      >
        {orderedSections.map((section) => {
          const isCurrent = section.id === activeSectionId;
          return (
            <section
              key={section.id}
              data-testid={`shortcut-section-${section.id}`}
              data-active-section={isCurrent ? 'true' : 'false'}
              style={{
                gridColumn: isCurrent ? '1 / -1' : undefined,
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${
                  isCurrent ? token.colorPrimaryBorder : token.colorBorderSecondary
                }`,
                background: isCurrent ? token.colorPrimaryBg : token.colorFillAlter,
                padding: '12px 14px',
                boxShadow: isCurrent ? token.boxShadowTertiary : 'none',
              }}
            >
              <header
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 6,
                }}
              >
                <Text
                  strong
                  style={{
                    fontSize: 14,
                    color: isCurrent ? token.colorPrimaryText : token.colorText,
                  }}
                >
                  {section.title}
                </Text>
                {isCurrent ? (
                  <span
                    data-testid="shortcut-current-page-badge"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      padding: '1px 8px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 600,
                      lineHeight: '18px',
                      background: token.colorPrimary,
                      color: token.colorTextLightSolid,
                    }}
                  >
                    {t('hotkeys.badge.currentPage')}
                  </span>
                ) : null}
              </header>

              {section.subGroups.map((group, idx) => (
                <div key={group.id} style={idx > 0 ? { marginTop: 8 } : undefined}>
                  {group.subtitle ? (
                    <Text style={subGroupTitleStyle}>{group.subtitle}</Text>
                  ) : null}
                  {renderRows(group.rows, isCurrent)}
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}

function ShortcutHelpModalWithRouter(props: ShortcutHelpModalProps) {
  const location = useLocation();
  return <ShortcutHelpModalContent {...props} pathname={location.pathname} />;
}

export default function ShortcutHelpModal(props: ShortcutHelpModalProps) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <ShortcutHelpModalWithRouter {...props} />;
  }
  const fallbackPathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  return <ShortcutHelpModalContent {...props} pathname={fallbackPathname} />;
}
