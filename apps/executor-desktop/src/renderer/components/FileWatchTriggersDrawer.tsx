// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1769 > 900、FileWatchTriggersDrawer@L764 函数体 1156 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Local File-Watch Automation Triggers Drawer
 *
 * Configures local desktop workstation file-watch automation rules that trigger
 * governed SOPs, digital employees, or local playbooks when workspace files change.
 *
 * Features:
 *  - Configured trigger rule cards with live status indicator and Enable/Disable switch
 *  - Create/Edit rule form with real-time watch-directory safety guard (blocks `/`, `C:\`,
 *    `~/.ssh`, `~/.aws`, and `..` path traversal), glob/ignore patterns, debounce/cooldown,
 *    hourly rate cap, target selector (SOP / Employee / Local Playbook), and payload template
 *  - "Test Pattern" dry-run simulator with rendered payload preview (delegates to IPC
 *    `onSimulateEvent` when wired, or falls back to pure local evaluation)
 *  - Bounded Recent Trigger History log (up to 100 entries) with outcome filtering
 *
 * Styling strictly uses globals.css semantic tokens via Tailwind v4 + Radix UI primitives
 * (zero AntD imports, zero hardcoded hex colors, explicit property transitions only, AA contrast
 * in both light and dark themes, reduced-motion safe).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  FolderOpen,
  FolderSearch,
  History,
  Pencil,
  Play,
  Plus,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import {
  DEFAULT_COOLDOWN_MS,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_IGNORE_PATTERNS,
  DEFAULT_MAX_TRIGGERS_PER_HOUR,
  MAX_COOLDOWN_MS,
  MAX_DEBOUNCE_MS,
  MAX_TRIGGER_HISTORY_ENTRIES,
  MAX_TRIGGER_RULES,
  MAX_TRIGGERS_PER_HOUR,
  MIN_COOLDOWN_MS,
  MIN_DEBOUNCE_MS,
  MIN_TRIGGERS_PER_HOUR,
  VALID_FILE_WATCH_EVENTS,
  basenameOfPosixPath,
  clampCooldownMs,
  clampDebounceMs,
  clampMaxTriggersPerHour,
  evaluateTriggerRuleMatch,
  joinWatchPath,
  normalizeTriggerRule,
  renderTriggerPayloadTemplate,
  sanitizeWatchGlobPattern,
  validateTriggerRule,
  validateWatchDir,
  type FileWatchEventType,
  type FileWatchTargetKind,
  type FileWatchTriggerHistoryEntry,
  type FileWatchTriggerOutcome,
  type FileWatchTriggerRule,
} from '../../main/local-triggers/file-watch-triggers-pure';
import { getRendererLocale } from '../i18n';
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  Field,
  Input,
  NativeSelect,
  Separator,
  SheetContent,
  StatusDot,
  Switch,
  Textarea,
  cn,
  type StatusTone,
} from '../ui';

/* ============================================================================
 * 1. Types & Constants
 * ========================================================================== */

export const FILE_WATCH_TRIGGERS_STORAGE_PREFIX = 'acf:desktop:file-watch-triggers:v1:';
const DEFAULT_WORKSPACE_SLOT = '__default__';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface FileWatchTargetOption {
  kind: FileWatchTargetKind;
  id: string;
  label: string;
}

export interface FileWatchRuleRuntimeStatusSummary {
  ruleId: string;
  watching: boolean;
  lastError: string | null;
  pendingDebounceCount: number;
  cooldownRemainingMs: number;
  remainingHourlyQuota: number;
  lastTriggeredAtMs: number | null;
  totalTriggered: number;
}

export interface FileWatchDryRunPreview {
  ok: boolean;
  ruleId: string;
  wouldTrigger: boolean;
  reason: string;
  normalizedPath: string;
  matchedPattern: string | null;
  ignoredByPattern: string | null;
  cooldownRemainingMs?: number;
  remainingHourlyQuota?: number;
  renderedPayload: string | null;
}

export interface FileWatchTriggersDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Current workspace directory path used as default watch directory for new rules */
  workspacePath?: string | null;
  /** Optional controlled rules (e.g. from Electron main IPC) */
  rules?: readonly FileWatchTriggerRule[];
  /** Optional runtime status per rule from Electron main manager */
  statuses?: readonly FileWatchRuleRuntimeStatusSummary[];
  /** Optional controlled trigger history entries (newest-first, max 100) */
  history?: readonly FileWatchTriggerHistoryEntry[];
  /** Optional governed SOP / employee / playbook targets for quick selection */
  targetOptions?: readonly FileWatchTargetOption[];
  /** Optional injected storage for standalone persistence & deterministic tests */
  storage?: StorageLike | null;
  /** Display locale override (defaults to getRendererLocale()) */
  locale?: 'zh' | 'en';
  /** Fired whenever rules are created, edited, toggled, or deleted */
  onRulesChange?: (rules: FileWatchTriggerRule[]) => void | Promise<void>;
  /** Optional main-process dry-run bridge; falls back to pure local matcher when omitted */
  onSimulateEvent?: (input: {
    ruleId: string;
    relativePath: string;
    eventType: FileWatchEventType;
  }) => Promise<FileWatchDryRunPreview> | FileWatchDryRunPreview;
  /** Optional callback to clear main-process recent trigger history */
  onClearHistory?: () => void | Promise<void>;
  /** Optional native directory picker bridge */
  onPickDirectory?: () => Promise<string | null>;
  className?: string;
}

interface RuleDraftForm {
  id: string | null;
  name: string;
  enabled: boolean;
  watchDir: string;
  globText: string;
  ignoreText: string;
  events: FileWatchEventType[];
  debounceMs: string;
  cooldownMs: string;
  maxTriggersPerHour: string;
  targetKind: FileWatchTargetKind;
  targetId: string;
  payloadTemplate: string;
}

type HistoryFilter = 'all' | 'dispatched' | 'dry_run' | 'suppressed' | 'error';

/* ============================================================================
 * 2. Pure Helpers (Storage, Pattern Parsing & Standalone Dry-Run Preview)
 * ========================================================================== */

function normalizeWorkspaceKey(workspacePath?: string | null): string {
  if (typeof workspacePath !== 'string') return '';
  let value = workspacePath.trim();
  if (!value) return '';
  value = value.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (value.length > 1 && value.endsWith('/') && !/^[A-Za-z]:\/$/.test(value)) {
    value = value.slice(0, -1);
  }
  return value;
}

export function fileWatchTriggersStorageKey(workspacePath?: string | null): string {
  const norm = normalizeWorkspaceKey(workspacePath);
  if (!norm) return `${FILE_WATCH_TRIGGERS_STORAGE_PREFIX}${DEFAULT_WORKSPACE_SLOT}`;
  const canonical = /^[A-Z]:\//.test(norm)
    ? `${norm[0].toLowerCase()}${norm.slice(1)}`
    : norm;
  return `${FILE_WATCH_TRIGGERS_STORAGE_PREFIX}${encodeURIComponent(canonical)}`;
}

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
      if (candidate && typeof candidate.getItem === 'function') return candidate;
    }
  } catch {
    return null;
  }
  return null;
}

/** Parses comma- or newline-separated glob inputs into deduplicated sanitized patterns. */
export function parsePatternInput(raw: string): string[] {
  const parts = String(raw ?? '').split(/[\n,]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const clean = sanitizeWatchGlobPattern(part);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function formatPatternInput(patterns: readonly string[]): string {
  return patterns.join(', ');
}

export function loadStoredFileWatchTriggers(
  workspacePath?: string | null,
  storage?: StorageLike | null,
): FileWatchTriggerRule[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(fileWatchTriggersStorageKey(workspacePath));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: FileWatchTriggerRule[] = [];
    const seenIds = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rule = normalizeTriggerRule(item as Partial<FileWatchTriggerRule>);
      if (seenIds.has(rule.id)) continue;
      seenIds.add(rule.id);
      out.push(rule);
      if (out.length >= MAX_TRIGGER_RULES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveStoredFileWatchTriggers(
  rules: readonly FileWatchTriggerRule[],
  workspacePath?: string | null,
  storage?: StorageLike | null,
): FileWatchTriggerRule[] {
  const clean: FileWatchTriggerRule[] = [];
  const seenIds = new Set<string>();
  for (const item of rules) {
    const normalized = normalizeTriggerRule(item);
    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    clean.push(normalized);
    if (clean.length >= MAX_TRIGGER_RULES) break;
  }
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(fileWatchTriggersStorageKey(workspacePath), JSON.stringify(clean));
    } catch {
      /* ignore quota / privacy write errors */
    }
  }
  return clean;
}

/**
 * Pure local dry-run preview used when `onSimulateEvent` IPC callback is not wired
 * (e.g., standalone preview or testing a draft rule before saving).
 */
export function runLocalDryRunPreview(
  rule: FileWatchTriggerRule,
  relativePath: string,
  eventType: FileWatchEventType,
  nowMs: number = Date.now(),
): FileWatchDryRunPreview {
  const evaluation = evaluateTriggerRuleMatch(rule, relativePath, eventType, {
    ignoreEnabledFlag: false,
  });
  let renderedPayload: string | null = null;
  if (evaluation.matched && evaluation.matchedPattern) {
    const timestamp = new Date(nowMs).toISOString();
    const absolutePath = rule.watchDir
      ? joinWatchPath(rule.watchDir, evaluation.normalizedPath)
      : evaluation.normalizedPath;
    renderedPayload = renderTriggerPayloadTemplate(rule.payloadTemplate, {
      ruleId: rule.id,
      ruleName: rule.name,
      event: eventType,
      relativePath: evaluation.normalizedPath,
      absolutePath,
      watchDir: rule.watchDir,
      fileName: basenameOfPosixPath(evaluation.normalizedPath),
      matchedPattern: evaluation.matchedPattern,
      targetKind: rule.targetKind,
      targetId: rule.targetId,
      timestamp,
      coalescedCount: 1,
    });
  }

  return {
    ok: true,
    ruleId: rule.id,
    wouldTrigger: evaluation.matched,
    reason: evaluation.reason,
    normalizedPath: evaluation.normalizedPath,
    matchedPattern: evaluation.matchedPattern,
    ignoredByPattern: evaluation.ignoredByPattern,
    renderedPayload,
  };
}

/* ============================================================================
 * 3. Bilingual Copy Dictionary (zh / en)
 * ========================================================================== */

interface FileWatchTriggersCopy {
  title: string;
  subtitle: string;
  closeAria: string;
  activeSummary: (active: number, total: number) => string;
  historyCountBadge: (count: number) => string;
  newRuleBtn: string;
  presetLogBtn: string;
  presetCsvBtn: string;
  rulesSectionTitle: string;
  emptyRulesTitle: string;
  emptyRulesHint: string;
  watchingBadge: string;
  pausedBadge: string;
  errorBadge: string;
  toggleRuleAria: (name: string) => string;
  editRuleAria: string;
  deleteRuleAria: string;
  confirmDeleteBtn: string;
  cancelBtn: string;
  formCreateTitle: string;
  formEditTitle: string;
  fieldName: string;
  fieldNamePlaceholder: string;
  fieldWatchDir: string;
  fieldWatchDirPlaceholder: string;
  pickDirBtn: string;
  dirGuardSafe: string;
  fieldGlobs: string;
  fieldGlobsPlaceholder: string;
  fieldGlobsHint: string;
  fieldIgnores: string;
  fieldIgnoresPlaceholder: string;
  fieldEvents: string;
  fieldDebounce: string;
  fieldCooldown: string;
  fieldRateCap: string;
  fieldTargetKind: string;
  fieldTargetId: string;
  fieldTargetIdPlaceholder: string;
  fieldPayloadTemplate: string;
  fieldPayloadTemplatePlaceholder: string;
  fieldPayloadTemplateHint: string;
  saveRuleBtn: string;
  savedNotice: (name: string) => string;
  deletedNotice: (name: string) => string;
  toggledNotice: (name: string, enabled: boolean) => string;
  testSectionTitle: string;
  testSectionHint: string;
  testRuleLabel: string;
  testDraftOption: string;
  testPathLabel: string;
  testPathPlaceholder: string;
  testEventLabel: string;
  testRunBtn: string;
  testNoRuleHint: string;
  testMatchedLabel: (pattern: string) => string;
  testIgnoredLabel: (pattern: string) => string;
  testBlockedLabel: (reason: string) => string;
  testPayloadPreviewLabel: string;
  historySectionTitle: string;
  historySectionHint: string;
  historyClearBtn: string;
  historyEmpty: string;
  coalescedLabel: (count: number) => string;
  dryRunTag: string;
  timingSummary: (debounceMs: number, cooldownMs: number, maxPerHour: number) => string;
  quotaRemaining: (remaining: number, total: number) => string;
  events: Record<FileWatchEventType, string>;
  targetKinds: Record<FileWatchTargetKind, string>;
  outcomes: Record<FileWatchTriggerOutcome, string>;
  filters: Record<HistoryFilter, string>;
  reasons: Record<string, string>;
}

const FILE_WATCH_TRIGGERS_COPY: Record<'zh' | 'en', FileWatchTriggersCopy> = {
  zh: {
    title: '本地文件触发自动化',
    subtitle: '监听本机工作区文件变更，经去抖、冷却与小时配额治理后自动触发受控 SOP / 数字员工 / 本地剧本',
    closeAria: '关闭本地文件触发自动化抽屉',
    activeSummary: (active, total) => `${active}/${total} 监听中`,
    historyCountBadge: (count) => `历史 ${count}/${MAX_TRIGGER_HISTORY_ENTRIES}`,
    newRuleBtn: '新建触发规则',
    presetLogBtn: '模板：日志告警',
    presetCsvBtn: '模板：CSV 入库',
    rulesSectionTitle: '已配置文件监听规则',
    emptyRulesTitle: '尚未配置文件触发规则',
    emptyRulesHint: '点击「新建触发规则」或选用上方快捷模板，让工作站自动响应日志、报表或产物落地事件。',
    watchingBadge: '监听中',
    pausedBadge: '已暂停',
    errorBadge: '异常',
    toggleRuleAria: (name) => `切换触发规则「${name}」启用状态`,
    editRuleAria: '编辑触发规则',
    deleteRuleAria: '删除触发规则',
    confirmDeleteBtn: '确认删除',
    cancelBtn: '取消',
    formCreateTitle: '新建文件监听触发规则',
    formEditTitle: '编辑文件监听触发规则',
    fieldName: '规则名称',
    fieldNamePlaceholder: '如：服务错误日志自动巡检',
    fieldWatchDir: '监听目录（绝对路径）',
    fieldWatchDirPlaceholder: '如：/Users/work/project/logs',
    pickDirBtn: '选择目录',
    dirGuardSafe: '目录安全校验通过（已拦截根目录 / 路径穿越 / ~/.ssh / ~/.aws）',
    fieldGlobs: '匹配 Glob 模式（逗号或换行分隔）',
    fieldGlobsPlaceholder: '**/*.log, *.csv',
    fieldGlobsHint: '支持 *、**、?、[a-z]、{a,b}，无 ReDoS 回溯风险',
    fieldIgnores: '忽略 Glob 模式',
    fieldIgnoresPlaceholder: '.git/**, node_modules/**, .env*',
    fieldEvents: '监听事件类型',
    fieldDebounce: `去抖 (${MIN_DEBOUNCE_MS}-${MAX_DEBOUNCE_MS} ms)`,
    fieldCooldown: `冷却 (${MIN_COOLDOWN_MS}-${MAX_COOLDOWN_MS} ms)`,
    fieldRateCap: `小时上限 (${MIN_TRIGGERS_PER_HOUR}-${MAX_TRIGGERS_PER_HOUR}/h)`,
    fieldTargetKind: '触发目标类型',
    fieldTargetId: '目标 ID',
    fieldTargetIdPlaceholder: '如：sop-log-triage / emp-ops-01',
    fieldPayloadTemplate: 'Payload 模板（可选，留空输出标准 JSON）',
    fieldPayloadTemplatePlaceholder:
      '{"file": "{{relativePath}}", "event": "{{event}}", "rule": "{{ruleName}}"}',
    fieldPayloadTemplateHint:
      '可用变量：{{ruleId}} {{ruleName}} {{event}} {{relativePath}} {{absolutePath}} {{watchDir}} {{fileName}} {{matchedPattern}} {{timestamp}}',
    saveRuleBtn: '保存规则',
    savedNotice: (name) => `已保存触发规则「${name}」`,
    deletedNotice: (name) => `已删除触发规则「${name}」`,
    toggledNotice: (name, enabled) =>
      enabled ? `已启用规则「${name}」` : `已暂停规则「${name}」`,
    testSectionTitle: '规则 Dry-Run 测试（Test Pattern）',
    testSectionHint: '输入相对路径与事件类型进行无副作用干跑测试，不会真实触发目标或扣减小时配额',
    testRuleLabel: '选择测试规则',
    testDraftOption: '当前编辑中的草稿规则',
    testPathLabel: '测试相对路径',
    testPathPlaceholder: '如：logs/2026/error.log 或 .env.local',
    testEventLabel: '模拟事件',
    testRunBtn: '执行测试',
    testNoRuleHint: '请先新建规则或打开规则编辑器后再进行模式测试。',
    testMatchedLabel: (pattern) => `命中触发（匹配模式：${pattern}）`,
    testIgnoredLabel: (pattern) => `已被忽略（命中忽略规则：${pattern}）`,
    testBlockedLabel: (reason) => `未触发（${reason}）`,
    testPayloadPreviewLabel: 'Payload 预览',
    historySectionTitle: '最近触发历史',
    historySectionHint: `环形缓冲最多保留最近 ${MAX_TRIGGER_HISTORY_ENTRIES} 条实况与干跑记录`,
    historyClearBtn: '清空记录',
    historyEmpty: '暂无触发记录。启用规则或使用上方 Dry-Run 测试后，记录将实时出现在这里。',
    coalescedLabel: (count) => `合并 ${count} 次事件`,
    dryRunTag: '干跑',
    timingSummary: (debounceMs, cooldownMs, maxPerHour) =>
      `去抖 ${debounceMs}ms · 冷却 ${Math.round(cooldownMs / 1000)}s · 上限 ${maxPerHour}/h`,
    quotaRemaining: (remaining, total) => `余量 ${remaining}/${total}`,
    events: {
      create: '新建',
      change: '修改',
      delete: '删除',
    },
    targetKinds: {
      sop: '受控 SOP',
      employee: '数字员工',
      local_playbook: '本地剧本',
    },
    outcomes: {
      dispatched: '已触发',
      dry_run: '干跑命中',
      suppressed_cooldown: '冷却抑制',
      suppressed_rate_limit: '配额限流',
      ignored: '未命中/忽略',
      error: '执行异常',
    },
    filters: {
      all: '全部',
      dispatched: '已触发',
      dry_run: '干跑',
      suppressed: '已抑制',
      error: '异常',
    },
    reasons: {
      matched: '规则命中，将按配置派发目标',
      rule_disabled: '规则当前处于暂停状态',
      invalid_path: '相对路径非法（不允许绝对路径或 .. 穿越）',
      event_not_subscribed: '该规则未订阅此文件事件类型',
      ignored_pattern: '路径命中忽略规则，安全跳过',
      no_glob_match: '路径未匹配任何 Glob 规则',
      suppressed_cooldown: '规则处于冷却窗口内，已抑制触发',
      suppressed_rate_limit: '已达小时触发上限（令牌桶耗尽）',
      rule_not_found: '未找到对应规则',
    },
  },
  en: {
    title: 'File-Watch Automation Triggers',
    subtitle:
      'Watch local workspace directories and trigger governed SOPs, employees, or playbooks with debounce, cooldown, and hourly rate caps',
    closeAria: 'Close File-Watch Automation Triggers drawer',
    activeSummary: (active, total) => `${active}/${total} active`,
    historyCountBadge: (count) => `History ${count}/${MAX_TRIGGER_HISTORY_ENTRIES}`,
    newRuleBtn: 'New Trigger Rule',
    presetLogBtn: 'Preset: Log Triage',
    presetCsvBtn: 'Preset: CSV Ingest',
    rulesSectionTitle: 'Configured File-Watch Rules',
    emptyRulesTitle: 'No file-watch triggers configured',
    emptyRulesHint:
      'Create a rule or apply a starter preset above to trigger governed automation when workspace files arrive or change.',
    watchingBadge: 'Watching',
    pausedBadge: 'Paused',
    errorBadge: 'Error',
    toggleRuleAria: (name) => `Toggle file-watch trigger "${name}"`,
    editRuleAria: 'Edit trigger rule',
    deleteRuleAria: 'Delete trigger rule',
    confirmDeleteBtn: 'Confirm Delete',
    cancelBtn: 'Cancel',
    formCreateTitle: 'Create File-Watch Trigger Rule',
    formEditTitle: 'Edit File-Watch Trigger Rule',
    fieldName: 'Rule Name',
    fieldNamePlaceholder: 'e.g. Service Error Log Triage',
    fieldWatchDir: 'Watch Directory (Absolute Path)',
    fieldWatchDirPlaceholder: 'e.g. /Users/work/project/logs',
    pickDirBtn: 'Browse',
    dirGuardSafe: 'Directory guard passed (root, traversal, ~/.ssh, ~/.aws blocked)',
    fieldGlobs: 'Glob Patterns (comma or newline separated)',
    fieldGlobsPlaceholder: '**/*.log, *.csv',
    fieldGlobsHint: 'Supports *, **, ?, [a-z], {a,b} with guaranteed ReDoS-safe matching',
    fieldIgnores: 'Ignore Patterns',
    fieldIgnoresPlaceholder: '.git/**, node_modules/**, .env*',
    fieldEvents: 'File Events',
    fieldDebounce: `Debounce (${MIN_DEBOUNCE_MS}-${MAX_DEBOUNCE_MS} ms)`,
    fieldCooldown: `Cooldown (${MIN_COOLDOWN_MS}-${MAX_COOLDOWN_MS} ms)`,
    fieldRateCap: `Max / Hour (${MIN_TRIGGERS_PER_HOUR}-${MAX_TRIGGERS_PER_HOUR})`,
    fieldTargetKind: 'Target Kind',
    fieldTargetId: 'Target ID',
    fieldTargetIdPlaceholder: 'e.g. sop-log-triage / emp-ops-01',
    fieldPayloadTemplate: 'Payload Template (optional; blank emits structured JSON)',
    fieldPayloadTemplatePlaceholder:
      '{"file": "{{relativePath}}", "event": "{{event}}", "rule": "{{ruleName}}"}',
    fieldPayloadTemplateHint:
      'Variables: {{ruleId}} {{ruleName}} {{event}} {{relativePath}} {{absolutePath}} {{watchDir}} {{fileName}} {{matchedPattern}} {{timestamp}}',
    saveRuleBtn: 'Save Rule',
    savedNotice: (name) => `Saved trigger rule "${name}"`,
    deletedNotice: (name) => `Deleted trigger rule "${name}"`,
    toggledNotice: (name, enabled) =>
      enabled ? `Enabled trigger "${name}"` : `Paused trigger "${name}"`,
    testSectionTitle: 'Test Pattern (Dry-Run)',
    testSectionHint:
      'Simulate a relative path and file event without firing targets or consuming hourly rate-limit tokens',
    testRuleLabel: 'Rule to Test',
    testDraftOption: 'Current editor draft',
    testPathLabel: 'Sample Relative Path',
    testPathPlaceholder: 'e.g. logs/2026/error.log or .env.local',
    testEventLabel: 'Event Type',
    testRunBtn: 'Run Dry-Run',
    testNoRuleHint: 'Create a rule or open the rule editor to run pattern tests.',
    testMatchedLabel: (pattern) => `Matched (pattern: ${pattern})`,
    testIgnoredLabel: (pattern) => `Ignored (ignore pattern: ${pattern})`,
    testBlockedLabel: (reason) => `Will not trigger (${reason})`,
    testPayloadPreviewLabel: 'Rendered Payload Preview',
    historySectionTitle: 'Recent Trigger History',
    historySectionHint: `Bounded ring buffer keeps up to ${MAX_TRIGGER_HISTORY_ENTRIES} recent live and dry-run events`,
    historyClearBtn: 'Clear History',
    historyEmpty:
      'No trigger events recorded yet. Enable a rule or run a pattern dry-run above to see entries here.',
    coalescedLabel: (count) => `${count} events coalesced`,
    dryRunTag: 'Dry-Run',
    timingSummary: (debounceMs, cooldownMs, maxPerHour) =>
      `Debounce ${debounceMs}ms · Cooldown ${Math.round(cooldownMs / 1000)}s · Cap ${maxPerHour}/h`,
    quotaRemaining: (remaining, total) => `${remaining}/${total} left`,
    events: {
      create: 'Create',
      change: 'Change',
      delete: 'Delete',
    },
    targetKinds: {
      sop: 'SOP',
      employee: 'Employee',
      local_playbook: 'Local Playbook',
    },
    outcomes: {
      dispatched: 'Dispatched',
      dry_run: 'Dry-Run Match',
      suppressed_cooldown: 'Cooldown',
      suppressed_rate_limit: 'Rate Cap',
      ignored: 'No Match',
      error: 'Error',
    },
    filters: {
      all: 'All',
      dispatched: 'Dispatched',
      dry_run: 'Dry-Run',
      suppressed: 'Suppressed',
      error: 'Errors',
    },
    reasons: {
      matched: 'Matched rule and ready to dispatch target',
      rule_disabled: 'Rule is currently paused',
      invalid_path: 'Invalid relative path (absolute or ".." traversal blocked)',
      event_not_subscribed: 'Event type is not enabled on this rule',
      ignored_pattern: 'Path matched an ignore pattern and was safely skipped',
      no_glob_match: 'Path did not match any configured glob pattern',
      suppressed_cooldown: 'Rule is inside its cooldown window',
      suppressed_rate_limit: 'Hourly token-bucket rate limit reached',
      rule_not_found: 'Selected rule was not found',
    },
  },
};

function outcomeTone(outcome: FileWatchTriggerOutcome): StatusTone {
  switch (outcome) {
    case 'dispatched':
      return 'success';
    case 'dry_run':
      return 'info';
    case 'suppressed_cooldown':
    case 'suppressed_rate_limit':
      return 'warning';
    case 'error':
      return 'danger';
    default:
      return 'neutral';
  }
}

function targetKindTone(kind: FileWatchTargetKind): StatusTone {
  switch (kind) {
    case 'sop':
      return 'info';
    case 'employee':
      return 'success';
    default:
      return 'warning';
  }
}

function formatHistoryTime(tsMs: number): string {
  try {
    const d = new Date(tsMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  } catch {
    return '--:--:--';
  }
}

function createEmptyDraft(defaultWatchDir: string): RuleDraftForm {
  return {
    id: null,
    name: '',
    enabled: true,
    watchDir: defaultWatchDir,
    globText: '**/*.log',
    ignoreText: formatPatternInput(DEFAULT_IGNORE_PATTERNS),
    events: ['create', 'change'],
    debounceMs: String(DEFAULT_DEBOUNCE_MS),
    cooldownMs: String(DEFAULT_COOLDOWN_MS),
    maxTriggersPerHour: String(DEFAULT_MAX_TRIGGERS_PER_HOUR),
    targetKind: 'sop',
    targetId: '',
    payloadTemplate: '',
  };
}

function ruleToDraft(rule: FileWatchTriggerRule): RuleDraftForm {
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    watchDir: rule.watchDir,
    globText: formatPatternInput(rule.globPatterns),
    ignoreText: formatPatternInput(rule.ignorePatterns),
    events: [...rule.events],
    debounceMs: String(rule.debounceMs),
    cooldownMs: String(rule.cooldownMs),
    maxTriggersPerHour: String(rule.maxTriggersPerHour),
    targetKind: rule.targetKind,
    targetId: rule.targetId,
    payloadTemplate: rule.payloadTemplate,
  };
}

function draftToRule(draft: RuleDraftForm): FileWatchTriggerRule {
  const nowIso = new Date().toISOString();
  const id =
    draft.id ??
    `fwt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return normalizeTriggerRule({
    id,
    name: draft.name.trim(),
    enabled: draft.enabled,
    watchDir: draft.watchDir.trim(),
    globPatterns: parsePatternInput(draft.globText),
    ignorePatterns: parsePatternInput(draft.ignoreText),
    events: draft.events,
    debounceMs: clampDebounceMs(Number(draft.debounceMs)),
    cooldownMs: clampCooldownMs(Number(draft.cooldownMs)),
    maxTriggersPerHour: clampMaxTriggersPerHour(Number(draft.maxTriggersPerHour)),
    targetKind: draft.targetKind,
    targetId: draft.targetId.trim(),
    payloadTemplate: draft.payloadTemplate,
    updatedAt: nowIso,
  });
}

