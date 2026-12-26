/**
 * Command Palette Shell Wrapper:
 * - Preserves existing default export, props contract, and searchTranscript re-export;
 * - Injects Wave 50 zero-token NL intent routing (instant shortcut chips + keyboard entries)
 *   and quick-launch entries for Workstation Playbooks, Offline SOP Runbooks, Error Scan,
 *   and Approval Focus Filter without adding dependencies to CommandCenter.tsx.
 */
import React, { useCallback, useMemo } from 'react';
import { BellOff, BookOpen, Play, ScanSearch, ShieldAlert, Zap } from 'lucide-react';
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
  requestOpenOfflineRunbooks,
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
