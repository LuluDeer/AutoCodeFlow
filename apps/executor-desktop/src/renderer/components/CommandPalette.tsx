/**
 * Command Palette Shell Wrapper:
 * - Preserves existing default export, props contract, and searchTranscript re-export;
 * - Injects Wave 50 zero-token NL intent routing (instant shortcut chips + keyboard entries)
 *   and quick-launch entries for Workstation Playbooks, Offline SOP Runbooks, Error Scan,
 *   and Approval Focus Filter without adding dependencies to CommandCenter.tsx.
 */
import React, { useCallback, useMemo } from 'react';
import { ArrowLeftRight, BellOff, BookOpen, Play, Radio, ScanSearch, ShieldAlert, ShieldCheck, Stethoscope, Zap } from 'lucide-react';
import { getRendererLocale } from '../i18n';
import {
  isFallbackToDigitalEmployee,
  routeNaturalLanguageIntent,
} from '../utils/nl-intent-router';
import CommandCenter from './command-center/CommandCenter';
import type { CommandPaletteProps, PaletteEntry } from './command-center/types';
import { NlIntentShortcutStrip } from './shell/NlIntentShortcutStrip';
import {
  executeDesktopIntent,
  requestCycleFocusMode,
  requestDesktopErrorScan,
  requestOpenFileTriggers,
  requestOpenMruSwitcher,
  requestOpenOfflineRunbooks,
  requestOpenVaultAndDoctor,
  requestOpenWorkstationPlaybooks,
} from './shell/desktop-workstation-events';

export type { CommandPaletteProps, PaletteTab } from './command-center/types';
export { searchTranscript } from './command-center/data';