/* ============================================================================
 * 4. Drawer Component
 * ========================================================================== */

export function FileWatchTriggersDrawer({
  open,
  onOpenChange,
  workspacePath,
  rules: controlledRules,
  statuses,
  history: controlledHistory,
  targetOptions,
  storage,
  locale,
  onRulesChange,
  onSimulateEvent,
  onClearHistory,
  onPickDirectory,
  className,
}: FileWatchTriggersDrawerProps): React.JSX.Element {
  const effectiveLocale: 'zh' | 'en' = locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = FILE_WATCH_TRIGGERS_COPY[effectiveLocale];
  const normalizedWorkspace = useMemo(
    () => normalizeWorkspaceKey(workspacePath),
    [workspacePath],
  );

  const [uncontrolledRules, setUncontrolledRules] = useState<FileWatchTriggerRule[]>(() =>
    controlledRules ? [] : loadStoredFileWatchTriggers(normalizedWorkspace, storage),
  );
  const [localHistory, setLocalHistory] = useState<FileWatchTriggerHistoryEntry[]>([]);

  const rules: readonly FileWatchTriggerRule[] = controlledRules ?? uncontrolledRules;
  const historyEntries: readonly FileWatchTriggerHistoryEntry[] =
    controlledHistory ?? localHistory;

  const statusMap = useMemo(() => {
    const map = new Map<string, FileWatchRuleRuntimeStatusSummary>();
    if (statuses) {
      for (const s of statuses) map.set(s.ruleId, s);
    }
    return map;
  }, [statuses]);

  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<RuleDraftForm>(() => createEmptyDraft(normalizedWorkspace));
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null,
  );

  // Dry-run state
  const [testRuleId, setTestRuleId] = useState<string>('');
  const [testRelativePath, setTestRelativePath] = useState<string>('logs/app.log');
  const [testEventType, setTestEventType] = useState<FileWatchEventType>('change');
  const [testResult, setTestResult] = useState<FileWatchDryRunPreview | null>(null);
  const [testRunning, setTestRunning] = useState(false);

  // History filter
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');

  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmDeleteId(null);
      return;
    }
    if (controlledRules === undefined) {
      setUncontrolledRules(loadStoredFileWatchTriggers(normalizedWorkspace, storage));
    }
  }, [open, controlledRules, normalizedWorkspace, storage]);

  useEffect(() => {
    if (!testRuleId && rules.length > 0) {
      setTestRuleId(rules[0].id);
    } else if (
      testRuleId &&
      testRuleId !== '__draft__' &&
      !rules.some((r) => r.id === testRuleId)
    ) {
      setTestRuleId(rules[0]?.id ?? '');
    }
  }, [rules, testRuleId]);

  useEffect(
    () => () => {
      if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    },
    [],
  );

  const showFeedback = useCallback((tone: 'success' | 'danger', text: string): void => {
    setFeedback({ tone, text });
    if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 4000);
  }, []);

  const commitRules = useCallback(
    (updater: (prev: readonly FileWatchTriggerRule[]) => FileWatchTriggerRule[]): void => {
      const next = updater(rules).slice(0, MAX_TRIGGER_RULES);
      if (controlledRules === undefined) {
        const saved = saveStoredFileWatchTriggers(next, normalizedWorkspace, storage);
        setUncontrolledRules(saved);
        void onRulesChange?.(saved);
      } else {
        void onRulesChange?.(next);
      }
    },
    [controlledRules, normalizedWorkspace, onRulesChange, rules, storage],
  );

  const draftWatchDirValidation = useMemo(
    () => validateWatchDir(draft.watchDir),
    [draft.watchDir],
  );

  const draftCandidateRule = useMemo(() => draftToRule(draft), [draft]);
  const draftValidation = useMemo(
    () => validateTriggerRule(draftCandidateRule),
    [draftCandidateRule],
  );

  const handleOpenCreate = useCallback((): void => {
    setDraft(createEmptyDraft(normalizedWorkspace));
    setEditorOpen(true);
    setConfirmDeleteId(null);
  }, [normalizedWorkspace]);

  const handleApplyPreset = useCallback(
    (preset: 'log' | 'csv'): void => {
      const base = createEmptyDraft(normalizedWorkspace);
      if (preset === 'log') {
        setDraft({
          ...base,
          name: effectiveLocale === 'zh' ? '错误日志自动巡检' : 'Error Log Triage',
          globText: '**/*.log',
          events: ['create', 'change'],
          debounceMs: '1500',
          cooldownMs: '15000',
          maxTriggersPerHour: '20',
          targetKind: 'sop',
          targetId: 'sop-log-triage',
        });
      } else {
        setDraft({
          ...base,
          name: effectiveLocale === 'zh' ? 'CSV 数据文件自动入库' : 'CSV Drop Auto-Ingest',
          globText: '*.csv, incoming/**/*.csv',
          events: ['create'],
          debounceMs: '1000',
          cooldownMs: '10000',
          maxTriggersPerHour: '60',
          targetKind: 'employee',
          targetId: 'emp-data-analyst',
        });
      }
      setEditorOpen(true);
    },
    [effectiveLocale, normalizedWorkspace],
  );

  const handleOpenEdit = useCallback((rule: FileWatchTriggerRule): void => {
    setDraft(ruleToDraft(rule));
    setEditorOpen(true);
    setConfirmDeleteId(null);
  }, []);

  const handlePickDirectory = useCallback(async (): Promise<void> => {
    if (!onPickDirectory) return;
    try {
      const picked = await onPickDirectory();
      if (picked && picked.trim()) {
        setDraft((prev) => ({ ...prev, watchDir: picked.trim() }));
      }
    } catch {
      /* user canceled or picker unavailable */
    }
  }, [onPickDirectory]);

  const handleToggleDraftEvent = useCallback((ev: FileWatchEventType): void => {
    setDraft((prev) => {
      const exists = prev.events.includes(ev);
      if (exists && prev.events.length === 1) return prev;
      return {
        ...prev,
        events: exists ? prev.events.filter((item) => item !== ev) : [...prev.events, ev],
      };
    });
  }, []);

  const handleSaveDraft = useCallback((): void => {
    if (!draftValidation.ok || !draftValidation.watchDirResult.ok) {
      showFeedback('danger', draftValidation.errors[0] ?? 'Invalid trigger rule');
      return;
    }
    const finalRule: FileWatchTriggerRule = {
      ...draftCandidateRule,
      watchDir: draftValidation.watchDirResult.normalizedDir,
    };

    commitRules((prev) => {
      const idx = prev.findIndex((item) => item.id === finalRule.id);
      if (idx >= 0) {
        return prev.map((item) =>
          item.id === finalRule.id
            ? { ...finalRule, createdAt: item.createdAt ?? finalRule.createdAt }
            : item,
        );
      }
      return [...prev, { ...finalRule, createdAt: finalRule.updatedAt }];
    });

    setEditorOpen(false);
    setTestRuleId(finalRule.id);
    showFeedback('success', copy.savedNotice(finalRule.name));
  }, [commitRules, copy, draftCandidateRule, draftValidation, showFeedback]);

  const handleToggleRule = useCallback(
    (rule: FileWatchTriggerRule, enabled: boolean): void => {
      commitRules((prev) =>
        prev.map((item) =>
          item.id === rule.id
            ? { ...item, enabled, updatedAt: new Date().toISOString() }
            : item,
        ),
      );
      showFeedback('success', copy.toggledNotice(rule.name, enabled));
    },
    [commitRules, copy, showFeedback],
  );

  const handleDeleteRule = useCallback(
    (rule: FileWatchTriggerRule): void => {
      commitRules((prev) => prev.filter((item) => item.id !== rule.id));
      setConfirmDeleteId(null);
      if (editorOpen && draft.id === rule.id) {
        setEditorOpen(false);
      }
      showFeedback('success', copy.deletedNotice(rule.name));
    },
    [commitRules, copy, draft.id, editorOpen, showFeedback],
  );

  const handleRunDryRun = useCallback(async (): Promise<void> => {
    const useDraft = editorOpen && testRuleId === '__draft__';
    const selectedRule = useDraft
      ? draftCandidateRule
      : rules.find((item) => item.id === testRuleId) ?? rules[0] ?? null;

    if (!selectedRule) {
      setTestResult(null);
      return;
    }

    setTestRunning(true);
    try {
      let preview: FileWatchDryRunPreview;
      if (!useDraft && onSimulateEvent) {
        preview = await onSimulateEvent({
          ruleId: selectedRule.id,
          relativePath: testRelativePath,
          eventType: testEventType,
        });
      } else {
        preview = runLocalDryRunPreview(selectedRule, testRelativePath, testEventType);
        if (controlledHistory === undefined) {
          const nowMs = Date.now();
          const entry: FileWatchTriggerHistoryEntry = {
            id: `dry-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            ruleId: selectedRule.id,
            ruleName: selectedRule.name || selectedRule.id,
            eventType: testEventType,
            relativePath: preview.normalizedPath || testRelativePath,
            matchedPattern: preview.matchedPattern,
            targetKind: selectedRule.targetKind,
            targetId: selectedRule.targetId,
            outcome: preview.wouldTrigger ? 'dry_run' : 'ignored',
            reason: preview.reason,
            renderedPayload: preview.renderedPayload ?? undefined,
            coalescedCount: 1,
            timestampMs: nowMs,
            timestampIso: new Date(nowMs).toISOString(),
            dryRun: true,
          };
          setLocalHistory((prev) => [entry, ...prev].slice(0, MAX_TRIGGER_HISTORY_ENTRIES));
        }
      }
      setTestResult(preview);
    } finally {
      setTestRunning(false);
    }
  }, [
    controlledHistory,
    draftCandidateRule,
    editorOpen,
    onSimulateEvent,
    rules,
    testEventType,
    testRelativePath,
    testRuleId,
  ]);

  const handleClearHistory = useCallback((): void => {
    if (controlledHistory === undefined) {
      setLocalHistory([]);
    }
    void onClearHistory?.();
  }, [controlledHistory, onClearHistory]);

  const activeCount = useMemo(
    () =>
      rules.filter((rule) => {
        const runtime = statusMap.get(rule.id);
        return runtime ? runtime.watching : rule.enabled;
      }).length,
    [rules, statusMap],
  );

  const filteredHistory = useMemo(() => {
    if (historyFilter === 'all') return historyEntries;
    if (historyFilter === 'suppressed') {
      return historyEntries.filter(
        (e) => e.outcome === 'suppressed_cooldown' || e.outcome === 'suppressed_rate_limit',
      );
    }
    return historyEntries.filter((e) => e.outcome === historyFilter);
  }, [historyEntries, historyFilter]);

  const matchingTargetOptions = useMemo(
    () => (targetOptions ?? []).filter((opt) => opt.kind === draft.targetKind),
    [draft.targetKind, targetOptions],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="file-watch-triggers-drawer"
        className={cn(
          'max-w-2xl border-l border-border-default bg-elevated p-0 text-fg-primary shadow-lg',
          className,
        )}
      >
        {/* ── Header ── */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle bg-header px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Radio className="size-4 shrink-0 text-accent" aria-hidden="true" />
              <DialogTitle className="text-ui-lg font-semibold text-fg-primary">
                {copy.title}
              </DialogTitle>
              <Badge
                tone={activeCount > 0 ? 'success' : 'neutral'}
                size="sm"
                data-testid="fwt-active-count-badge"
                className="tabular-nums"
              >
                {copy.activeSummary(activeCount, rules.length)}
              </Badge>
              <Badge
                tone="info"
                size="sm"
                data-testid="fwt-history-count-badge"
                className="tabular-nums"
              >
                {copy.historyCountBadge(historyEntries.length)}
              </Badge>
            </div>
            <DialogDescription className="text-ui-xs text-fg-muted">
              {copy.subtitle}
            </DialogDescription>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={copy.closeAria}
            data-testid="fwt-close-btn"
            onClick={() => onOpenChange(false)}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* ── Toolbar ── */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="primary"
              size="xs"
              disabled={rules.length >= MAX_TRIGGER_RULES}
              data-testid="fwt-new-rule-btn"
              onClick={handleOpenCreate}
            >
              <Plus className="size-3" aria-hidden="true" />
              <span>{copy.newRuleBtn}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={rules.length >= MAX_TRIGGER_RULES}
              data-testid="fwt-preset-log-btn"
              onClick={() => handleApplyPreset('log')}
            >
              <Sparkles className="size-3" aria-hidden="true" />
              <span>{copy.presetLogBtn}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={rules.length >= MAX_TRIGGER_RULES}
              data-testid="fwt-preset-csv-btn"
              onClick={() => handleApplyPreset('csv')}
            >
              <Zap className="size-3" aria-hidden="true" />
              <span>{copy.presetCsvBtn}</span>
            </Button>
          </div>
        </div>

        {/* Feedback Banner */}
        {feedback ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="fwt-feedback-banner"
            className={cn(
              'shrink-0 border-b border-border-subtle px-5 py-2 text-ui-xs font-medium',
              feedback.tone === 'danger'
                ? 'bg-danger-soft text-danger'
                : 'bg-success-soft text-success',
            )}
          >
            {feedback.text}
          </div>
        ) : null}

        {/* ── Scrollable Body ── */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* 1. Create / Edit Rule Form */}
          {editorOpen ? (
            <section
              aria-labelledby="fwt-editor-heading"
              data-testid="fwt-rule-editor"
              className="space-y-3 rounded-card border border-border-default bg-surface p-4 shadow-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <h3
                  id="fwt-editor-heading"
                  className="flex items-center gap-1.5 text-ui-sm font-semibold text-fg-primary"
                >
                  <Zap className="size-3.5 text-accent" aria-hidden="true" />
                  <span>{draft.id ? copy.formEditTitle : copy.formCreateTitle}</span>
                </h3>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={copy.cancelBtn}
                  onClick={() => setEditorOpen(false)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={copy.fieldName} htmlFor="fwt-draft-name" required>
                  <Input
                    id="fwt-draft-name"
                    value={draft.name}
                    onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder={copy.fieldNamePlaceholder}
                    data-testid="fwt-draft-name"
                  />
                </Field>

                <Field label={copy.fieldEvents}>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {VALID_FILE_WATCH_EVENTS.map((ev) => {
                      const active = draft.events.includes(ev);
                      return (
                        <Button
                          key={ev}
                          type="button"
                          size="xs"
                          variant={active ? 'primary' : 'subtle'}
                          aria-pressed={active}
                          data-testid={`fwt-event-toggle-${ev}`}
                          onClick={() => handleToggleDraftEvent(ev)}
                        >
                          {copy.events[ev]}
                        </Button>
                      );
                    })}
                  </div>
                </Field>
              </div>

              <Field label={copy.fieldWatchDir} htmlFor="fwt-draft-dir" required>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="fwt-draft-dir"
                    value={draft.watchDir}
                    invalid={draft.watchDir.trim().length > 0 && !draftWatchDirValidation.ok}
                    onChange={(e) => setDraft((prev) => ({ ...prev, watchDir: e.target.value }))}
                    placeholder={copy.fieldWatchDirPlaceholder}
                    className="font-mono text-xs"
                    data-testid="fwt-draft-dir"
                  />
                  {onPickDirectory ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handlePickDirectory()}
                    >
                      <FolderOpen className="size-3.5" aria-hidden="true" />
                      <span>{copy.pickDirBtn}</span>
                    </Button>
                  ) : null}
                </div>
                {draft.watchDir.trim().length > 0 ? (
                  <div
                    data-testid="fwt-dir-guard-status"
                    className={cn(
                      'mt-1.5 flex items-center gap-1.5 rounded-sm px-2 py-1 text-ui-xs',
                      draftWatchDirValidation.ok
                        ? 'bg-success-soft text-success'
                        : 'bg-danger-soft text-danger',
                    )}
                  >
                    {draftWatchDirValidation.ok ? (
                      <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>
                      {draftWatchDirValidation.ok
                        ? copy.dirGuardSafe
                        : draftWatchDirValidation.message}
                    </span>
                  </div>
                ) : null}
              </Field>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  label={copy.fieldGlobs}
                  htmlFor="fwt-draft-globs"
                  hint={copy.fieldGlobsHint}
                  required
                >
                  <Input
                    id="fwt-draft-globs"
                    value={draft.globText}
                    onChange={(e) => setDraft((prev) => ({ ...prev, globText: e.target.value }))}
                    placeholder={copy.fieldGlobsPlaceholder}
                    className="font-mono text-xs"
                    data-testid="fwt-draft-globs"
                  />
                </Field>

                <Field label={copy.fieldIgnores} htmlFor="fwt-draft-ignores">
                  <Input
                    id="fwt-draft-ignores"
                    value={draft.ignoreText}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, ignoreText: e.target.value }))
                    }
                    placeholder={copy.fieldIgnoresPlaceholder}
                    className="font-mono text-xs"
                    data-testid="fwt-draft-ignores"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={copy.fieldDebounce} htmlFor="fwt-draft-debounce">
                  <Input
                    id="fwt-draft-debounce"
                    type="number"
                    min={MIN_DEBOUNCE_MS}
                    max={MAX_DEBOUNCE_MS}
                    step={100}
                    value={draft.debounceMs}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, debounceMs: e.target.value }))
                    }
                    className="tabular-nums"
                    data-testid="fwt-draft-debounce"
                  />
                </Field>
                <Field label={copy.fieldCooldown} htmlFor="fwt-draft-cooldown">
                  <Input
                    id="fwt-draft-cooldown"
                    type="number"
                    min={MIN_COOLDOWN_MS}
                    max={MAX_COOLDOWN_MS}
                    step={1000}
                    value={draft.cooldownMs}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, cooldownMs: e.target.value }))
                    }
                    className="tabular-nums"
                    data-testid="fwt-draft-cooldown"
                  />
                </Field>
                <Field label={copy.fieldRateCap} htmlFor="fwt-draft-rate">
                  <Input
                    id="fwt-draft-rate"
                    type="number"
                    min={MIN_TRIGGERS_PER_HOUR}
                    max={MAX_TRIGGERS_PER_HOUR}
                    step={1}
                    value={draft.maxTriggersPerHour}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, maxTriggersPerHour: e.target.value }))
                    }
                    className="tabular-nums"
                    data-testid="fwt-draft-rate"
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={copy.fieldTargetKind} htmlFor="fwt-draft-target-kind">
                  <NativeSelect
                    id="fwt-draft-target-kind"
                    value={draft.targetKind}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        targetKind: e.target.value as FileWatchTargetKind,
                      }))
                    }
                    data-testid="fwt-draft-target-kind"
                  >
                    <option value="sop">{copy.targetKinds.sop}</option>
                    <option value="employee">{copy.targetKinds.employee}</option>
                    <option value="local_playbook">{copy.targetKinds.local_playbook}</option>
                  </NativeSelect>
                </Field>

                <Field label={copy.fieldTargetId} htmlFor="fwt-draft-target-id" required>
                  <Input
                    id="fwt-draft-target-id"
                    value={draft.targetId}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, targetId: e.target.value }))
                    }
                    placeholder={copy.fieldTargetIdPlaceholder}
                    className="font-mono text-xs"
                    data-testid="fwt-draft-target-id"
                  />
                </Field>
              </div>

              {matchingTargetOptions.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {matchingTargetOptions.map((opt) => (
                    <Button
                      key={opt.id}
                      type="button"
                      size="xs"
                      variant={draft.targetId === opt.id ? 'primary' : 'subtle'}
                      onClick={() => setDraft((prev) => ({ ...prev, targetId: opt.id }))}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>
              ) : null}

              <Field
                label={copy.fieldPayloadTemplate}
                htmlFor="fwt-draft-template"
                hint={copy.fieldPayloadTemplateHint}
              >
                <Textarea
                  id="fwt-draft-template"
                  rows={3}
                  value={draft.payloadTemplate}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, payloadTemplate: e.target.value }))
                  }
                  placeholder={copy.fieldPayloadTemplatePlaceholder}
                  className="font-mono text-xs"
                  data-testid="fwt-draft-template"
                />
              </Field>

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setEditorOpen(false)}
                >
                  {copy.cancelBtn}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={!draftValidation.ok}
                  data-testid="fwt-save-rule-btn"
                  onClick={handleSaveDraft}
                >
                  {copy.saveRuleBtn}
                </Button>
              </div>
            </section>
          ) : null}

          {/* 2. Configured Trigger Rule Cards */}
          <section aria-labelledby="fwt-rules-heading" className="space-y-3">
            <h3
              id="fwt-rules-heading"
              className="flex items-center gap-1.5 text-ui-sm font-semibold text-fg-primary"
            >
              <Activity className="size-3.5 text-accent" aria-hidden="true" />
              <span>{copy.rulesSectionTitle}</span>
            </h3>

            {rules.length === 0 ? (
              <div
                data-testid="fwt-empty-rules"
                className="rounded-card border border-border-subtle bg-card px-4 py-6 text-center"
              >
                <p className="text-ui-sm font-medium text-fg-primary">{copy.emptyRulesTitle}</p>
                <p className="mt-1 text-ui-xs text-fg-muted">{copy.emptyRulesHint}</p>
              </div>
            ) : (
              <div className="space-y-2.5" data-testid="fwt-rules-list">
                {rules.map((rule) => {
                  const runtime = statusMap.get(rule.id);
                  const isWatching = runtime ? runtime.watching : rule.enabled;
                  const hasError = Boolean(runtime?.lastError);
                  const tone: StatusTone = hasError
                    ? 'danger'
                    : isWatching
                      ? 'success'
                      : 'neutral';
                  return (
                    <div
                      key={rule.id}
                      data-testid={`fwt-rule-card-${rule.id}`}
                      data-enabled={rule.enabled ? 'true' : 'false'}
                      className={cn(
                        'rounded-card border p-3.5 transition-colors duration-fast motion-reduce:transition-none',
                        rule.enabled
                          ? 'border-border-default bg-surface'
                          : 'border-border-subtle bg-card opacity-80',
                      )}
                    >
                      <div className="flex items-start gap-3">
                        <div className="pt-0.5">
                          <Switch
                            checked={rule.enabled}
                            aria-label={copy.toggleRuleAria(rule.name)}
                            data-testid={`fwt-toggle-${rule.id}`}
                            onCheckedChange={(checked) => handleToggleRule(rule, checked)}
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusDot tone={tone} pulse={isWatching && !hasError} />
                            <span className="text-ui-sm font-semibold text-fg-primary">
                              {rule.name}
                            </span>
                            <Badge tone={tone} size="sm">
                              {hasError
                                ? copy.errorBadge
                                : isWatching
                                  ? copy.watchingBadge
                                  : copy.pausedBadge}
                            </Badge>
                            <Badge tone={targetKindTone(rule.targetKind)} size="sm">
                              {rule.targetKind === 'employee' ? (
                                <Bot className="size-3" aria-hidden="true" />
                              ) : (
                                <Workflow className="size-3" aria-hidden="true" />
                              )}
                              <span>
                                {copy.targetKinds[rule.targetKind]}: {rule.targetId}
                              </span>
                            </Badge>
                          </div>

                          <div
                            className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border-subtle bg-subtle px-2 py-0.5 font-mono text-ui-xs text-fg-secondary"
                            title={rule.watchDir}
                          >
                            <FolderOpen className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
                            <span className="truncate">{rule.watchDir}</span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {rule.globPatterns.map((glob) => (
                              <span
                                key={glob}
                                className="inline-flex items-center rounded-sm border border-border-subtle bg-info-soft px-1.5 py-0.5 font-mono text-ui-xs text-info"
                              >
                                {glob}
                              </span>
                            ))}
                            {rule.events.map((ev) => (
                              <Badge key={ev} tone="neutral" size="sm">
                                {copy.events[ev]}
                              </Badge>
                            ))}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-ui-xs tabular-nums text-fg-muted">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="size-3" aria-hidden="true" />
                              <span>
                                {copy.timingSummary(
                                  rule.debounceMs,
                                  rule.cooldownMs,
                                  rule.maxTriggersPerHour,
                                )}
                              </span>
                            </span>
                            {runtime ? (
                              <Badge tone="neutral" size="sm" className="tabular-nums">
                                {copy.quotaRemaining(
                                  runtime.remainingHourlyQuota,
                                  rule.maxTriggersPerHour,
                                )}
                              </Badge>
                            ) : null}
                          </div>

                          {runtime?.lastError ? (
                            <div className="flex items-center gap-1.5 rounded-sm bg-danger-soft px-2 py-1 text-ui-xs text-danger">
                              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                              <span>{runtime.lastError}</span>
                            </div>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {confirmDeleteId === rule.id ? (
                            <>
                              <Button
                                type="button"
                                variant="danger"
                                size="xs"
                                data-testid={`fwt-confirm-delete-${rule.id}`}
                                onClick={() => handleDeleteRule(rule)}
                              >
                                {copy.confirmDeleteBtn}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                {copy.cancelBtn}
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={copy.editRuleAria}
                                data-testid={`fwt-edit-${rule.id}`}
                                onClick={() => handleOpenEdit(rule)}
                              >
                                <Pencil className="size-3.5" aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={copy.deleteRuleAria}
                                data-testid={`fwt-delete-${rule.id}`}
                                onClick={() => setConfirmDeleteId(rule.id)}
                              >
                                <Trash2 className="size-3.5 text-danger" aria-hidden="true" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <Separator />

          {/* 3. Test Pattern Dry-Run Simulator */}
          <section
            aria-labelledby="fwt-test-heading"
            data-testid="fwt-test-pattern-section"
            className="space-y-3"
          >
            <div>
              <h3
                id="fwt-test-heading"
                className="flex items-center gap-1.5 text-ui-sm font-semibold text-fg-primary"
              >
                <FolderSearch className="size-3.5 text-accent" aria-hidden="true" />
                <span>{copy.testSectionTitle}</span>
              </h3>
              <p className="mt-0.5 text-ui-xs text-fg-muted">{copy.testSectionHint}</p>
            </div>

            {rules.length === 0 && !editorOpen ? (
              <div className="rounded-card border border-border-subtle bg-card px-4 py-4 text-ui-xs text-fg-muted">
                {copy.testNoRuleHint}
              </div>
            ) : (
              <div className="space-y-3 rounded-card border border-border-subtle bg-card p-3.5">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <Field label={copy.testRuleLabel} htmlFor="fwt-test-rule-select">
                    <NativeSelect
                      id="fwt-test-rule-select"
                      selectSize="sm"
                      value={testRuleId}
                      onChange={(e) => setTestRuleId(e.target.value)}
                      data-testid="fwt-test-rule-select"
                    >
                      {editorOpen ? (
                        <option value="__draft__">{copy.testDraftOption}</option>
                      ) : null}
                      {rules.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>

                  <Field label={copy.testPathLabel} htmlFor="fwt-test-path-input">
                    <Input
                      id="fwt-test-path-input"
                      inputSize="sm"
                      value={testRelativePath}
                      onChange={(e) => setTestRelativePath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleRunDryRun();
                        }
                      }}
                      placeholder={copy.testPathPlaceholder}
                      className="font-mono text-xs"
                      data-testid="fwt-test-path-input"
                    />
                  </Field>

                  <Field label={copy.testEventLabel} htmlFor="fwt-test-event-select">
                    <div className="flex items-center gap-1.5">
                      <NativeSelect
                        id="fwt-test-event-select"
                        selectSize="sm"
                        value={testEventType}
                        onChange={(e) =>
                          setTestEventType(e.target.value as FileWatchEventType)
                        }
                        data-testid="fwt-test-event-select"
                      >
                        {VALID_FILE_WATCH_EVENTS.map((ev) => (
                          <option key={ev} value={ev}>
                            {copy.events[ev]}
                          </option>
                        ))}
                      </NativeSelect>
                      <Button
                        type="button"
                        variant="primary"
                        size="xs"
                        loading={testRunning}
                        disabled={!testRelativePath.trim()}
                        data-testid="fwt-test-run-btn"
                        onClick={() => void handleRunDryRun()}
                      >
                        <Play className="size-3" aria-hidden="true" />
                        <span>{copy.testRunBtn}</span>
                      </Button>
                    </div>
                  </Field>
                </div>

                {testResult ? (
                  <div
                    data-testid="fwt-test-result"
                    className="space-y-2 rounded-control border border-border-subtle bg-surface p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {testResult.wouldTrigger ? (
                        <CheckCircle2
                          className="size-4 shrink-0 text-success"
                          aria-hidden="true"
                        />
                      ) : testResult.ignoredByPattern ? (
                        <ShieldAlert
                          className="size-4 shrink-0 text-warning"
                          aria-hidden="true"
                        />
                      ) : (
                        <AlertTriangle
                          className="size-4 shrink-0 text-fg-muted"
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className={cn(
                          'text-ui-xs font-semibold',
                          testResult.wouldTrigger
                            ? 'text-success'
                            : testResult.ignoredByPattern
                              ? 'text-warning'
                              : 'text-fg-secondary',
                        )}
                      >
                        {testResult.wouldTrigger && testResult.matchedPattern
                          ? copy.testMatchedLabel(testResult.matchedPattern)
                          : testResult.ignoredByPattern
                            ? copy.testIgnoredLabel(testResult.ignoredByPattern)
                            : copy.testBlockedLabel(
                                copy.reasons[testResult.reason] ?? testResult.reason,
                              )}
                      </span>
                    </div>

                    {testResult.renderedPayload ? (
                      <div className="space-y-1">
                        <div className="text-ui-xs font-medium text-fg-muted">
                          {copy.testPayloadPreviewLabel}
                        </div>
                        <pre
                          data-testid="fwt-test-payload-preview"
                          className="m-0 max-h-40 overflow-auto rounded-code border border-border-subtle bg-[var(--log-bg)] px-3 py-2 font-mono text-ui-xs text-[var(--log-fg)]"
                        >
                          {testResult.renderedPayload}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </section>

          <Separator />

          {/* 4. Recent Trigger History Log */}
          <section
            aria-labelledby="fwt-history-heading"
            data-testid="fwt-history-section"
            className="space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3
                  id="fwt-history-heading"
                  className="flex items-center gap-1.5 text-ui-sm font-semibold text-fg-primary"
                >
                  <History className="size-3.5 text-accent" aria-hidden="true" />
                  <span>{copy.historySectionTitle}</span>
                </h3>
                <p className="mt-0.5 text-ui-xs text-fg-muted">{copy.historySectionHint}</p>
              </div>

              {historyEntries.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid="fwt-clear-history-btn"
                  onClick={handleClearHistory}
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                  <span>{copy.historyClearBtn}</span>
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'dispatched', 'dry_run', 'suppressed', 'error'] as const).map((f) => (
                <Button
                  key={f}
                  type="button"
                  size="xs"
                  variant={historyFilter === f ? 'primary' : 'subtle'}
                  data-testid={`fwt-history-filter-${f}`}
                  onClick={() => setHistoryFilter(f)}
                >
                  {copy.filters[f]}
                </Button>
              ))}
            </div>

            {filteredHistory.length === 0 ? (
              <div
                data-testid="fwt-history-empty"
                className="rounded-card border border-border-subtle bg-card px-4 py-5 text-center text-ui-xs text-fg-muted"
              >
                {copy.historyEmpty}
              </div>
            ) : (
              <div className="space-y-1.5" data-testid="fwt-history-list">
                {filteredHistory.map((entry) => (
                  <div
                    key={entry.id}
                    data-testid={`fwt-history-row-${entry.id}`}
                    className="rounded-control border border-border-subtle bg-card px-3 py-2 text-ui-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={outcomeTone(entry.outcome)} size="sm">
                          {copy.outcomes[entry.outcome]}
                        </Badge>
                        <Badge tone="neutral" size="sm">
                          {copy.events[entry.eventType]}
                        </Badge>
                        {entry.dryRun ? (
                          <Badge tone="info" size="sm">
                            {copy.dryRunTag}
                          </Badge>
                        ) : null}
                        <span className="font-semibold text-fg-primary">{entry.ruleName}</span>
                      </div>
                      <span className="font-mono text-ui-xs tabular-nums text-fg-muted">
                        {formatHistoryTime(entry.timestampMs)}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-ui-xs text-fg-secondary">
                      <span className="truncate">{entry.relativePath}</span>
                      {entry.matchedPattern ? (
                        <span className="rounded-sm bg-subtle px-1.5 py-0.5 text-fg-muted">
                          {entry.matchedPattern}
                        </span>
                      ) : null}
                      {entry.coalescedCount > 1 ? (
                        <span className="text-fg-muted">
                          {copy.coalescedLabel(entry.coalescedCount)}
                        </span>
                      ) : null}
                    </div>

                    {entry.reason ? (
                      <p className="mt-1 text-ui-xs text-fg-muted">
                        {copy.reasons[entry.reason] ?? entry.reason}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </SheetContent>
    </Dialog>
  );
}

export default FileWatchTriggersDrawer;
