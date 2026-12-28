/**
 * 命令面板（CommandPalette）高频工作区命令、分组/扁平索引构建、右侧预览构建，
 * 以及「最近访问」「工作区命令」分组渲染子组件。
 *
 * 从 CommandPalette.tsx 外提，保持交互、DOM 结构、aria / data-testid 与样式 100% 等价。
 */
import type { ReactNode } from 'react';
import type { TFunction, i18n as I18nInstance } from 'i18next';
import {
  ClockCircleOutlined,
  KeyOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MessageOutlined,
  MoonOutlined,
  SettingOutlined,
  SunOutlined,
  TranslationOutlined,
} from '@ant-design/icons';
import { availableLanguages, setLanguage } from '../../i18n';
import { message } from '../../utils/toast';
import type { ThemeMode } from '../../theme/store';
import type {
  EntityKind,
  PaletteItem,
  SearchResults,
  Section,
  StaticAction,
  TaskActionKind,
} from '../palette-sections';
import {
  PALETTE_GROUP_ICON,
  getWorkspacePaletteLabels,
  resolveGroupTitle,
  resolvePaletteTarget,
} from '../palette-workspace-sources';

type WorkspacePaletteLabels = ReturnType<typeof getWorkspacePaletteLabels>;
import { PaletteHighlightText, type PaletteRecentEntry } from './palette-highlight';
import { extractPreviewStatus, type PalettePreviewEntry } from './PalettePreviewPane';
import {
  buildFacetedPreviewEntry,
  type FacetedSearchItem,
} from '../CommandPaletteFacetBar';

export interface WorkspaceCommand {
  key: string;
  id: string;
  title: string;
  description: string;
  keywords: string;
  targetLabel: string;
  icon: ReactNode;
  run: () => void;
}

export type RenderBlock =
  | { type: 'faceted'; items: FacetedSearchItem[]; offset: number }
  | { type: 'section'; section: Section; offset: number }
  | { type: 'recent'; entries: PaletteRecentEntry[]; offset: number }
  | { type: 'workspace'; commands: WorkspaceCommand[]; offset: number };

/** 扁平条目：kind + 实体 item（action/recent/workspace/faceted 组为占位）+ 可选引用 */
export interface FlatEntry {
  kind: EntityKind | 'recent' | 'workspace' | 'faceted';
  item: PaletteItem;
  action?: StaticAction;
  recent?: PaletteRecentEntry;
  workspace?: WorkspaceCommand;
  faceted?: FacetedSearchItem;
}

export interface PaletteColorTokens {
  colorPrimary: string;
  colorText: string;
  colorTextSecondary: string;
}

