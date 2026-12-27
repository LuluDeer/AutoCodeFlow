// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1493 > 900、LocalHooksAndMcpDrawer@L847 函数体 769 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Workspace Local Hooks & Masked MCP Inspector Drawer.
 *
 * Clean-room renderer UI (inspired by R13 + R12) for inspecting workspace-level
 * declarative lifecycle hooks (`.acf/hooks.json`), running interactive dry-run
 * hook tests (`toolName` + `path` + optional `args` / `sampleOutput`), and
 * previewing read-only masked local MCP server configs (`.acf/mcp.json` / `.mcp.json`).
 *
 * Design-system compliance:
 * - Tailwind v4 semantic tokens from `globals.css` (AA contrast in light & dark).
 * - Zero AntD imports, zero raw hex colors, explicit property transitions only.
 * - Explicit property transitions paired with `motion-reduce:transition-none`.
 * - Self-contained bilingual `zh` / `en` copy via `getRendererLocale()`.
 * - Never renders plaintext MCP environment / header / token secrets.
 */

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Bell,
  CheckCircle2,
  EyeOff,
  FileCode2,
  FlaskConical,
  Lock,
  Play,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type {
  DryRunHookInput,
  DryRunHookResult,
  LoadedLocalHooksConfig,
  LocalHookAction,
  LocalHookConfigStatus,
  LocalHookEvent,
  LocalHookMatchedRule,
  LocalHookNotice,
  LocalHookRule,
  LocalHookSeverity,
  LocalHookValidationIssue,
  LocalMcpServerView,
  LocalSessionStopStatus,
  PreToolUseOutcome,
  WorkspaceLocalMcpInspection,
} from '../../../main/local-agent/local-hooks-engine';
import { getRendererLocale } from '../../i18n';
import {
  Badge,
  Button,
  Input,
  NativeSelect,
  Textarea,
  cn,
  shouldDismissOnEscape,
  type StatusTone,
} from '../../ui';

export type {
  DryRunHookInput,
  DryRunHookResult,
  LoadedLocalHooksConfig,
  LocalHookAction,
  LocalHookConfigStatus,
  LocalHookEvent,
  LocalHookMatchedRule,
  LocalHookNotice,
  LocalHookRule,
  LocalHookSeverity,
  LocalHookValidationIssue,
  LocalMcpServerView,
  LocalSessionStopStatus,
  PreToolUseOutcome,
  WorkspaceLocalMcpInspection,
};

export type LocalHooksDrawerLocale = 'zh' | 'en';
export type LocalHooksDrawerTab = 'hooks' | 'tester' | 'mcp';
export type LocalHooksEventFilter = 'all' | LocalHookEvent;

export interface LocalHooksAndMcpCounts {
  enabledHooks: number;
  totalHooks: number;
  enabledMcpServers: number;
  totalMcpServers: number;
  issueCount: number;
  hasSecretEnvServers: number;
}

export interface LocalHooksAndMcpPillProps {
  hooksConfig: LoadedLocalHooksConfig | null;
  mcpInspection: WorkspaceLocalMcpInspection | null;
  open?: boolean;
  drawerId?: string;
  locale?: LocalHooksDrawerLocale;
  onClick: () => void;
  className?: string;
}

export interface LocalHooksAndMcpDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hooksConfig: LoadedLocalHooksConfig | null;
  mcpInspection: WorkspaceLocalMcpInspection | null;
  /** Optional active workspace path label shown in drawer header. */
  workspaceLabel?: string;
  /** Optional initial active tab (`'hooks' | 'tester' | 'mcp'`). */
  initialTab?: LocalHooksDrawerTab;
  /** Optional pre-populated dry-run result (useful for SSR / initial preview). */
  initialDryRunResult?: DryRunHookResult | null;
  /** IPC-backed dry-run callback; falls back to pure local preview when omitted. */
  onDryRun?: (input: DryRunHookInput) => Promise<DryRunHookResult> | DryRunHookResult;
  /** Optional reload handler to re-read `.acf/hooks.json` and MCP configs from disk. */
  onRefresh?: () => Promise<void> | void;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: LocalHooksDrawerLocale;
  id?: string;
  className?: string;
}

interface LocalHooksDrawerCopy {
  pillLabel: (hooksCount: number, mcpCount: number) => string;
  pillAria: (hooksCount: number, mcpCount: number) => string;
  drawerTitle: string;
  drawerSubtitle: string;
  declarativeBadge: string;
  refresh: string;
  refreshing: string;
  close: string;
  tabHooks: string;
  tabTester: string;
  tabMcp: string;
  filterAll: string;
  configPathLabel: string;
  statusLabels: Record<LocalHookConfigStatus, string>;
  actionLabels: Record<LocalHookAction, string>;
  decisionLabels: Record<PreToolUseOutcome, string>;
  eventLabels: Record<LocalHookEvent, string>;
  enabledBadge: string;
  disabledBadge: string;
  issuesTitle: (count: number) => string;
  noHooksTitle: string;
  noHooksHint: string;
  noMatchingHooks: string;
  matcherTool: string;
  matcherPathPrefix: string;
  matcherPathGlob: string;
  matcherArgRegex: string;
  redactPatternLabel: string;
  replacementLabel: string;
  testerTitle: string;
  testerDesc: string;
  testerEventLabel: string;
  testerToolLabel: string;
  testerToolPlaceholder: string;
  testerPathLabel: string;
  testerPathPlaceholder: string;
  testerArgsLabel: string;
  testerArgsPlaceholder: string;
  testerOutputLabel: string;
  testerOutputPlaceholder: string;
  testerStatusLabel: string;
  testerPresetsLabel: string;
  testerRunBtn: string;
  testerRunningBtn: string;
  testerResetBtn: string;
  testerError: string;
  testerResultTitle: string;
  testerMatchedRules: (count: number) => string;
  testerNoRuleMatched: string;
  testerNoticesTitle: (count: number) => string;
  testerRedactedOutputTitle: (count: number) => string;
  testerRedactedNone: string;
  mcpSecurityNotice: string;
  mcpSourceLabel: string;
  mcpNotFoundTitle: string;
  mcpNotFoundHint: string;
  mcpEnvMaskedBadge: string;
  mcpNoEnvBadge: string;
  mcpHeadersMaskedBadge: (count: number) => string;
  mcpCommandLabel: string;
  mcpUrlLabel: string;
  mcpMaskedKeysLabel: string;
  mcpReadOnlyBadge: string;
}