export default function CommandPalette(props: CommandPaletteProps): React.JSX.Element {
  const locale = getRendererLocale();
  const isEn = locale === 'en';

  const extraActions = useMemo<PaletteEntry[]>(
    () => [
      {
        id: 'action-workstation-playbooks',
        group: 'suggested',
        scope: 'actions',
        label: isEn ? 'Open Workstation Playbooks' : '打开工作站情景自动化剧本',
        detail: isEn ? 'On-Call · Release Gate · Incident · Handover' : '值班巡检 · 发布门禁 · 故障应急 · 交班存证',
        keywords: 'playbook scenario automation oncall release handover 剧本 情景 巡检 门禁 交班 一键',
        icon: Play,
        onSelect: () => requestOpenWorkstationPlaybooks(),
      },
      {
        id: 'action-offline-runbooks',
        group: 'panels',
        scope: 'actions',
        label: isEn ? 'Open Offline Emergency SOP Runbooks' : '打开离线应急 SOP 手册保险箱',
        detail: isEn ? 'Local redacted mirror + SHA-256 commands' : '本地脱敏镜像 · 断网可用 · 命令一键复制',
        keywords: 'offline sop runbook emergency vault 离线 应急 手册 保险箱 预案',
        icon: BookOpen,
        onSelect: () => requestOpenOfflineRunbooks(),
      },
      {
        id: 'action-scan-error-snippet',
        group: 'action',
        scope: 'actions',
        label: isEn ? 'Scan Error Logs & Clipboard Locally' : '纯本地扫描剪贴板 / 报错堆栈',
        detail: isEn ? 'Zero upload · auto-redact secrets' : '零上传 · 自动脱敏凭据 · 一键派数字员工排障',
        keywords: 'error stack trace diagnose scan clipboard 报错 异常 堆栈 诊断 扫描 剪贴板',
        icon: ScanSearch,
        onSelect: () => requestDesktopErrorScan(),
      },
      {
        id: 'action-file-watch-triggers',
        group: 'configure',
        scope: 'actions',
        label: isEn ? 'Configure File-Watch Triggers' : '配置文件监听自动化触发器',
        detail: isEn ? 'Local fs.watch glob triggers with dry-run & rate limit' : '本地目录监听 · Glob 干跑模拟 · 防抖冷却限流',
        keywords: 'file watch trigger automation glob fs.watch 文件 监听 触发器 自动化',
        icon: Radio,
        onSelect: () => requestOpenFileTriggers(),
      },
      {
        id: 'action-mru-switcher',
        group: 'suggested',
        scope: 'actions',
        label: isEn ? 'Quick Switch Recent Sessions & Workspaces' : '快速切换最近会话与工作区（MRU）',
        detail: isEn ? 'Ctrl+Tab / Cmd+Shift+P · sessions, workspaces, executions & playbooks' : 'Ctrl+Tab / Cmd+Shift+P · 会话、工作区、执行记录与剧本',
        keywords: 'mru switch recent session workspace quick switcher 切换 最近 会话 工作区',
        icon: ArrowLeftRight,
        onSelect: () => requestOpenMruSwitcher({ mode: 'search' }),
      },
      {
        id: 'action-workstation-doctor',
        group: 'action',
        scope: 'actions',
        label: isEn ? 'Run Local Workstation Doctor (7 Checks)' : '运行本地工作站体检（7 项环境诊断）',
        detail: isEn ? 'Node · Python/uv · Git · Disk · Sandbox · Control Plane · Executor' : 'Node · Python/uv · Git · 磁盘 · 沙箱 · 中台配置 · 执行器状态',
        keywords: 'doctor diagnostics health check env workstation 体检 诊断 环境 检查 健康',
        icon: Stethoscope,
        onSelect: () => requestOpenVaultAndDoctor({ tab: 'doctor' }),
      },
      {
        id: 'action-backup-vault',
        group: 'configure',
        scope: 'actions',
        label: isEn ? 'Open Encrypted Backup Vault (.acfvault)' : '打开加密备份保险箱（.acfvault）',
        detail: isEn ? 'Export, inspect & restore scrypt + AES-256-GCM encrypted desktop backups' : 'scrypt + AES-256-GCM 便携加密备份导出、头校验与恢复',
        keywords: 'backup vault export restore encrypt acfvault 备份 保险箱 导出 恢复 加密 迁移',
        icon: ShieldCheck,
        onSelect: () => requestOpenVaultAndDoctor({ tab: 'vault' }),
      },
      {
        id: 'action-cycle-focus-filter',
        group: 'configure',
        scope: 'actions',
        label: isEn ? 'Cycle Approval Focus Mode (DND / P0)' : '切换审批专注防打扰模式（P0 穿透）',
        detail: isEn ? 'All Alerts → Critical Only → Silent Digest' : '全部提醒 → 仅高危穿透 → 静默聚合',
        keywords: 'focus dnd mute approval critical p0 专注 防打扰 静音 审批 穿透',
        icon: BellOff,
        onSelect: () => requestCycleFocusMode(),
      },
    ],
    [isEn],
  );

  const resolveIntentEntries = useCallback(
    (query: string): PaletteEntry[] => {
      const trimmed = query.trim();
      if (trimmed.length < 2) return [];
      const matches = routeNaturalLanguageIntent(trimmed, { maxResults: 2, minConfidence: 0.42 })
        .filter((item) => !isFallbackToDigitalEmployee(item));
      return matches.map((match) => ({
        id: `nl-intent:${match.intentId}`,
        group: 'suggested',
        scope: 'actions',
        label: isEn ? match.titleEn : match.titleZh,
        detail: `${isEn ? '0-Token NL Intent' : '0 Token 智能直达'} · ${Math.round(match.confidence * 100)}% · ${isEn ? match.descriptionEn : match.descriptionZh}`,
        keywords: `${match.titleZh} ${match.titleEn} ${match.matchedSignals.join(' ')}`,
        icon: match.requiresConfirmation ? ShieldAlert : Zap,
        onSelect: () => {
          executeDesktopIntent(match, {
            onSelectTab: props.onSelectTab,
            onCycleTheme: props.onCycleTheme,
            rawQuery: trimmed,
          });
        },
      }));
    },
    [isEn, props.onCycleTheme, props.onSelectTab],
  );

  const renderBelowInput = useCallback(
    ({ query, closePalette }: { query: string; closePalette: () => void }) => (
      <NlIntentShortcutStrip
        query={query}
        locale={locale}
        testId="cc-nl-intent-strip"
        onExecute={(match) => {
          closePalette();
          executeDesktopIntent(match, {
            onSelectTab: props.onSelectTab,
            onCycleTheme: props.onCycleTheme,
            rawQuery: query,
          });
        }}
      />
    ),
    [locale, props.onCycleTheme, props.onSelectTab],
  );

  return (
    <CommandCenter
      {...props}
      extraActions={extraActions}
      resolveIntentEntries={resolveIntentEntries}
      renderBelowInput={renderBelowInput}
    />
  );
}