const ROW_TITLE_STYLE: React.CSSProperties = {
  display: 'block',
  fontSize: 14,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const ROW_DESC_STYLE: React.CSSProperties = {
  display: 'block',
  fontSize: 12,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

export interface BuildWorkspaceCommandsArgs {
  t: TFunction;
  i18n: I18nInstance;
  resolvedTheme: 'light' | 'dark';
  setThemeMode: (mode: ThemeMode) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar?: () => void;
  onToggleLanguage?: () => void;
  onOpenShortcuts?: () => void;
  navigate: (to: string) => void;
}

export function buildWorkspaceCommands({
  t,
  i18n,
  resolvedTheme,
  setThemeMode,
  sidebarCollapsed,
  onToggleSidebar,
  onToggleLanguage,
  onOpenShortcuts,
  navigate,
}: BuildWorkspaceCommandsArgs): WorkspaceCommand[] {
  const currentLang: 'zh' | 'en' = i18n.language === 'en' ? 'en' : 'zh';
  const nextLang: 'zh' | 'en' = currentLang === 'en' ? 'zh' : 'en';
  const toggleLanguage = () => {
    if (onToggleLanguage) {
      onToggleLanguage();
      return;
    }
    const codes = availableLanguages.map((l) => l.code);
    const idx = codes.indexOf(currentLang);
    const next = (codes[(idx + 1) % codes.length] ?? nextLang) as 'zh' | 'en';
    void setLanguage(next).then(() => {
      const nextLabel = next === 'en' ? i18n.t('nav.lang.en') : i18n.t('nav.lang.zh');
      message.success(i18n.t('nav.lang.switched', { label: nextLabel }));
    });
  };

  const isDark = resolvedTheme === 'dark';
  const nextTheme: ThemeMode = isDark ? 'light' : 'dark';
  const currentThemeLabel = isDark ? t('nav.theme.dark') : t('nav.theme.light');
  const currentLangLabel = currentLang === 'en' ? t('nav.lang.en') : t('nav.lang.zh');
  return [
    {
      key: 'workspace-toggle-theme',
      id: 'toggle-theme',
      title: t('nav.theme.tooltip', { label: currentThemeLabel }),
      description: `${t('nav.theme.light')} ↔ ${t('nav.theme.dark')}`,
      keywords: 'theme dark light toggle appearance color mode',
      targetLabel: `theme:${nextTheme}`,
      icon: isDark ? <SunOutlined /> : <MoonOutlined />,
      run: () => setThemeMode(nextTheme),
    },
    {
      key: 'workspace-toggle-sidebar',
      id: 'toggle-sidebar',
      title: sidebarCollapsed ? t('nav.sider.expand.aria') : t('nav.sider.collapse.aria'),
      description: `${t('nav.sider.expand')} · ${t('nav.sider.collapse')}`,
      keywords: 'sidebar sider navigation menu collapse expand toggle',
      targetLabel: sidebarCollapsed ? 'sider:expand' : 'sider:collapse',
      icon: sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />,
      run: () => onToggleSidebar?.(),
    },
    {
      key: 'workspace-switch-language',
      id: 'switch-language',
      title: t('nav.lang.switch.aria', { label: currentLangLabel }),
      description: `${t('nav.lang.zh')} ↔ ${t('nav.lang.en')}`,
      keywords: 'language lang locale zh en chinese english i18n switch',
      targetLabel: `lang:${nextLang}`,
      icon: <TranslationOutlined />,
      run: toggleLanguage,
    },
    {
      key: 'workspace-open-shortcuts',
      id: 'open-shortcuts',
      title: t('hotkeys.help'),
      description: `${t('hotkeys.title')} (?)`,
      keywords: 'shortcuts hotkeys keyboard help ? cheat sheet keybindings',
      targetLabel: '?',
      icon: <KeyOutlined />,
      run: () => onOpenShortcuts?.(),
    },
    {
      key: 'workspace-new-workbench-session',
      id: 'new-workbench-session',
      title: `${t('nav.new')} · ${t('nav.workbench')}`,
      description: t('palette.pageNav.workbenchDesc'),
      keywords: 'new workbench session chat agent conversation start',
      targetLabel: '/workbench',
      icon: <MessageOutlined />,
      run: () => navigate('/workbench'),
    },
  ];
}

export interface BuildRenderBlocksArgs {
  isFacetedQuery: boolean;
  facetedOk: boolean;
  facetedItems: FacetedSearchItem[];
  sections: Section[];
  results: SearchResults;
  showRecentSection: boolean;
  recentEntries: PaletteRecentEntry[];
  filteredWorkspaceCommands: WorkspaceCommand[];
}

export function buildPaletteRenderBlocks({
  isFacetedQuery,
  facetedOk,
  facetedItems,
  sections,
  results,
  showRecentSection,
  recentEntries,
  filteredWorkspaceCommands,
}: BuildRenderBlocksArgs): RenderBlock[] {
  const blocks: RenderBlock[] = [];
  let offset = 0;
  if (isFacetedQuery) {
    const items = facetedOk ? facetedItems : [];
    blocks.push({ type: 'faceted', items, offset });
    offset += items.length;
  }
  for (const section of sections) {
    const count =
      section.kind === 'action' || section.kind === 'page'
        ? (section.statics?.length ?? 0)
        : results[section.kind].status === 'ok'
          ? section.items.length
          : 0;
    blocks.push({ type: 'section', section, offset });
    offset += count;
    // UX-OPT-4：空关键词态在操作组下方展示「最近访问」，保留操作组首位顺序
    if (section.kind === 'action') {
      if (showRecentSection) {
        blocks.push({ type: 'recent', entries: recentEntries, offset });
        offset += recentEntries.length;
      }
      if (filteredWorkspaceCommands.length > 0) {
        blocks.push({ type: 'workspace', commands: filteredWorkspaceCommands, offset });
        offset += filteredWorkspaceCommands.length;
      }
    }
  }
  return blocks;
}

export function flattenPaletteRenderBlocks(
  renderBlocks: RenderBlock[],
  results: SearchResults,
): { flatItems: FlatEntry[]; groupStarts: number[] } {
  const flatItems: FlatEntry[] = [];
  const groupStarts: number[] = [];
  for (const block of renderBlocks) {
    if (block.type === 'faceted') {
      if (block.items.length === 0) continue;
      groupStarts.push(block.offset);
      for (const hit of block.items) {
        flatItems.push({
          kind: 'faceted',
          item: {
            key: `faceted-${hit.kind}-${hit.id}`,
            id: hit.id,
            title: hit.title,
            description: hit.snippet,
          },
          faceted: hit,
        });
      }
      continue;
    }
    if (block.type === 'recent') {
      if (block.entries.length === 0) continue;
      groupStarts.push(block.offset);
      for (const entry of block.entries) {
        flatItems.push({
          kind: 'recent',
          item: {
            key: `recent-${entry.key}`,
            id: entry.id,
            title: entry.title,
            description: entry.description,
          },
          recent: entry,
        });
      }
      continue;
    }
    if (block.type === 'workspace') {
      if (block.commands.length === 0) continue;
      groupStarts.push(block.offset);
      for (const cmd of block.commands) {
        flatItems.push({
          kind: 'workspace',
          item: {
            key: cmd.key,
            id: cmd.id,
            title: cmd.title,
            description: cmd.description,
          },
          workspace: cmd,
        });
      }
      continue;
    }
    const { section } = block;
    if (section.kind === 'action' || section.kind === 'page') {
      const statics = section.statics ?? [];
      if (statics.length === 0) continue;
      groupStarts.push(block.offset);
      for (const action of statics) {
        flatItems.push({
          kind: section.kind,
          item: { key: action.key, id: action.id, title: action.title, description: action.description },
          action,
        });
      }
    } else if (results[section.kind].status === 'ok' && section.items.length > 0) {
      groupStarts.push(block.offset);
      for (const item of section.items) {
        flatItems.push({ kind: section.kind, item });
      }
    }
  }
  return { flatItems, groupStarts };
}

export interface BuildActivePreviewArgs {
  entry: FlatEntry | undefined;
  workspaceLabels: WorkspacePaletteLabels;
  t: TFunction;
  language: string;
  applications: SearchResults['application']['items'];
  isAdmin: boolean;
}

export function buildActivePalettePreview({
  entry,
  workspaceLabels,
  t,
  language,
  applications,
  isAdmin,
}: BuildActivePreviewArgs): PalettePreviewEntry | null {
  if (!entry) return null;

  if (entry.kind === 'faceted' && entry.faceted) {
    return buildFacetedPreviewEntry(entry.faceted, language);
  }

  if (entry.kind === 'recent' && entry.recent) {
    const recent = entry.recent;
    const sourceGroup = resolveGroupTitle(recent.kind, workspaceLabels, t);
    const status = extractPreviewStatus(recent.kind, recent.description);
    return {
      key: `recent:${recent.key}`,
      kind: 'recent',
      sourceKind: recent.kind,
      icon: PALETTE_GROUP_ICON[recent.kind] ?? <ClockCircleOutlined />,
      groupLabel: `${t('palette.group.recent')} · ${sourceGroup}`,
      title: recent.title,
      description: recent.description,
      statusText: status?.text,
      statusTone: status?.tone,
      targetPath: recent.to,
      isRecent: true,
    };
  }

  if (entry.kind === 'workspace' && entry.workspace) {
    const ws = entry.workspace;
    return {
      key: `workspace:${ws.key}`,
      kind: 'action',
      icon: ws.icon,
      groupLabel: `${t('nav.workbench')} · ${t('palette.group.action')}`,
      title: ws.title,
      description: ws.description,
      targetPath: ws.targetLabel,
    };
  }

  if ((entry.kind === 'action' || entry.kind === 'page') && entry.action) {
    const act = entry.action;
    return {
      key: `${entry.kind}:${act.key}`,
      kind: entry.kind,
      icon: act.icon,
      groupLabel: resolveGroupTitle(entry.kind, workspaceLabels, t),
      title: act.title,
      description: act.description,
      targetPath: act.to ?? '/',
    };
  }

  const kind = entry.kind as EntityKind;
  const explicitStatus =
    kind === 'application'
      ? applications.find((a) => a.id === entry.item.id)?.status
      : undefined;
  const status = extractPreviewStatus(kind, entry.item.description, explicitStatus);
  const taskActionLabels: Record<TaskActionKind, string> = {
    trigger: t('palette.action.trigger'),
    pause: t('palette.action.pause'),
    resume: t('palette.action.resume'),
  };
  const inlineActionLabels =
    kind === 'task' && isAdmin && entry.item.actions
      ? entry.item.actions.map((ak) => taskActionLabels[ak])
      : undefined;

  return {
    key: `${kind}:${entry.item.key}`,
    kind,
    icon: PALETTE_GROUP_ICON[kind],
    groupLabel: resolveGroupTitle(kind, workspaceLabels, t),
    title: entry.item.title,
    description: entry.item.description,
    statusText: status?.text,
    statusTone: status?.tone,
    targetPath: resolvePaletteTarget(kind, entry.item),
    inlineActionLabels,
    hasSessionSnippet: kind === 'session' && Boolean(entry.item.description?.includes('[[')),
  };
}

export interface PaletteGroupHeaderProps {
  icon: ReactNode;
  title: string;
  count: number;
  countAriaLabel: string;
  extra?: ReactNode;
}

export function PaletteGroupHeader({
  icon,
  title,
  count,
  countAriaLabel,
  extra,
}: PaletteGroupHeaderProps) {
  return (
    <div className="acf-palette-group-header" data-testid="palette-group-header">
      <span className="acf-palette-group-title">
        <span className="acf-palette-group-icon" aria-hidden="true">
          {icon}
        </span>
        <span>{title}</span>
      </span>
      <span className="acf-palette-group-right">
        {extra}
        {count > 0 && (
          <span
            className="acf-palette-group-count"
            data-testid="palette-group-count"
            aria-label={countAriaLabel}
          >
            {count}
          </span>
        )}
      </span>
    </div>
  );
}

export interface PaletteRecentBlockProps {
  entries: PaletteRecentEntry[];
  offset: number;
  safeActiveIndex: number;
  optionIdPrefix: string;
  workspaceLabels: WorkspacePaletteLabels;
  colors: PaletteColorTokens;
  t: TFunction;
  onOpenRecent: (entry: PaletteRecentEntry) => void;
  onClearRecent: () => void;
  onHoverIndex: (index: number) => void;
}

export function PaletteRecentBlock({
  entries,
  offset,
  safeActiveIndex,
  optionIdPrefix,
  workspaceLabels,
  colors,
  t,
  onOpenRecent,
  onClearRecent,
  onHoverIndex,
}: PaletteRecentBlockProps) {
  if (!entries.length) return null;
  const recentTitle = t('palette.group.recent');
  return (
    <div className="acf-palette-group" data-testid="palette-recent-group">
      <PaletteGroupHeader
        icon={<ClockCircleOutlined />}
        title={recentTitle}
        count={entries.length}
        countAriaLabel={t('palette.groupCountAria', { count: entries.length })}
        extra={
          <button
            type="button"
            className="acf-palette-clear-recent"
            aria-label={t('palette.recent.clearAria')}
            data-testid="palette-recent-clear"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClearRecent}
          >
            {t('palette.recent.clear')}
          </button>
        }
      />
      <div role="group" aria-label={recentTitle}>
        {entries.map((entry, idx) => {
          const flatIdx = offset + idx;
          const active = flatIdx === safeActiveIndex;
          const sourceGroupTitle = resolveGroupTitle(entry.kind, workspaceLabels, t);
          const sourceIcon = PALETTE_GROUP_ICON[entry.kind] ?? <ClockCircleOutlined />;
          return (
            <div
              key={`recent-${entry.key}`}
              role="option"
              id={`${optionIdPrefix}${flatIdx}`}
              aria-selected={active}
              data-palette-index={flatIdx}
              data-palette-recent-to={entry.to}
              className={`acf-palette-row${active ? ' acf-palette-row--active' : ''}`}
              onClick={() => onOpenRecent(entry)}
              onMouseEnter={() => onHoverIndex(flatIdx)}
            >
              <span style={{ fontSize: 15, color: colors.colorPrimary, display: 'inline-flex' }}>
                {sourceIcon}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ ...ROW_TITLE_STYLE, color: colors.colorText }}>
                  {`${sourceGroupTitle} · ${entry.title}`}
                </span>
                <span style={{ ...ROW_DESC_STYLE, color: colors.colorTextSecondary }}>
                  {entry.description || entry.to}
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface PaletteWorkspaceBlockProps {
  commands: WorkspaceCommand[];
  offset: number;
  safeActiveIndex: number;
  optionIdPrefix: string;
  highlightQuery: string;
  colors: PaletteColorTokens;
  t: TFunction;
  onRunCommand: (cmd: WorkspaceCommand) => void;
  onHoverIndex: (index: number) => void;
}

export function PaletteWorkspaceBlock({
  commands,
  offset,
  safeActiveIndex,
  optionIdPrefix,
  highlightQuery,
  colors,
  t,
  onRunCommand,
  onHoverIndex,
}: PaletteWorkspaceBlockProps) {
  if (!commands.length) return null;
  const groupTitle = `${t('nav.workbench')} · ${t('palette.group.action')}`;
  return (
    <div className="acf-palette-group" data-testid="palette-workspace-group">
      <PaletteGroupHeader
        icon={<SettingOutlined />}
        title={groupTitle}
        count={commands.length}
        countAriaLabel={t('palette.groupCountAria', { count: commands.length })}
      />
      <div role="group" aria-label={groupTitle}>
        {commands.map((cmd, idx) => {
          const flatIdx = offset + idx;
          const active = flatIdx === safeActiveIndex;
          return (
            <div
              key={cmd.key}
              role="option"
              id={`${optionIdPrefix}${flatIdx}`}
              aria-selected={active}
              data-palette-index={flatIdx}
              data-testid={`palette-cmd-${cmd.id}`}
              className={`acf-palette-row${active ? ' acf-palette-row--active' : ''}`}
              onClick={() => onRunCommand(cmd)}
              onMouseEnter={() => onHoverIndex(flatIdx)}
            >
              <span style={{ fontSize: 15, color: colors.colorPrimary, display: 'inline-flex' }}>
                {cmd.icon}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ ...ROW_TITLE_STYLE, color: colors.colorText }}>
                  <PaletteHighlightText text={cmd.title} query={highlightQuery} />
                </span>
                <span style={{ ...ROW_DESC_STYLE, color: colors.colorTextSecondary }}>
                  {cmd.description}
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