export const LOCAL_HOOKS_MCP_COPY: Record<LocalHooksDrawerLocale, LocalHooksDrawerCopy> = {
  zh: {
    pillLabel: (hooksCount, mcpCount) => `Hooks ${hooksCount} · MCP ${mcpCount}`,
    pillAria: (hooksCount, mcpCount) =>
      `打开工作区 Hooks 与 MCP 检查抽屉（已启用 ${hooksCount} 条 Hook、${mcpCount} 个本地 MCP 服务）`,
    drawerTitle: '工作区 Hooks 与 MCP',
    drawerSubtitle: '声明式生命周期规则校验与本地 MCP 只读脱敏预览',
    declarativeBadge: '声明式安全 · 零 Shell 执行',
    refresh: '重新加载',
    refreshing: '加载中…',
    close: '关闭抽屉',
    tabHooks: 'Hooks 规则',
    tabTester: '演练测试',
    tabMcp: '本地 MCP',
    filterAll: '全部',
    configPathLabel: '配置文件',
    statusLabels: {
      loaded: '已加载',
      missing: '未配置',
      unsafe_path: '路径拦截',
      too_large: '超出 64 KiB 上限',
      parse_error: 'JSON 解析失败',
      invalid_schema: 'Schema 校验失败',
    },
    actionLabels: {
      deny_tool: '拒绝调用',
      require_approval: '需人工审批',
      redact_output: '输出脱敏',
      notify_banner: '提示横幅',
    },
    decisionLabels: {
      allow: '放行 (ALLOW)',
      require_approval: '需审批 (REQUIRE APPROVAL)',
      deny: '已拦截 (DENY)',
    },
    eventLabels: {
      PreToolUse: 'PreToolUse（调用前）',
      PostToolUse: 'PostToolUse（调用后）',
      OnSessionStop: 'OnSessionStop（会话结束）',
    },
    enabledBadge: '启用',
    disabledBadge: '停用',
    issuesTitle: (count) => `配置校验与安全告警（${count}）`,
    noHooksTitle: '当前工作区未配置 .acf/hooks.json',
    noHooksHint:
      '可在工作区根目录创建 .acf/hooks.json，声明 deny_tool、require_approval、redact_output 与 notify_banner 规则。',
    noMatchingHooks: '当前生命周期筛选下暂无规则。',
    matcherTool: '工具匹配',
    matcherPathPrefix: '路径前缀',
    matcherPathGlob: '路径 Glob',
    matcherArgRegex: '参数正则',
    redactPatternLabel: '脱敏模式',
    replacementLabel: '替换文本',
    testerTitle: 'Hook 干跑演练（Dry-Run）',
    testerDesc: '输入 toolName 与相对路径，实时模拟工作区声明式 Hook 的判定、提示横幅与输出脱敏。',
    testerEventLabel: '生命周期事件',
    testerToolLabel: '工具名称 (toolName)',
    testerToolPlaceholder: '例如：local.edit、local.trialRun、local.read_file',
    testerPathLabel: '工作区相对路径 (path)',
    testerPathPlaceholder: '例如：.env.local、scripts/deploy.sh、src/index.ts',
    testerArgsLabel: '参数文本 (可选，匹配 argRegex)',
    testerArgsPlaceholder: '例如：--force 或 JSON 参数片段',
    testerOutputLabel: '模拟工具输出 (PostToolUse 脱敏测试)',
    testerOutputPlaceholder: '输入模拟工具返回内容，验证 redact_output 脱敏效果…',
    testerStatusLabel: '会话结束状态',
    testerPresetsLabel: '快捷场景',
    testerRunBtn: '执行演练测试',
    testerRunningBtn: '测试中…',
    testerResetBtn: '重置',
    testerError: '演练测试执行失败，请检查输入或重试。',
    testerResultTitle: '演练判定结果',
    testerMatchedRules: (count) => `命中规则（${count}）`,
    testerNoRuleMatched: '未命中任何启用的 Hook 规则，将按默认策略放行。',
    testerNoticesTitle: (count) => `触发的操作提示横幅（${count}）`,
    testerRedactedOutputTitle: (count) => `脱敏后输出预览（共替换 ${count} 处）`,
    testerRedactedNone: '输出未命中任何 redact_output 脱敏规则。',
    mcpSecurityNotice:
      '只读安全视图：所有环境变量、请求头、URL 凭据及敏感 CLI 参数值均已在主进程剥离，绝不回传明文令牌。',
    mcpSourceLabel: '配置来源',
    mcpNotFoundTitle: '未检测到本地 MCP 配置',
    mcpNotFoundHint: '支持只读检查工作区根目录下的 .acf/mcp.json 或 .mcp.json。',
    mcpEnvMaskedBadge: '含环境变量密钥（已脱敏）',
    mcpNoEnvBadge: '无环境变量密钥',
    mcpHeadersMaskedBadge: (count) => `${count} 个鉴权头（已脱敏）`,
    mcpCommandLabel: '启动命令',
    mcpUrlLabel: '服务端点',
    mcpMaskedKeysLabel: '已脱敏环境变量键名',
    mcpReadOnlyBadge: '只读预览',
  },
  en: {
    pillLabel: (hooksCount, mcpCount) => `Hooks ${hooksCount} · MCP ${mcpCount}`,
    pillAria: (hooksCount, mcpCount) =>
      `Open Workspace Hooks & MCP inspector drawer (${hooksCount} active hooks, ${mcpCount} local MCP servers)`,
    drawerTitle: 'Workspace Hooks & MCP',
    drawerSubtitle: 'Declarative lifecycle hook guardrails & read-only masked local MCP preview',
    declarativeBadge: 'Declarative Safe · No Shell Exec',
    refresh: 'Reload',
    refreshing: 'Reloading…',
    close: 'Close drawer',
    tabHooks: 'Hooks Rules',
    tabTester: 'Dry-Run Tester',
    tabMcp: 'Local MCP',
    filterAll: 'All',
    configPathLabel: 'Config file',
    statusLabels: {
      loaded: 'Loaded',
      missing: 'Not configured',
      unsafe_path: 'Path blocked',
      too_large: 'Exceeds 64 KiB cap',
      parse_error: 'JSON parse error',
      invalid_schema: 'Schema error',
    },
    actionLabels: {
      deny_tool: 'Deny Tool',
      require_approval: 'Require Approval',
      redact_output: 'Redact Output',
      notify_banner: 'Notify Banner',
    },
    decisionLabels: {
      allow: 'ALLOW',
      require_approval: 'REQUIRE APPROVAL',
      deny: 'DENY',
    },
    eventLabels: {
      PreToolUse: 'PreToolUse',
      PostToolUse: 'PostToolUse',
      OnSessionStop: 'OnSessionStop',
    },
    enabledBadge: 'Enabled',
    disabledBadge: 'Disabled',
    issuesTitle: (count) => `Validation & security notices (${count})`,
    noHooksTitle: 'No .acf/hooks.json found in this workspace',
    noHooksHint:
      'Create .acf/hooks.json in the workspace root to declare deny_tool, require_approval, redact_output, or notify_banner rules.',
    noMatchingHooks: 'No hook rules match the selected lifecycle event filter.',
    matcherTool: 'Tool glob',
    matcherPathPrefix: 'Path prefix',
    matcherPathGlob: 'Path glob',
    matcherArgRegex: 'Arg regex',
    redactPatternLabel: 'Redaction pattern',
    replacementLabel: 'Replacement',
    testerTitle: 'Interactive Dry-Run Hook Tester',
    testerDesc:
      'Test a toolName and relative path against workspace hooks to preview decisions, banners, and output redactions.',
    testerEventLabel: 'Lifecycle Event',
    testerToolLabel: 'Tool Name (toolName)',
    testerToolPlaceholder: 'e.g. local.edit, local.trialRun, local.read_file',
    testerPathLabel: 'Relative Workspace Path (path)',
    testerPathPlaceholder: 'e.g. .env.local, scripts/deploy.sh, src/index.ts',
    testerArgsLabel: 'Arguments Text (optional, for argRegex)',
    testerArgsPlaceholder: 'e.g. --force or serialized JSON arguments',
    testerOutputLabel: 'Sample Tool Output (for PostToolUse redaction)',
    testerOutputPlaceholder: 'Paste sample tool output to preview redact_output masking…',
    testerStatusLabel: 'Session Stop Status',
    testerPresetsLabel: 'Quick presets',
    testerRunBtn: 'Run Dry-Run Test',
    testerRunningBtn: 'Testing…',
    testerResetBtn: 'Reset',
    testerError: 'Failed to execute dry-run hook test. Please retry.',
    testerResultTitle: 'Dry-Run Verdict',
    testerMatchedRules: (count) => `Matched Rules (${count})`,
    testerNoRuleMatched: 'No enabled hook rule matched; default action is ALLOW.',
    testerNoticesTitle: (count) => `Emitted Operator Notices (${count})`,
    testerRedactedOutputTitle: (count) => `Redacted Output Preview (${count} replacement${count === 1 ? '' : 's'})`,
    testerRedactedNone: 'No redact_output rule modified the sample output.',
    mcpSecurityNotice:
      'Read-only security preview: all env secret values, auth headers, URL credentials, and sensitive CLI args are stripped in main process and never sent to renderer.',
    mcpSourceLabel: 'Source',
    mcpNotFoundTitle: 'No workspace MCP config detected',
    mcpNotFoundHint: 'Supports read-only inspection of .acf/mcp.json or .mcp.json in the workspace root.',
    mcpEnvMaskedBadge: 'Has masked env secrets',
    mcpNoEnvBadge: 'No env secrets',
    mcpHeadersMaskedBadge: (count) => `${count} masked header${count === 1 ? '' : 's'}`,
    mcpCommandLabel: 'Command',
    mcpUrlLabel: 'Endpoint URL',
    mcpMaskedKeysLabel: 'Masked env keys',
    mcpReadOnlyBadge: 'Read-only',
  },
};

export function summarizeHooksAndMcpCounts(
  hooksConfig: LoadedLocalHooksConfig | null,
  mcpInspection: WorkspaceLocalMcpInspection | null,
): LocalHooksAndMcpCounts {
  const rules = hooksConfig?.rules ?? [];
  const servers = mcpInspection?.servers ?? [];
  const hookIssues = hooksConfig?.issues.length ?? 0;
  const mcpIssues = mcpInspection?.issues.length ?? 0;
  return {
    enabledHooks: rules.filter((r) => r.enabled).length,
    totalHooks: rules.length,
    enabledMcpServers: servers.filter((s) => s.enabled).length,
    totalMcpServers: servers.length,
    issueCount: hookIssues + mcpIssues,
    hasSecretEnvServers: servers.filter((s) => s.hasEnvSecrets || s.hasHeaderSecrets).length,
  };
}

export function filterHooksByEvent(
  rules: readonly LocalHookRule[],
  filter: LocalHooksEventFilter,
): LocalHookRule[] {
  if (filter === 'all') return [...rules];
  return rules.filter((rule) => rule.event === filter);
}

export function hookConfigStatusTone(status: LocalHookConfigStatus): StatusTone {
  switch (status) {
    case 'loaded':
      return 'success';
    case 'missing':
      return 'neutral';
    case 'unsafe_path':
    case 'too_large':
    case 'parse_error':
    case 'invalid_schema':
      return 'danger';
  }
}

export function hookActionTone(action: LocalHookAction): StatusTone {
  switch (action) {
    case 'deny_tool':
      return 'danger';
    case 'require_approval':
      return 'warning';
    case 'redact_output':
      return 'info';
    case 'notify_banner':
      return 'accent';
  }
}

export function hookSeverityTone(severity: LocalHookSeverity): StatusTone {
  switch (severity) {
    case 'danger':
      return 'danger';
    case 'warning':
      return 'warning';
    case 'info':
      return 'info';
  }
}

export function hookDecisionTone(decision: PreToolUseOutcome): StatusTone {
  switch (decision) {
    case 'deny':
      return 'danger';
    case 'require_approval':
      return 'warning';
    case 'allow':
      return 'success';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure Browser-Safe Fallback Dry-Run Preview (linear glob, no Node deps)
// ─────────────────────────────────────────────────────────────────────────────

function normalizePreviewPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/\u0000/g, '')
    .trim()
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

function matchPreviewGlobLinear(pattern: string, value: string, pathMode: boolean): boolean {
  if (!pattern || pattern.length > 256 || value.length > 1024) return false;
  if (!pathMode) {
    let pi = 0;
    let si = 0;
    let starIdx = -1;
    let matchIdx = 0;
    while (si < value.length) {
      if (pi < pattern.length && (pattern[pi] === '?' || pattern[pi] === value[si])) {
        pi += 1;
        si += 1;
      } else if (pi < pattern.length && pattern[pi] === '*') {
        starIdx = pi;
        matchIdx = si;
        pi += 1;
      } else if (starIdx !== -1) {
        pi = starIdx + 1;
        matchIdx += 1;
        si = matchIdx;
      } else {
        return false;
      }
    }
    while (pi < pattern.length && pattern[pi] === '*') pi += 1;
    return pi === pattern.length;
  }

  const normPat = normalizePreviewPath(pattern);
  const normStr = normalizePreviewPath(value);
  type Tok = { kind: 'globstar' } | { kind: 'star' } | { kind: 'qmark' } | { kind: 'char'; ch: string };
  const tokens: Tok[] = [];
  for (let i = 0; i < normPat.length; i += 1) {
    if (normPat[i] === '*') {
      if (normPat[i + 1] === '*') {
        while (normPat[i + 1] === '*') i += 1;
        tokens.push({ kind: 'globstar' });
      } else {
        tokens.push({ kind: 'star' });
      }
    } else if (normPat[i] === '?') {
      tokens.push({ kind: 'qmark' });
    } else {
      tokens.push({ kind: 'char', ch: normPat[i] });
    }
  }

  const m = tokens.length;
  const n = normStr.length;
  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 1; i <= m; i += 1) {
    const tok = tokens[i - 1];
    curr.fill(0);
    if (tok.kind === 'globstar') {
      let seen = false;
      for (let j = 0; j <= n; j += 1) {
        if (prev[j] === 1) seen = true;
        if (seen) curr[j] = 1;
      }
      const nextTok = i < m ? tokens[i] : undefined;
      if (nextTok && nextTok.kind === 'char' && nextTok.ch === '/') {
        const nextSlash = new Uint8Array(n + 1);
        for (let j = 0; j <= n; j += 1) {
          if (curr[j] === 1 && j < n && normStr[j] === '/') nextSlash[j + 1] = 1;
          if (prev[j] === 1 && (j === 0 || normStr[j - 1] === '/')) nextSlash[j] = 1;
        }
        prev = nextSlash;
        i += 1;
        continue;
      }
    } else if (tok.kind === 'star') {
      for (let j = 0; j <= n; j += 1) {
        if (prev[j] === 1) curr[j] = 1;
        else if (j > 0 && curr[j - 1] === 1 && normStr[j - 1] !== '/') curr[j] = 1;
      }
    } else if (tok.kind === 'qmark') {
      for (let j = 1; j <= n; j += 1) {
        if (prev[j - 1] === 1 && normStr[j - 1] !== '/') curr[j] = 1;
      }
    } else {
      for (let j = 1; j <= n; j += 1) {
        if (prev[j - 1] === 1 && normStr[j - 1] === tok.ch) curr[j] = 1;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

function matchesPreviewPathPrefix(prefix: string, candidate: string): boolean {
  const normPrefix = normalizePreviewPath(prefix);
  const normCand = normalizePreviewPath(candidate);
  if (!normPrefix || !normCand) return false;
  if (normPrefix.endsWith('/')) return normCand.startsWith(normPrefix);
  if (normCand === normPrefix || normCand.startsWith(`${normPrefix}/`)) return true;
  if (normPrefix.startsWith('.') && !normPrefix.includes('/') && normCand.startsWith(`${normPrefix}.`)) {
    return true;
  }
  return false;
}

function escapeLiteralRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Pure renderer fallback dry-run evaluator (used only when `onDryRun` IPC handler
 * is not provided). Operates strictly on pre-validated `LocalHookRule[]` from main.
 */
export function evaluateDryRunPreview(
  rules: readonly LocalHookRule[],
  input: DryRunHookInput,
): DryRunHookResult {
  const event: LocalHookEvent = input.event ?? 'PreToolUse';
  const toolName = input.toolName.trim();
  const relPath = input.path?.trim() || undefined;
  const argsText = (input.argsText ?? '').slice(0, 16 * 1024);
  const sessionStatus: LocalSessionStopStatus = input.sessionStatus ?? 'succeeded';

  const matchedRules: LocalHookMatchedRule[] = [];
  const notices: LocalHookNotice[] = [];
  const appliedRedactionRuleIds: string[] = [];

  let decision: PreToolUseOutcome = 'allow';
  let denyReason: string | undefined;
  let approvalReason: string | undefined;
  let outputText = typeof input.sampleOutput === 'string' ? input.sampleOutput : '';
  let redactionCount = 0;

  for (const rule of rules) {
    if (!rule.enabled || rule.event !== event) continue;
    if (rule.sessionStatuses && rule.sessionStatuses.length > 0 && !rule.sessionStatuses.includes(sessionStatus)) {
      continue;
    }
    if (rule.matcher.tool !== undefined) {
      if (!toolName || !matchPreviewGlobLinear(rule.matcher.tool, toolName, false)) continue;
    }
    if (rule.matcher.pathPrefix !== undefined) {
      if (!relPath || !matchesPreviewPathPrefix(rule.matcher.pathPrefix, relPath)) continue;
    }
    if (rule.matcher.pathGlob !== undefined) {
      if (!relPath || !matchPreviewGlobLinear(rule.matcher.pathGlob, relPath, true)) continue;
    }
    if (rule.matcher.argRegex !== undefined) {
      if (!argsText) continue;
      try {
        const re = new RegExp(rule.matcher.argRegex, 'i');
        if (!re.test(argsText)) continue;
      } catch {
        continue;
      }
    }

    matchedRules.push({
      ruleId: rule.id,
      ...(rule.name ? { ruleName: rule.name } : {}),
      event: rule.event,
      action: rule.action,
      severity: rule.severity,
      ...(rule.reason ? { reason: rule.reason } : {}),
      ...(rule.message ? { message: rule.message } : {}),
    });

    if (event === 'PreToolUse') {
      if (rule.action === 'deny_tool') {
        decision = 'deny';
        if (!denyReason) denyReason = rule.reason || rule.message || rule.id;
      } else if (rule.action === 'require_approval') {
        if (decision !== 'deny') decision = 'require_approval';
        if (!approvalReason) approvalReason = rule.reason || rule.message || rule.id;
      }
    }

    if (event === 'PostToolUse' && rule.action === 'redact_output' && rule.pattern) {
      try {
        const src = rule.literal ? escapeLiteralRegExp(rule.pattern) : rule.pattern;
        const flags = rule.flags && rule.flags.includes('g') ? rule.flags : `${rule.flags ?? ''}g`;
        const re = new RegExp(src, flags);
        const replacement = rule.replacement ?? '[REDACTED:HOOK]';
        let hits = 0;
        const nextOut = outputText.replace(re, (m) => {
          if (m.length === 0) return m;
          hits += 1;
          return replacement;
        });
        if (hits > 0) {
          outputText = nextOut;
          redactionCount += hits;
          appliedRedactionRuleIds.push(rule.id);
        }
      } catch {
        // Ignore invalid pattern in preview mode.
      }
    }

    if (rule.action === 'notify_banner' && notices.length < 16) {
      notices.push({
        ruleId: rule.id,
        ...(rule.name ? { ruleName: rule.name } : {}),
        event: rule.event,
        severity: rule.severity,
        message: rule.message || rule.reason || rule.name || rule.id,
      });
    }
  }

  const reason = decision === 'deny' ? denyReason : decision === 'require_approval' ? approvalReason : undefined;
  return {
    event,
    toolName,
    ...(relPath ? { path: relPath } : {}),
    decision,
    ...(reason ? { reason } : {}),
    matchedRules,
    notices,
    ...(event === 'PostToolUse' ? { redactedOutput: outputText } : {}),
    redactionCount,
    appliedRedactionRuleIds,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// LocalHooksAndMcpPill
// ─────────────────────────────────────────────────────────────────────────────

export function LocalHooksAndMcpPill({
  hooksConfig,
  mcpInspection,
  open = false,
  drawerId,
  locale,
  onClick,
  className,
}: LocalHooksAndMcpPillProps): React.JSX.Element {
  const effectiveLocale: LocalHooksDrawerLocale =
    locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = LOCAL_HOOKS_MCP_COPY[effectiveLocale];
  const counts = summarizeHooksAndMcpCounts(hooksConfig, mcpInspection);
  const hasIssues = counts.issueCount > 0;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-controls={drawerId}
      aria-label={copy.pillAria(counts.enabledHooks, counts.enabledMcpServers)}
      data-testid="local-hooks-mcp-pill"
      className={cn(
        'inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium shadow-xs cursor-pointer',
        'transition-colors duration-fast ease-out motion-reduce:transition-none',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
        hasIssues
          ? 'border-danger/40 bg-danger-soft text-danger hover:bg-danger-soft'
          : open
            ? 'border-border-strong bg-accent-soft text-fg-primary'
            : 'border-border-default bg-elevated text-fg-secondary hover:border-border-strong hover:text-fg-primary',
        className,
      )}
    >
      {hasIssues ? (
        <ShieldAlert className="size-3.5 shrink-0 text-danger" aria-hidden="true" />
      ) : (
        <ShieldCheck className="size-3.5 shrink-0 text-success" aria-hidden="true" />
      )}
      <span className="tabular-nums">{copy.pillLabel(counts.enabledHooks, counts.enabledMcpServers)}</span>
      {hasIssues && (
        <Badge tone="danger" size="sm">
          {counts.issueCount}
        </Badge>
      )}
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-sections
// ─────────────────────────────────────────────────────────────────────────────

function ValidationIssuesCard({
  issues,
  title,
}: {
  issues: readonly LocalHookValidationIssue[];
  title: string;
}): React.JSX.Element | null {
  if (issues.length === 0) return null;
  return (
    <div
      role="alert"
      data-testid="hooks-mcp-issues"
      className="rounded-control border border-danger/30 bg-danger-soft p-3 text-xs text-danger space-y-1.5"
    >
      <div className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{title}</span>
      </div>
      <ul className="space-y-1 pl-5 list-disc">
        {issues.map((issue, idx) => (
          <li key={`${issue.code}-${issue.ruleId ?? idx}-${idx}`} className="break-words">
            <span className="font-mono font-medium">[{issue.code}]</span>{' '}
            {issue.ruleId ? <span className="font-mono">({issue.ruleId}) </span> : null}
            <span>{issue.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ActionIcon({ action }: { action: LocalHookAction }): React.JSX.Element {
  switch (action) {
    case 'deny_tool':
      return <Ban className="size-3 shrink-0" aria-hidden="true" />;
    case 'require_approval':
      return <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />;
    case 'redact_output':
      return <EyeOff className="size-3 shrink-0" aria-hidden="true" />;
    case 'notify_banner':
      return <Bell className="size-3 shrink-0" aria-hidden="true" />;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// LocalHooksAndMcpDrawer
// ─────────────────────────────────────────────────────────────────────────────

const TESTER_PRESETS: ReadonlyArray<{
  id: string;
  labelZh: string;
  labelEn: string;
  event: LocalHookEvent;
  toolName: string;
  path: string;
  argsText?: string;
  sampleOutput?: string;
}> = [
  {
    id: 'edit-env',
    labelZh: '编辑 .env.local',
    labelEn: 'Edit .env.local',
    event: 'PreToolUse',
    toolName: 'local.edit',
    path: '.env.local',
    argsText: '{"path":".env.local"}',
  },
  {
    id: 'trial-deploy',
    labelZh: '运行部署脚本',
    labelEn: 'Run deploy script',
    event: 'PreToolUse',
    toolName: 'local.trialRun',
    path: 'scripts/deploy.sh',
    argsText: 'bash scripts/deploy.sh --env prod',
  },
  {
    id: 'post-redact',
    labelZh: '输出脱敏检测',
    labelEn: 'PostToolUse redaction',
    event: 'PostToolUse',
    toolName: 'local.read_file',
    path: 'logs/output.log',
    sampleOutput: 'token=ACF_INTERNAL_ABCD12345678 status=ok',
  },
];

export function LocalHooksAndMcpDrawer({
  open,
  onOpenChange,
  hooksConfig,
  mcpInspection,
  workspaceLabel,
  initialTab = 'hooks',
  initialDryRunResult = null,
  onDryRun,
  onRefresh,
  locale,
  id,
  className,
}: LocalHooksAndMcpDrawerProps): React.JSX.Element | null {
  const effectiveLocale: LocalHooksDrawerLocale =
    locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = LOCAL_HOOKS_MCP_COPY[effectiveLocale];
  const generatedId = useId();
  const drawerId = id ?? `local-hooks-mcp-drawer-${generatedId}`;
  const titleId = `${drawerId}-title`;

  const [activeTab, setActiveTab] = useState<LocalHooksDrawerTab>(initialTab);
  const [eventFilter, setEventFilter] = useState<LocalHooksEventFilter>('all');
  const [refreshing, setRefreshing] = useState(false);

  // Dry-run tester state
  const [testEvent, setTestEvent] = useState<LocalHookEvent>('PreToolUse');
  const [testToolName, setTestToolName] = useState<string>('local.edit');
  const [testPath, setTestPath] = useState<string>('.env.local');
  const [testArgsText, setTestArgsText] = useState<string>('');
  const [testSampleOutput, setTestSampleOutput] = useState<string>('');
  const [testSessionStatus, setTestSessionStatus] = useState<LocalSessionStopStatus>('succeeded');
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [dryRunResult, setDryRunResult] = useState<DryRunHookResult | null>(initialDryRunResult);

  // Escape closes the non-blocking drawer cleanly when no inner overlay consumed it.
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!shouldDismissOnEscape(event, true)) return;
      onOpenChange(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onOpenChange]);

  const counts = useMemo(
    () => summarizeHooksAndMcpCounts(hooksConfig, mcpInspection),
    [hooksConfig, mcpInspection],
  );

  const rules = useMemo(() => hooksConfig?.rules ?? [], [hooksConfig]);
  const filteredRules = useMemo(() => filterHooksByEvent(rules, eventFilter), [rules, eventFilter]);
  const servers = useMemo(() => mcpInspection?.servers ?? [], [mcpInspection]);

  const handleRefresh = useCallback(async (): Promise<void> => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh, refreshing]);

  const handleRunDryRun = useCallback(
    async (e?: React.FormEvent): Promise<void> => {
      if (e) e.preventDefault();
      if (testing) return;
      setTesting(true);
      setTestError(null);
      const payload: DryRunHookInput = {
        event: testEvent,
        toolName: testToolName.trim(),
        ...(testPath.trim() ? { path: testPath.trim() } : {}),
        ...(testArgsText.trim() ? { argsText: testArgsText } : {}),
        ...(testEvent === 'PostToolUse' ? { sampleOutput: testSampleOutput } : {}),
        ...(testEvent === 'OnSessionStop' ? { sessionStatus: testSessionStatus } : {}),
      };
      try {
        const res = onDryRun
          ? await onDryRun(payload)
          : evaluateDryRunPreview(rules, payload);
        setDryRunResult(res);
      } catch {
        setTestError(copy.testerError);
      } finally {
        setTesting(false);
      }
    },
    [
      testing,
      testEvent,
      testToolName,
      testPath,
      testArgsText,
      testSampleOutput,
      testSessionStatus,
      onDryRun,
      rules,
      copy.testerError,
    ],
  );

  const handleResetTester = useCallback((): void => {
    setTestEvent('PreToolUse');
    setTestToolName('local.edit');
    setTestPath('');
    setTestArgsText('');
    setTestSampleOutput('');
    setTestSessionStatus('succeeded');
    setTestError(null);
    setDryRunResult(null);
  }, []);

  if (!open) return null;

  const hooksStatus: LocalHookConfigStatus = hooksConfig?.status ?? 'missing';
  const mcpStatus: LocalHookConfigStatus = mcpInspection?.status ?? 'missing';

  return (
    <aside
      id={drawerId}
      role="complementary"
      aria-labelledby={titleId}
      data-testid="local-hooks-mcp-drawer"
      className={cn(
        'fixed right-3 bottom-3 top-14 z-40 flex w-full max-w-xl flex-col overflow-hidden',
        'rounded-card border border-border-default bg-elevated text-fg-primary shadow-lg',
        'transition-transform duration-slow ease-out motion-reduce:transition-none',
        className,
      )}
    >
      {/* ── Header ── */}
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle bg-header px-4 py-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Shield className="size-4 shrink-0 text-accent" aria-hidden="true" />
            <h2 id={titleId} className="truncate text-sm font-semibold text-fg-primary">
              {copy.drawerTitle}
            </h2>
            <Badge tone="success" size="sm">
              <Lock className="size-3 shrink-0" aria-hidden="true" />
              {copy.declarativeBadge}
            </Badge>
          </div>
          <p className="text-xs text-fg-muted">{copy.drawerSubtitle}</p>
          {workspaceLabel ? (
            <p className="truncate font-mono text-xs text-fg-subtle" title={workspaceLabel}>
              {workspaceLabel}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onRefresh ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              aria-label={copy.refresh}
              data-testid="hooks-mcp-refresh-btn"
            >
              <RefreshCw
                className={cn(
                  'size-3.5 shrink-0',
                  refreshing && 'animate-spin motion-reduce:animate-none',
                )}
                aria-hidden="true"
              />
              <span>{refreshing ? copy.refreshing : copy.refresh}</span>
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => onOpenChange(false)}
            aria-label={copy.close}
            data-testid="hooks-mcp-close-btn"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* ── Primary Tabs ── */}
      <div
        role="tablist"
        aria-label={copy.drawerTitle}
        className="flex shrink-0 items-center gap-1 border-b border-border-subtle bg-surface px-3 py-2"
      >
        {(
          [
            {
              key: 'hooks' as const,
              label: copy.tabHooks,
              count: counts.totalHooks,
              icon: <FileCode2 className="size-3.5 shrink-0" aria-hidden="true" />,
            },
            {
              key: 'tester' as const,
              label: copy.tabTester,
              count: null,
              icon: <FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />,
            },
            {
              key: 'mcp' as const,
              label: copy.tabMcp,
              count: counts.totalMcpServers,
              icon: <Server className="size-3.5 shrink-0" aria-hidden="true" />,
            },
          ]
        ).map((tab) => {
          const selected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`hooks-mcp-tab-${tab.key}`}
              onClick={() => setActiveTab(tab.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1.5 text-xs font-medium cursor-pointer',
                'transition-colors duration-fast motion-reduce:transition-none',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
                selected
                  ? 'bg-card-selected text-fg-primary'
                  : 'text-fg-secondary hover:bg-subtle hover:text-fg-primary',
              )}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.count !== null ? (
                <Badge tone={selected ? 'accent' : 'neutral'} size="sm">
                  {tab.count}
                </Badge>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* ── Body ── */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {/* ══ TAB 1: HOOKS RULES ══ */}
        {activeTab === 'hooks' ? (
          <div className="space-y-3" data-testid="hooks-rules-panel">
            {/* Config status strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border-subtle bg-card px-3 py-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-fg-muted">{copy.configPathLabel}:</span>
                <code className="truncate font-mono text-fg-primary">
                  {hooksConfig?.configPath ?? '.acf/hooks.json'}
                </code>
              </div>
              <Badge tone={hookConfigStatusTone(hooksStatus)} size="sm">
                {copy.statusLabels[hooksStatus]}
              </Badge>
            </div>

            {hooksConfig ? (
              <ValidationIssuesCard
                issues={hooksConfig.issues}
                title={copy.issuesTitle(hooksConfig.issues.length)}
              />
            ) : null}

            {/* Event filters */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'PreToolUse', 'PostToolUse', 'OnSessionStop'] as const).map((ev) => {
                const active = eventFilter === ev;
                const count =
                  ev === 'all' ? rules.length : rules.filter((r) => r.event === ev).length;
                return (
                  <button
                    key={ev}
                    type="button"
                    onClick={() => setEventFilter(ev)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium cursor-pointer',
                      'transition-colors duration-fast motion-reduce:transition-none',
                      active
                        ? 'border-border-strong bg-accent-soft text-fg-primary'
                        : 'border-border-subtle bg-surface text-fg-secondary hover:bg-subtle hover:text-fg-primary',
                    )}
                  >
                    <span>{ev === 'all' ? copy.filterAll : ev}</span>
                    <span className="tabular-nums text-fg-subtle">{count}</span>
                  </button>
                );
              })}
            </div>

            {rules.length === 0 ? (
              <div className="rounded-card border border-border-subtle bg-card p-4 text-center space-y-1.5">
                <ShieldCheck className="mx-auto size-5 text-fg-subtle" aria-hidden="true" />
                <p className="text-sm font-medium text-fg-primary">{copy.noHooksTitle}</p>
                <p className="text-xs text-fg-muted">{copy.noHooksHint}</p>
              </div>
            ) : filteredRules.length === 0 ? (
              <p className="rounded-control border border-border-subtle bg-card px-3 py-4 text-center text-xs text-fg-muted">
                {copy.noMatchingHooks}
              </p>
            ) : (
              <ul className="space-y-2" data-testid="hooks-rules-list">
                {filteredRules.map((rule) => (
                  <li
                    key={rule.id}
                    className={cn(
                      'rounded-card border border-border-subtle bg-card p-3 space-y-2',
                      !rule.enabled && 'opacity-65',
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-sm text-fg-primary">
                            {rule.name || rule.id}
                          </span>
                          {rule.name ? (
                            <code className="rounded-sm bg-subtle px-1.5 py-0.5 font-mono text-xs text-fg-muted">
                              {rule.id}
                            </code>
                          ) : null}
                        </div>
                        {rule.description ? (
                          <p className="mt-0.5 text-xs text-fg-muted">{rule.description}</p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge tone="neutral" size="sm">
                          {rule.event}
                        </Badge>
                        <Badge tone={hookActionTone(rule.action)} size="sm">
                          <ActionIcon action={rule.action} />
                          <span>{copy.actionLabels[rule.action]}</span>
                        </Badge>
                        <Badge tone={rule.enabled ? 'success' : 'neutral'} size="sm">
                          {rule.enabled ? copy.enabledBadge : copy.disabledBadge}
                        </Badge>
                      </div>
                    </div>

                    {/* Matcher badges */}
                    {(rule.matcher.tool ||
                      rule.matcher.pathPrefix ||
                      rule.matcher.pathGlob ||
                      rule.matcher.argRegex) ? (
                      <div className="flex flex-wrap gap-1.5 text-xs">
                        {rule.matcher.tool ? (
                          <span className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-surface px-2 py-0.5 font-mono text-fg-secondary">
                            <Wrench className="size-3 text-fg-subtle" aria-hidden="true" />
                            <span>{copy.matcherTool}:</span>
                            <strong className="text-fg-primary">{rule.matcher.tool}</strong>
                          </span>
                        ) : null}
                        {rule.matcher.pathPrefix ? (
                          <span className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-surface px-2 py-0.5 font-mono text-fg-secondary">
                            <span>{copy.matcherPathPrefix}:</span>
                            <strong className="text-fg-primary">{rule.matcher.pathPrefix}</strong>
                          </span>
                        ) : null}
                        {rule.matcher.pathGlob ? (
                          <span className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-surface px-2 py-0.5 font-mono text-fg-secondary">
                            <span>{copy.matcherPathGlob}:</span>
                            <strong className="text-fg-primary">{rule.matcher.pathGlob}</strong>
                          </span>
                        ) : null}
                        {rule.matcher.argRegex ? (
                          <span className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-surface px-2 py-0.5 font-mono text-fg-secondary">
                            <span>{copy.matcherArgRegex}:</span>
                            <strong className="text-fg-primary">{rule.matcher.argRegex}</strong>
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Action detail */}
                    {rule.pattern ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-sm bg-surface px-2.5 py-1.5 text-xs font-mono text-fg-secondary">
                        <span>
                          {copy.redactPatternLabel}:{' '}
                          <strong className="text-fg-primary">{rule.pattern}</strong>
                        </span>
                        {rule.replacement ? (
                          <span>
                            {copy.replacementLabel}:{' '}
                            <strong className="text-info">{rule.replacement}</strong>
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {rule.reason || rule.message ? (
                      <p className="text-xs text-fg-secondary">
                        {rule.reason || rule.message}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {/* ══ TAB 2: INTERACTIVE DRY-RUN HOOK TESTER ══ */}
        {activeTab === 'tester' ? (
          <div className="space-y-3" data-testid="hooks-dry-run-panel">
            <div className="rounded-card border border-border-subtle bg-card p-3 space-y-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-fg-primary">{copy.testerTitle}</h3>
                <p className="text-xs text-fg-muted">{copy.testerDesc}</p>
              </div>

              {/* Quick presets */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-fg-subtle">{copy.testerPresetsLabel}:</span>
                {TESTER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setTestEvent(preset.event);
                      setTestToolName(preset.toolName);
                      setTestPath(preset.path);
                      setTestArgsText(preset.argsText ?? '');
                      setTestSampleOutput(preset.sampleOutput ?? '');
                      setTestError(null);
                    }}
                    className="rounded-full border border-border-subtle bg-surface px-2 py-0.5 text-xs text-fg-secondary hover:border-border-default hover:text-fg-primary transition-colors duration-fast motion-reduce:transition-none cursor-pointer"
                  >
                    {effectiveLocale === 'en' ? preset.labelEn : preset.labelZh}
                  </button>
                ))}
              </div>

              <form onSubmit={(e) => void handleRunDryRun(e)} className="space-y-2.5">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium text-fg-secondary">{copy.testerEventLabel}</span>
                    <NativeSelect
                      value={testEvent}
                      onChange={(e) => setTestEvent(e.target.value as LocalHookEvent)}
                      data-testid="dry-run-event-select"
                    >
                      <option value="PreToolUse">{copy.eventLabels.PreToolUse}</option>
                      <option value="PostToolUse">{copy.eventLabels.PostToolUse}</option>
                      <option value="OnSessionStop">{copy.eventLabels.OnSessionStop}</option>
                    </NativeSelect>
                  </label>

                  {testEvent === 'OnSessionStop' ? (
                    <label className="space-y-1 text-xs">
                      <span className="font-medium text-fg-secondary">{copy.testerStatusLabel}</span>
                      <NativeSelect
                        value={testSessionStatus}
                        onChange={(e) =>
                          setTestSessionStatus(e.target.value as LocalSessionStopStatus)
                        }
                        data-testid="dry-run-status-select"
                      >
                        <option value="succeeded">succeeded</option>
                        <option value="failed">failed</option>
                        <option value="aborted">aborted</option>
                        <option value="stopped">stopped</option>
                      </NativeSelect>
                    </label>
                  ) : (
                    <label className="space-y-1 text-xs">
                      <span className="font-medium text-fg-secondary">{copy.testerToolLabel}</span>
                      <Input
                        inputSize="sm"
                        value={testToolName}
                        onChange={(e) => setTestToolName(e.target.value)}
                        placeholder={copy.testerToolPlaceholder}
                        data-testid="dry-run-tool-input"
                      />
                    </label>
                  )}
                </div>

                {testEvent !== 'OnSessionStop' ? (
                  <>
                    <label className="block space-y-1 text-xs">
                      <span className="font-medium text-fg-secondary">{copy.testerPathLabel}</span>
                      <Input
                        inputSize="sm"
                        value={testPath}
                        onChange={(e) => setTestPath(e.target.value)}
                        placeholder={copy.testerPathPlaceholder}
                        data-testid="dry-run-path-input"
                      />
                    </label>

                    <label className="block space-y-1 text-xs">
                      <span className="font-medium text-fg-secondary">{copy.testerArgsLabel}</span>
                      <Input
                        inputSize="sm"
                        value={testArgsText}
                        onChange={(e) => setTestArgsText(e.target.value)}
                        placeholder={copy.testerArgsPlaceholder}
                        data-testid="dry-run-args-input"
                      />
                    </label>
                  </>
                ) : null}

                {testEvent === 'PostToolUse' ? (
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-fg-secondary">{copy.testerOutputLabel}</span>
                    <Textarea
                      rows={3}
                      value={testSampleOutput}
                      onChange={(e) => setTestSampleOutput(e.target.value)}
                      placeholder={copy.testerOutputPlaceholder}
                      data-testid="dry-run-output-input"
                    />
                  </label>
                ) : null}

                {testError ? (
                  <p role="alert" className="text-xs text-danger">
                    {testError}
                  </p>
                ) : null}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button variant="ghost" size="sm" onClick={handleResetTester}>
                    {copy.testerResetBtn}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={testing}
                    data-testid="dry-run-submit-btn"
                  >
                    <Play className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{testing ? copy.testerRunningBtn : copy.testerRunBtn}</span>
                  </Button>
                </div>
              </form>
            </div>

            {/* Dry-Run Verdict Result */}
            {dryRunResult ? (
              <div
                data-testid="dry-run-result-card"
                className="rounded-card border border-border-default bg-card p-3 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="size-4 text-accent shrink-0" aria-hidden="true" />
                    <h4 className="text-sm font-semibold text-fg-primary">
                      {copy.testerResultTitle}
                    </h4>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge tone="neutral" size="sm">
                      {dryRunResult.event}
                    </Badge>
                    <Badge
                      tone={hookDecisionTone(dryRunResult.decision)}
                      size="md"
                      data-testid="dry-run-decision-badge"
                    >
                      {copy.decisionLabels[dryRunResult.decision]}
                    </Badge>
                  </div>
                </div>

                {dryRunResult.reason ? (
                  <p className="rounded-control bg-surface px-2.5 py-2 text-xs text-fg-primary">
                    {dryRunResult.reason}
                  </p>
                ) : null}

                {/* Matched rules */}
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-fg-secondary">
                    {copy.testerMatchedRules(dryRunResult.matchedRules.length)}
                  </p>
                  {dryRunResult.matchedRules.length === 0 ? (
                    <p className="text-xs text-fg-muted">{copy.testerNoRuleMatched}</p>
                  ) : (
                    <ul className="space-y-1">
                      {dryRunResult.matchedRules.map((item, idx) => (
                        <li
                          key={`${item.ruleId}-${idx}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border-subtle bg-surface px-2.5 py-1.5 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-medium text-fg-primary">
                              {item.ruleId}
                            </span>
                            {item.ruleName ? (
                              <span className="ml-1.5 text-fg-secondary">{item.ruleName}</span>
                            ) : null}
                          </div>
                          <Badge tone={hookActionTone(item.action)} size="sm">
                            {copy.actionLabels[item.action]}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Emitted notices */}
                {dryRunResult.notices.length > 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-fg-secondary">
                      {copy.testerNoticesTitle(dryRunResult.notices.length)}
                    </p>
                    <ul className="space-y-1">
                      {dryRunResult.notices.map((notice, idx) => (
                        <li
                          key={`${notice.ruleId}-${idx}`}
                          className="flex items-start gap-2 rounded-sm border border-border-subtle bg-surface px-2.5 py-1.5 text-xs"
                        >
                          <Badge tone={hookSeverityTone(notice.severity)} size="sm">
                            {notice.severity}
                          </Badge>
                          <span className="text-fg-primary">{notice.message}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {/* PostToolUse Redacted Output Preview */}
                {dryRunResult.event === 'PostToolUse' ? (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-fg-secondary">
                      {dryRunResult.redactionCount > 0
                        ? copy.testerRedactedOutputTitle(dryRunResult.redactionCount)
                        : copy.testerRedactedNone}
                    </p>
                    {dryRunResult.redactedOutput !== undefined ? (
                      <pre
                        data-testid="dry-run-redacted-output"
                        className="max-h-40 overflow-auto rounded-code border border-border-subtle bg-surface p-2.5 font-mono text-xs text-fg-primary whitespace-pre-wrap break-all"
                      >
                        {dryRunResult.redactedOutput}
                      </pre>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* ══ TAB 3: MASKED LOCAL MCP SERVERS PREVIEW ══ */}
        {activeTab === 'mcp' ? (
          <div className="space-y-3" data-testid="local-mcp-panel">
            {/* Security read-only notice */}
            <div className="flex items-start gap-2 rounded-control border border-border-subtle bg-info-soft px-3 py-2 text-xs text-info">
              <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.mcpSecurityNotice}</span>
            </div>

            {/* Source strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border-subtle bg-card px-3 py-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-fg-muted">{copy.mcpSourceLabel}:</span>
                <code className="truncate font-mono text-fg-primary">
                  {mcpInspection?.sourcePath ?? '.acf/mcp.json / .mcp.json'}
                </code>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge tone="neutral" size="sm">
                  {copy.mcpReadOnlyBadge}
                </Badge>
                <Badge tone={hookConfigStatusTone(mcpStatus)} size="sm">
                  {copy.statusLabels[mcpStatus]}
                </Badge>
              </div>
            </div>

            {mcpInspection ? (
              <ValidationIssuesCard
                issues={mcpInspection.issues}
                title={copy.issuesTitle(mcpInspection.issues.length)}
              />
            ) : null}

            {servers.length === 0 ? (
              <div className="rounded-card border border-border-subtle bg-card p-4 text-center space-y-1.5">
                <Server className="mx-auto size-5 text-fg-subtle" aria-hidden="true" />
                <p className="text-sm font-medium text-fg-primary">{copy.mcpNotFoundTitle}</p>
                <p className="text-xs text-fg-muted">{copy.mcpNotFoundHint}</p>
              </div>
            ) : (
              <ul className="space-y-2" data-testid="local-mcp-servers-list">
                {servers.map((server) => (
                  <li
                    key={server.name}
                    className={cn(
                      'rounded-card border border-border-subtle bg-card p-3 space-y-2',
                      !server.enabled && 'opacity-65',
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Terminal className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
                        <span className="truncate font-semibold text-sm text-fg-primary">
                          {server.name}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge tone="neutral" size="sm">
                          {server.transport}
                        </Badge>
                        <Badge tone={server.enabled ? 'success' : 'neutral'} size="sm">
                          {server.enabled ? copy.enabledBadge : copy.disabledBadge}
                        </Badge>
                        <Badge tone={server.hasEnvSecrets ? 'warning' : 'neutral'} size="sm">
                          <EyeOff className="size-3 shrink-0" aria-hidden="true" />
                          <span>
                            {server.hasEnvSecrets ? copy.mcpEnvMaskedBadge : copy.mcpNoEnvBadge}
                          </span>
                        </Badge>
                        {server.hasHeaderSecrets ? (
                          <Badge tone="warning" size="sm">
                            {copy.mcpHeadersMaskedBadge(server.headerKeys.length)}
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    {server.command ? (
                      <div className="rounded-code border border-border-subtle bg-surface px-2.5 py-1.5 font-mono text-xs text-fg-secondary break-all">
                        <span className="text-fg-subtle">{copy.mcpCommandLabel}: </span>
                        <span className="text-fg-primary">
                          {[server.command, ...server.args].join(' ')}
                        </span>
                      </div>
                    ) : null}

                    {server.url ? (
                      <div className="rounded-code border border-border-subtle bg-surface px-2.5 py-1.5 font-mono text-xs text-fg-secondary break-all">
                        <span className="text-fg-subtle">{copy.mcpUrlLabel}: </span>
                        <span className="text-fg-primary">{server.url}</span>
                      </div>
                    ) : null}

                    {server.maskedEnv.length > 0 ? (
                      <div className="space-y-1">
                        <span className="text-xs text-fg-subtle">{copy.mcpMaskedKeysLabel}:</span>
                        <div className="flex flex-wrap gap-1.5">
                          {server.maskedEnv.map((entry) => (
                            <span
                              key={entry.key}
                              className={cn(
                                'inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 font-mono text-xs',
                                entry.sensitive
                                  ? 'border-warning/30 bg-warning-soft text-warning'
                                  : 'border-border-subtle bg-surface text-fg-secondary',
                              )}
                            >
                              <span>{entry.key}</span>
                              <span aria-hidden="true">=</span>
                              <span>{entry.masked}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
