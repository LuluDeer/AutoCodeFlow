// ALLOW: Wave 44–58 功能与测试集中本文件（LocalWorkspaceRulesDrawer@L924 函数体 838 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Local Workspace Rules Manager Drawer
 *
 * Per-workspace auto-attached agent rules persisted in localStorage keyed by normalized
 * workspace path, with lossless `.acf-rules.md` & JSON import/export, allowed/denied
 * write-boundary glob chips, and a live "Preview Attached Context" inspector with token estimate.
 *
 * Exports pure helper `buildWorkspaceRulesAddendum(workspacePath)` so WorkbenchConversation
 * can attach active workspace rules to local agent turns without coupling to drawer UI state.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Check,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  FolderLock,
  Pencil,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getRendererLocale } from '../i18n';
import {
  Badge,
  Button,
  Dialog,
  DialogDescription,
  DialogTitle,
  Input,
  Separator,
  SheetContent,
  Switch,
  Textarea,
  cn,
  type StatusTone,
} from '../ui';
import './local-workspace-tools.css';

/* ============================================================================
 * 1. Types & Constants
 * ========================================================================== */

export const WORKSPACE_RULES_STORAGE_PREFIX = 'acf:desktop:workspace-rules:v1:';
export const DEFAULT_WORKSPACE_KEY = '__default__';
export const MAX_RULES_PER_WORKSPACE = 40;
export const MAX_GLOBS_PER_BUCKET = 30;
export const TOKEN_SOFT_BUDGET = 800;

export type WorkspaceRuleCategory = 'safety' | 'quality' | 'style' | 'workflow' | 'custom';
export type WorkspaceRulePriority = 'required' | 'recommended';

export interface WorkspaceRuleItem {
  id: string;
  title: string;
  titleEn?: string;
  content: string;
  category: WorkspaceRuleCategory;
  priority: WorkspaceRulePriority;
  enabled: boolean;
  builtin?: boolean;
}

export interface WorkspaceRulesConfig {
  version: 1;
  workspacePath: string;
  updatedAt: string;
  rules: WorkspaceRuleItem[];
  allowedPaths: string[];
  deniedPaths: string[];
}

export interface WorkspaceRulesAddendumResult {
  ruleCount: number;
  addendum: string;
  estimatedTokens: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type WorkspaceRulesImportResult =
  | { ok: true; format: 'json' | 'markdown'; config: WorkspaceRulesConfig }
  | { ok: false; error: string };

export interface LocalWorkspaceRulesDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Current workspace absolute path; falls back to default desktop workspace slot if empty */
  workspacePath?: string | null;
  /** Optional injected storage for deterministic testing (defaults to window.localStorage) */
  storage?: StorageLike | null;
  /** Display locale override (defaults to getRendererLocale()) */
  locale?: 'zh' | 'en';
  /** Fired whenever rules or path globs change and persist */
  onConfigChange?: (
    config: WorkspaceRulesConfig,
    addendum: WorkspaceRulesAddendumResult,
  ) => void;
  className?: string;
}

const VALID_CATEGORIES = new Set<WorkspaceRuleCategory>([
  'safety',
  'quality',
  'style',
  'workflow',
  'custom',
]);

/* ============================================================================
 * 2. Pure Normalization, Defaults, Storage & Prompt Addendum Builders
 * ========================================================================== */

/**
 * Normalizes a local workspace path across POSIX and Windows separators so the
 * same folder consistently maps to one localStorage rule profile.
 */
export function normalizeWorkspacePath(workspacePath?: string | null): string {
  if (typeof workspacePath !== 'string') return '';
  let value = workspacePath.trim();
  if (!value) return '';
  value = value.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  // Preserve root '/' or Windows drive root 'C:/' while stripping trailing slash elsewhere.
  if (value.length > 1 && value.endsWith('/') && !/^[A-Za-z]:\/$/.test(value)) {
    value = value.slice(0, -1);
  }
  return value;
}

/** Deterministic localStorage key scoped to a normalized workspace path. */
export function workspaceRulesStorageKey(workspacePath?: string | null): string {
  const normalized = normalizeWorkspacePath(workspacePath);
  if (!normalized) return `${WORKSPACE_RULES_STORAGE_PREFIX}${DEFAULT_WORKSPACE_KEY}`;
  // Normalize Windows drive letter casing (C:/foo === c:/foo) without mutating POSIX paths.
  const canonical = /^[A-Z]:\//.test(normalized)
    ? `${normalized[0].toLowerCase()}${normalized.slice(1)}`
    : normalized;
  return `${WORKSPACE_RULES_STORAGE_PREFIX}${encodeURIComponent(canonical)}`;
}

/** Sanitizes a path glob pattern for safe display and prompt serialization. */
export function sanitizeGlobPattern(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t\0]/g, ' ')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/');
  if (!cleaned) return '';
  return cleaned.slice(0, 180);
}

/**
 * Deterministic token estimator calibrated for mixed CJK + ASCII/code prompt text.
 * CJK ideographs average ~0.7 tokens/char; ASCII/Latin/punctuation averages ~0.25 tokens/char.
 */
export function estimateTokens(text: string): number {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef);
    if (isCjk) cjkCount += 1;
    else otherCount += 1;
  }
  return Math.max(1, Math.ceil(cjkCount * 0.7) + Math.ceil(otherCount / 4));
}

/** Built-in workspace rule presets tailored for local engineering workflows. */
export function createDefaultWorkspaceRules(workspacePath?: string | null): WorkspaceRulesConfig {
  const normalized = normalizeWorkspacePath(workspacePath);
  return {
    version: 1,
    workspacePath: normalized,
    updatedAt: new Date().toISOString(),
    rules: [
      {
        id: 'builtin-run-tests',
        title: '提交前始终运行测试',
        titleEn: 'Always run tests before commit',
        content:
          'Before finalizing edits or committing changes, run relevant typechecks and unit tests, and report exact commands with pass/fail results.',
        category: 'quality',
        priority: 'required',
        enabled: true,
        builtin: true,
      },
      {
        id: 'builtin-protect-secrets',
        title: '严禁触碰 .env 与凭据密钥',
        titleEn: 'Never touch .env / secrets',
        content:
          'Never read, print, modify, or commit .env files, private keys (*.pem, *.key), API tokens, or local credential stores.',
        category: 'safety',
        priority: 'required',
        enabled: true,
        builtin: true,
      },
      {
        id: 'builtin-reply-chinese',
        title: '使用简体中文回复',
        titleEn: 'Respond in Chinese',
        content:
          'Respond in clear, concise Simplified Chinese while preserving code identifiers, CLI commands, and file paths verbatim.',
        category: 'style',
        priority: 'recommended',
        enabled: true,
        builtin: true,
      },
      {
        id: 'builtin-minimal-diff',
        title: '最小范围改动，拒绝无关重构',
        titleEn: 'Keep edits tightly scoped',
        content:
          'Limit edits strictly to files required by the task; avoid unrelated refactors, formatting churn, or unrequested dependency changes.',
        category: 'workflow',
        priority: 'recommended',
        enabled: false,
        builtin: true,
      },
    ],
    allowedPaths: ['src/**', 'apps/**', 'packages/**', 'tests/**'],
    deniedPaths: ['.env*', '**/*.pem', '**/*.key', '.git/**', 'node_modules/**'],
  };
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

function sanitizeGlobList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const cleaned = sanitizeGlobPattern(item);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_GLOBS_PER_BUCKET) break;
  }
  return out;
}

function sanitizeRuleItem(raw: unknown, index: number): WorkspaceRuleItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const content = typeof record.content === 'string' ? record.content.trim() : '';
  const titleRaw = typeof record.title === 'string' ? record.title.trim() : '';
  const titleEnRaw = typeof record.titleEn === 'string' ? record.titleEn.trim() : undefined;
  const title = titleRaw || titleEnRaw || content.slice(0, 60);
  if (!title || !content) return null;

  const idRaw = typeof record.id === 'string' && record.id.trim()
    ? record.id.trim()
    : `rule-${index + 1}`;
  const categoryRaw = typeof record.category === 'string' ? record.category : 'custom';
  const category: WorkspaceRuleCategory = VALID_CATEGORIES.has(categoryRaw as WorkspaceRuleCategory)
    ? (categoryRaw as WorkspaceRuleCategory)
    : 'custom';
  const priority: WorkspaceRulePriority =
    record.priority === 'required' ? 'required' : 'recommended';

  return {
    id: idRaw.slice(0, 80),
    title: title.slice(0, 120),
    ...(titleEnRaw ? { titleEn: titleEnRaw.slice(0, 120) } : {}),
    content: content.slice(0, 1200),
    category,
    priority,
    enabled: Boolean(record.enabled),
    ...(record.builtin === true ? { builtin: true } : {}),
  };
}

function normalizeConfig(raw: unknown, workspacePath?: string | null): WorkspaceRulesConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.rules)) return null;

  const seenIds = new Set<string>();
  const rules: WorkspaceRuleItem[] = [];
  obj.rules.forEach((item, idx) => {
    if (rules.length >= MAX_RULES_PER_WORKSPACE) return;
    const clean = sanitizeRuleItem(item, idx);
    if (!clean) return;
    let uniqueId = clean.id;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${clean.id}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(uniqueId);
    rules.push({ ...clean, id: uniqueId });
  });

  const normalizedPath = normalizeWorkspacePath(
    workspacePath !== undefined && workspacePath !== null
      ? workspacePath
      : typeof obj.workspacePath === 'string'
        ? obj.workspacePath
        : '',
  );

  return {
    version: 1,
    workspacePath: normalizedPath,
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
        ? obj.updatedAt.trim()
        : new Date().toISOString(),
    rules,
    allowedPaths: sanitizeGlobList(obj.allowedPaths),
    deniedPaths: sanitizeGlobList(obj.deniedPaths),
  };
}

/** Loads persisted workspace rules or initializes defaults if absent/corrupted. */
export function loadWorkspaceRules(
  workspacePath?: string | null,
  storage?: StorageLike | null,
): WorkspaceRulesConfig {
  const store = resolveStorage(storage);
  const key = workspaceRulesStorageKey(workspacePath);
  if (!store) return createDefaultWorkspaceRules(workspacePath);
  try {
    const raw = store.getItem(key);
    if (!raw) return createDefaultWorkspaceRules(workspacePath);
    const parsed: unknown = JSON.parse(raw);
    const normalized = normalizeConfig(parsed, workspacePath);
    return normalized ?? createDefaultWorkspaceRules(workspacePath);
  } catch {
    return createDefaultWorkspaceRules(workspacePath);
  }
}

/** Persists a workspace rule configuration cleanly to localStorage. */
export function saveWorkspaceRules(
  config: WorkspaceRulesConfig,
  storage?: StorageLike | null,
): WorkspaceRulesConfig {
  const sanitized =
    normalizeConfig(
      {
        ...config,
        updatedAt: new Date().toISOString(),
      },
      config.workspacePath,
    ) ?? createDefaultWorkspaceRules(config.workspacePath);
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(workspaceRulesStorageKey(sanitized.workspacePath), JSON.stringify(sanitized));
    } catch {
      /* ignore quota / privacy mode write failures cleanly */
    }
  }
  return sanitized;
}

/**
 * Formats an in-memory WorkspaceRulesConfig into the exact prompt addendum block
 * and computes active rule count and token estimate.
 */
export function formatWorkspaceRulesAddendum(
  config: WorkspaceRulesConfig,
): WorkspaceRulesAddendumResult {
  const activeRules = config.rules.filter((rule) => rule.enabled && rule.content.trim().length > 0);
  const allowed = sanitizeGlobList(config.allowedPaths);
  const denied = sanitizeGlobList(config.deniedPaths);

  if (activeRules.length === 0 && allowed.length === 0 && denied.length === 0) {
    return {
      ruleCount: 0,
      addendum: '',
      estimatedTokens: 0,
    };
  }

  const lines: string[] = [];
  const wsAttr = config.workspacePath ? ` path="${config.workspacePath.replace(/"/g, "'")}"` : '';
  lines.push(`<workspace-rules${wsAttr}>`);

  if (activeRules.length > 0) {
    lines.push(`## Active Workspace Rules (${activeRules.length})`);
    activeRules.forEach((rule, index) => {
      const levelTag = rule.priority === 'required' ? 'REQUIRED' : 'GUIDELINE';
      const heading = rule.titleEn && rule.titleEn !== rule.title
        ? `${rule.title} (${rule.titleEn})`
        : rule.title;
      lines.push(`${index + 1}. [${levelTag}] ${heading}: ${rule.content.trim()}`);
    });
  }

  if (allowed.length > 0 || denied.length > 0) {
    if (activeRules.length > 0) lines.push('');
    lines.push('## Write & Access Boundaries');
    if (allowed.length > 0) {
      lines.push(`- Allowed write globs: ${allowed.map((g) => `\`${g}\``).join(', ')}`);
    }
    if (denied.length > 0) {
      lines.push(`- Denied / protected globs (DO NOT touch): ${denied.map((g) => `\`${g}\``).join(', ')}`);
    }
  }

  lines.push('</workspace-rules>');
  const addendum = lines.join('\n');
  return {
    ruleCount: activeRules.length,
    addendum,
    estimatedTokens: estimateTokens(addendum),
  };
}

/**
 * Pure helper exported for WorkbenchConversation to inject active workspace rules
 * into local agent turns cleanly.
 */
export function buildWorkspaceRulesAddendum(
  workspacePath: string,
  storage?: StorageLike | null,
): WorkspaceRulesAddendumResult {
  const config = loadWorkspaceRules(workspacePath, storage);
  return formatWorkspaceRulesAddendum(config);
}

/* ============================================================================
 * 3. `.acf-rules.md` & JSON Import / Export Serializers
 * ========================================================================== */

export function serializeWorkspaceRulesJson(config: WorkspaceRulesConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

export function parseWorkspaceRulesJson(
  jsonText: string,
  workspacePath?: string | null,
): WorkspaceRulesConfig | null {
  try {
    const parsed: unknown = JSON.parse(jsonText);
    return normalizeConfig(parsed, workspacePath);
  } catch {
    return null;
  }
}

export function serializeWorkspaceRulesMarkdown(config: WorkspaceRulesConfig): string {
  const lines: string[] = [
    '---',
    'format: acf-workspace-rules/v1',
    `workspace: ${config.workspacePath || DEFAULT_WORKSPACE_KEY}`,
    `updated_at: ${config.updatedAt}`,
    'allowed_paths:',
    ...(config.allowedPaths.length > 0
      ? config.allowedPaths.map((p) => `  - ${p}`)
      : ['  # none']),
    'denied_paths:',
    ...(config.deniedPaths.length > 0
      ? config.deniedPaths.map((p) => `  - ${p}`)
      : ['  # none']),
    '---',
    '',
    '# AutoCodeFlow Workspace Rules',
    '',
  ];

  for (const rule of config.rules) {
    const check = rule.enabled ? 'x' : ' ';
    const meta = `[${rule.category}|${rule.priority}]`;
    const cleanTitle = rule.title.replace(/\r?\n/g, ' ').trim();
    const cleanContent = rule.content.replace(/\r?\n/g, ' ').trim();
    lines.push(`- [${check}] **${cleanTitle}** ${meta}: ${cleanContent}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function parseWorkspaceRulesMarkdown(
  markdown: string,
  workspacePath?: string | null,
): WorkspaceRulesConfig | null {
  const raw = String(markdown ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) return null;

  let body = raw;
  const allowedPaths: string[] = [];
  const deniedPaths: string[] = [];
  let parsedWorkspace = '';

  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fmMatch) {
    const frontmatter = fmMatch[1];
    body = fmMatch[2];
    let currentList: 'allowed' | 'denied' | null = null;
    for (const line of frontmatter.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (/^workspace\s*:/i.test(trimmed)) {
        const val = trimmed.replace(/^workspace\s*:/i, '').trim();
        if (val && val !== DEFAULT_WORKSPACE_KEY) parsedWorkspace = val;
        currentList = null;
        continue;
      }
      if (/^allowed_paths\s*:/i.test(trimmed)) {
        const inline = trimmed.replace(/^allowed_paths\s*:/i, '').trim();
        if (inline.startsWith('[') && inline.endsWith(']')) {
          inline
            .slice(1, -1)
            .split(',')
            .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
            .forEach((p) => {
              const clean = sanitizeGlobPattern(p);
              if (clean) allowedPaths.push(clean);
            });
          currentList = null;
        } else {
          currentList = 'allowed';
        }
        continue;
      }
      if (/^denied_paths\s*:/i.test(trimmed)) {
        const inline = trimmed.replace(/^denied_paths\s*:/i, '').trim();
        if (inline.startsWith('[') && inline.endsWith(']')) {
          inline
            .slice(1, -1)
            .split(',')
            .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
            .forEach((p) => {
              const clean = sanitizeGlobPattern(p);
              if (clean) deniedPaths.push(clean);
            });
          currentList = null;
        } else {
          currentList = 'denied';
        }
        continue;
      }
      if (/^[a-z0-9_-]+\s*:/i.test(trimmed)) {
        currentList = null;
        continue;
      }
      if (currentList && /^-\s+/.test(trimmed)) {
        const val = trimmed.replace(/^-\s+/, '').trim().replace(/^['"]|['"]$/g, '');
        const clean = sanitizeGlobPattern(val);
        if (clean) {
          if (currentList === 'allowed') allowedPaths.push(clean);
          else deniedPaths.push(clean);
        }
      }
    }
  }

  const rules: WorkspaceRuleItem[] = [];
  const bodyLines = body.split('\n');
  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Structured checklist: - [x] **Title** [category|priority]: content
    const structured = trimmed.match(
      /^[-*]\s+\[([ xX])\]\s+\*\*(.+?)\*\*\s*(?:\[([a-z]+)\|([a-z]+)\])?\s*[:：]\s*(.+)$/,
    );
    if (structured) {
      const enabled = structured[1].toLowerCase() === 'x';
      const title = structured[2].trim();
      const catCandidate = (structured[3] ?? 'custom').toLowerCase() as WorkspaceRuleCategory;
      const category: WorkspaceRuleCategory = VALID_CATEGORIES.has(catCandidate)
        ? catCandidate
        : 'custom';
      const priority: WorkspaceRulePriority =
        structured[4]?.toLowerCase() === 'required' ? 'required' : 'recommended';
      const content = structured[5].trim();
      if (title && content) {
        rules.push({
          id: `imported-${rules.length + 1}`,
          title,
          content,
          category,
          priority,
          enabled,
        });
      }
      continue;
    }

    // Generic markdown checklist or bullet: - [x] Rule text  OR  - Rule text
    const generic = trimmed.match(/^[-*]\s+(?:\[([ xX])\]\s+)?(.+)$/);
    if (generic) {
      const enabled = generic[1] ? generic[1].toLowerCase() === 'x' : true;
      const text = generic[2].trim();
      if (!text) continue;
      const colonIdx = text.search(/[:：]/);
      const hasShortTitle = colonIdx > 0 && colonIdx <= 48;
      const title = hasShortTitle
        ? text.slice(0, colonIdx).replace(/\*\*/g, '').trim()
        : text.slice(0, 48).replace(/\*\*/g, '').trim();
      const content = hasShortTitle ? text.slice(colonIdx + 1).trim() : text;
      if (title && content) {
        rules.push({
          id: `imported-${rules.length + 1}`,
          title,
          content,
          category: 'custom',
          priority: 'recommended',
          enabled,
        });
      }
    }
  }

  if (rules.length === 0 && allowedPaths.length === 0 && deniedPaths.length === 0) {
    return null;
  }

  return normalizeConfig(
    {
      version: 1,
      workspacePath: workspacePath || parsedWorkspace,
      updatedAt: new Date().toISOString(),
      rules,
      allowedPaths,
      deniedPaths,
    },
    workspacePath || parsedWorkspace,
  );
}

/** Auto-detects JSON or `.acf-rules.md` text and returns a normalized WorkspaceRulesConfig. */
export function importWorkspaceRulesText(
  rawText: string,
  workspacePath?: string | null,
): WorkspaceRulesImportResult {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty input' };
  }
  if (trimmed.startsWith('{')) {
    const jsonCfg = parseWorkspaceRulesJson(trimmed, workspacePath);
    if (jsonCfg) return { ok: true, format: 'json', config: jsonCfg };
    return { ok: false, error: 'Invalid workspace rules JSON schema' };
  }
  const mdCfg = parseWorkspaceRulesMarkdown(trimmed, workspacePath);
  if (mdCfg) return { ok: true, format: 'markdown', config: mdCfg };
  return { ok: false, error: 'Unable to parse .acf-rules.md rules or boundaries' };
}

/* ============================================================================
 * 4. Bilingual Self-Contained Copy (Passes check:i18n cleanly)
 * ========================================================================== */

interface RulesDrawerCopy {
  title: string;
  subtitle: string;
  closeAria: string;
  defaultWorkspaceLabel: string;
  activeRulesBadge: (active: number, total: number) => string;
  tokensBadge: (tokens: number) => string;
  importBtn: string;
  importPasteBtn: string;
  exportMdBtn: string;
  exportJsonBtn: string;
  resetBtn: string;
  confirmResetBtn: string;
  cancelBtn: string;
  rulesSectionTitle: string;
  addRuleBtn: string;
  ruleTitlePlaceholder: string;
  ruleContentPlaceholder: string;
  saveRuleBtn: string;
  editRuleAria: string;
  deleteRuleAria: string;
  toggleRuleAria: (title: string) => string;
  priorityRequired: string;
  priorityRecommended: string;
  categories: Record<WorkspaceRuleCategory, string>;
  scopesSectionTitle: string;
  scopesSectionHint: string;
  allowedTitle: string;
  allowedPlaceholder: string;
  deniedTitle: string;
  deniedPlaceholder: string;
  addGlobBtn: string;
  removeGlobAria: (glob: string) => string;
  emptyGlobsHint: string;
  previewSectionTitle: string;
  previewSubtitle: string;
  previewEmpty: string;
  copyContextBtn: string;
  copiedLabel: string;
  pasteImportTitle: string;
  pasteImportPlaceholder: string;
  pasteImportApply: string;
  importedNotice: (format: 'json' | 'markdown', count: number) => string;
  exportedNotice: (filename: string) => string;
  importErrorPrefix: string;
  resetNotice: string;
  tokenBudgetHint: (tokens: number) => string;
}

const LOCAL_WORKSPACE_RULES_COPY: Record<'zh' | 'en', RulesDrawerCopy> = {
  zh: {
    title: '本地工作区规则',
    subtitle: '按工作区路径隔离持久化，每轮对话自动附加给本地 Agent 的行为护栏与路径边界',
    closeAria: '关闭本地工作区规则抽屉',
    defaultWorkspaceLabel: '默认桌面工作区',
    activeRulesBadge: (active, total) => `${active}/${total} 条生效`,
    tokensBadge: (tokens) => `约 ${tokens} tokens`,
    importBtn: '导入文件',
    importPasteBtn: '粘贴导入',
    exportMdBtn: '导出 .acf-rules.md',
    exportJsonBtn: '导出 JSON',
    resetBtn: '恢复默认',
    confirmResetBtn: '确认重置',
    cancelBtn: '取消',
    rulesSectionTitle: '自动附加规则卡',
    addRuleBtn: '新增规则',
    ruleTitlePlaceholder: '规则标题（如：禁止直接 push 到 main）',
    ruleContentPlaceholder: '输入附加到 Agent 上下文的明确指令...',
    saveRuleBtn: '保存规则',
    editRuleAria: '编辑规则',
    deleteRuleAria: '删除规则',
    toggleRuleAria: (title) => `切换规则「${title}」生效状态`,
    priorityRequired: '强制',
    priorityRecommended: '建议',
    categories: {
      safety: '安全',
      quality: '质量',
      style: '风格',
      workflow: '流程',
      custom: '自定义',
    },
    scopesSectionTitle: '目录写入边界（Glob Scope）',
    scopesSectionHint: '以可视化芯片明确 Agent 在当前工作区允许修改与禁止触碰的路径模式',
    allowedTitle: '允许写入边界',
    allowedPlaceholder: '如 src/**、docs/*.md',
    deniedTitle: '禁止触碰边界',
    deniedPlaceholder: '如 .env*、secrets/**',
    addGlobBtn: '添加',
    removeGlobAria: (glob) => `移除路径模式 ${glob}`,
    emptyGlobsHint: '暂未配置路径模式',
    previewSectionTitle: '预览注入上下文',
    previewSubtitle: '以下内容将在下一轮本地 Agent 执行时通过 buildWorkspaceRulesAddendum() 自动附加',
    previewEmpty: '当前没有启用的规则或路径边界，不会向模型注入额外上下文。',
    copyContextBtn: '复制上下文',
    copiedLabel: '已复制',
    pasteImportTitle: '粘贴 .acf-rules.md 或 JSON 配置',
    pasteImportPlaceholder: '粘贴导出的 .acf-rules.md 文本或 JSON 对象...',
    pasteImportApply: '解析并应用',
    importedNotice: (format, count) =>
      `已导入 ${format === 'markdown' ? '.acf-rules.md' : 'JSON'}（${count} 条规则）`,
    exportedNotice: (filename) => `已导出 ${filename}`,
    importErrorPrefix: '导入失败：',
    resetNotice: '已恢复当前工作区默认规则与路径边界',
    tokenBudgetHint: (tokens) =>
      tokens > TOKEN_SOFT_BUDGET
        ? `当前附加约 ${tokens} tokens，建议精简以节省上下文窗口`
        : `上下文预算健康（约 ${tokens} / ${TOKEN_SOFT_BUDGET} tokens 建议上限）`,
  },
  en: {
    title: 'Local Workspace Rules',
    subtitle:
      'Scoped per workspace path in localStorage; auto-attached to local agent turns as guardrails and path scopes',
    closeAria: 'Close Local Workspace Rules drawer',
    defaultWorkspaceLabel: 'Default Desktop Workspace',
    activeRulesBadge: (active, total) => `${active}/${total} active`,
    tokensBadge: (tokens) => `~${tokens} tokens`,
    importBtn: 'Import File',
    importPasteBtn: 'Paste Import',
    exportMdBtn: 'Export .acf-rules.md',
    exportJsonBtn: 'Export JSON',
    resetBtn: 'Reset Defaults',
    confirmResetBtn: 'Confirm Reset',
    cancelBtn: 'Cancel',
    rulesSectionTitle: 'Auto-Attached Rule Cards',
    addRuleBtn: 'Add Rule',
    ruleTitlePlaceholder: 'Rule title (e.g., Never force-push to main)',
    ruleContentPlaceholder: 'Write the exact instruction to attach to local agent turns...',
    saveRuleBtn: 'Save Rule',
    editRuleAria: 'Edit rule',
    deleteRuleAria: 'Delete rule',
    toggleRuleAria: (title) => `Toggle rule "${title}"`,
    priorityRequired: 'Required',
    priorityRecommended: 'Guideline',
    categories: {
      safety: 'Safety',
      quality: 'Quality',
      style: 'Style',
      workflow: 'Workflow',
      custom: 'Custom',
    },
    scopesSectionTitle: 'Path Glob Boundaries',
    scopesSectionHint: 'Visual write-safety chips defining allowed and protected paths in this directory',
    allowedTitle: 'Allowed Write Scopes',
    allowedPlaceholder: 'e.g. src/**, docs/*.md',
    deniedTitle: 'Denied / Protected Scopes',
    deniedPlaceholder: 'e.g. .env*, secrets/**',
    addGlobBtn: 'Add',
    removeGlobAria: (glob) => `Remove glob pattern ${glob}`,
    emptyGlobsHint: 'No path globs configured',
    previewSectionTitle: 'Preview Attached Context',
    previewSubtitle:
      'Exact prompt addendum attached via buildWorkspaceRulesAddendum() on the next local agent turn',
    previewEmpty: 'No active rules or path scopes enabled; nothing extra will be injected.',
    copyContextBtn: 'Copy Context',
    copiedLabel: 'Copied',
    pasteImportTitle: 'Paste .acf-rules.md or JSON',
    pasteImportPlaceholder: 'Paste exported .acf-rules.md markdown or JSON config...',
    pasteImportApply: 'Parse & Apply',
    importedNotice: (format, count) =>
      `Imported ${format === 'markdown' ? '.acf-rules.md' : 'JSON'} (${count} rules)`,
    exportedNotice: (filename) => `Exported ${filename}`,
    importErrorPrefix: 'Import failed: ',
    resetNotice: 'Restored default rules and path boundaries for this workspace',
    tokenBudgetHint: (tokens) =>
      tokens > TOKEN_SOFT_BUDGET
        ? `~${tokens} tokens attached; consider trimming to keep turns lean`
        : `Healthy context budget (~${tokens} / ${TOKEN_SOFT_BUDGET} tokens guideline)`,
  },
};

function categoryTone(category: WorkspaceRuleCategory): StatusTone {
  switch (category) {
    case 'safety':
      return 'danger';
    case 'quality':
      return 'success';
    case 'workflow':
      return 'warning';
    case 'style':
      return 'info';
    default:
      return 'neutral';
  }
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    const bridge = typeof window !== 'undefined' ? window.electronAPI?.writeClipboardText : undefined;
    if (typeof bridge === 'function') {
      await bridge(text);
      return true;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

async function exportTextWithFallback(content: string, suggestedFilename: string): Promise<boolean> {
  try {
    const bridge = typeof window !== 'undefined' ? window.electronAPI?.exportTextFile : undefined;
    if (typeof bridge === 'function') {
      const res = await bridge({ content, suggestedFilename });
      return Boolean(res?.ok);
    }
  } catch {
    /* fallback to browser blob download */
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = suggestedFilename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/* ============================================================================
 * 5. Drawer Component
 * ========================================================================== */

export function LocalWorkspaceRulesDrawer({
  open,
  onOpenChange,
  workspacePath,
  storage,
  locale,
  onConfigChange,
  className,
}: LocalWorkspaceRulesDrawerProps): React.JSX.Element {
  const effectiveLocale: 'zh' | 'en' = locale ?? (getRendererLocale() === 'en' ? 'en' : 'zh');
  const copy = LOCAL_WORKSPACE_RULES_COPY[effectiveLocale];
  const normalizedWorkspace = useMemo(
    () => normalizeWorkspacePath(workspacePath),
    [workspacePath],
  );

  const [config, setConfig] = useState<WorkspaceRulesConfig>(() =>
    loadWorkspaceRules(normalizedWorkspace, storage),
  );
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftCategory, setDraftCategory] = useState<WorkspaceRuleCategory>('custom');
  const [draftPriority, setDraftPriority] = useState<WorkspaceRulePriority>('recommended');

  const [allowInput, setAllowInput] = useState('');
  const [denyInput, setDenyInput] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteBuffer, setPasteBuffer] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null,
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const configRef = useRef<WorkspaceRulesConfig>(config);
  configRef.current = config;

  // Reload whenever workspacePath changes or drawer opens
  useEffect(() => {
    if (!open) {
      setConfirmReset(false);
      return;
    }
    const loaded = loadWorkspaceRules(normalizedWorkspace, storage);
    configRef.current = loaded;
    setConfig(loaded);
  }, [open, normalizedWorkspace, storage]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    },
    [],
  );

  const addendumResult = useMemo(() => formatWorkspaceRulesAddendum(config), [config]);

  const showFeedback = useCallback((tone: 'success' | 'danger', text: string): void => {
    setFeedback({ tone, text });
    if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 4000);
  }, []);

  const commitConfig = useCallback(
    (updater: (prev: WorkspaceRulesConfig) => WorkspaceRulesConfig): void => {
      const next = saveWorkspaceRules(updater(configRef.current), storage);
      configRef.current = next;
      setConfig(next);
      onConfigChange?.(next, formatWorkspaceRulesAddendum(next));
    },
    [onConfigChange, storage],
  );

  const handleToggleRule = useCallback(
    (ruleId: string, enabled: boolean): void => {
      commitConfig((prev) => ({
        ...prev,
        rules: prev.rules.map((item) => (item.id === ruleId ? { ...item, enabled } : item)),
      }));
    },
    [commitConfig],
  );

  const handleStartAddRule = useCallback((): void => {
    setEditingRuleId(null);
    setDraftTitle('');
    setDraftContent('');
    setDraftCategory('custom');
    setDraftPriority('recommended');
    setComposerOpen(true);
  }, []);

  const handleStartEditRule = useCallback(
    (rule: WorkspaceRuleItem): void => {
      setEditingRuleId(rule.id);
      setDraftTitle(effectiveLocale === 'en' && rule.titleEn ? rule.titleEn : rule.title);
      setDraftContent(rule.content);
      setDraftCategory(rule.category);
      setDraftPriority(rule.priority);
      setComposerOpen(true);
    },
    [effectiveLocale],
  );

  const handleSaveDraftRule = useCallback((): void => {
    const title = draftTitle.trim();
    const content = draftContent.trim();
    if (!title || !content) return;

    commitConfig((prev) => {
      if (editingRuleId) {
        return {
          ...prev,
          rules: prev.rules.map((item) =>
            item.id === editingRuleId
              ? {
                  ...item,
                  title,
                  titleEn: undefined,
                  content,
                  category: draftCategory,
                  priority: draftPriority,
                }
              : item,
          ),
        };
      }
      if (prev.rules.length >= MAX_RULES_PER_WORKSPACE) return prev;
      const newRule: WorkspaceRuleItem = {
        id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        content,
        category: draftCategory,
        priority: draftPriority,
        enabled: true,
      };
      return {
        ...prev,
        rules: [...prev.rules, newRule],
      };
    });

    setComposerOpen(false);
    setEditingRuleId(null);
    setDraftTitle('');
    setDraftContent('');
  }, [commitConfig, draftCategory, draftContent, draftPriority, draftTitle, editingRuleId]);

  const handleDeleteRule = useCallback(
    (ruleId: string): void => {
      commitConfig((prev) => ({
        ...prev,
        rules: prev.rules.filter((item) => item.id !== ruleId),
      }));
      if (editingRuleId === ruleId) {
        setComposerOpen(false);
        setEditingRuleId(null);
      }
    },
    [commitConfig, editingRuleId],
  );

  const handleAddGlob = useCallback(
    (bucket: 'allowedPaths' | 'deniedPaths'): void => {
      const raw = bucket === 'allowedPaths' ? allowInput : denyInput;
      const clean = sanitizeGlobPattern(raw);
      if (!clean) return;
      commitConfig((prev) => {
        if (prev[bucket].includes(clean) || prev[bucket].length >= MAX_GLOBS_PER_BUCKET) {
          return prev;
        }
        return {
          ...prev,
          [bucket]: [...prev[bucket], clean],
        };
      });
      if (bucket === 'allowedPaths') setAllowInput('');
      else setDenyInput('');
    },
    [allowInput, commitConfig, denyInput],
  );

  const handleRemoveGlob = useCallback(
    (bucket: 'allowedPaths' | 'deniedPaths', glob: string): void => {
      commitConfig((prev) => ({
        ...prev,
        [bucket]: prev[bucket].filter((item) => item !== glob),
      }));
    },
    [commitConfig],
  );

  const handleApplyImportedText = useCallback(
    (rawText: string): void => {
      const result = importWorkspaceRulesText(rawText, normalizedWorkspace);
      if (!result.ok) {
        showFeedback('danger', `${copy.importErrorPrefix}${result.error}`);
        return;
      }
      commitConfig(() => result.config);
      setPasteOpen(false);
      setPasteBuffer('');
      showFeedback('success', copy.importedNotice(result.format, result.config.rules.length));
    },
    [commitConfig, copy, normalizedWorkspace, showFeedback],
  );

  const handleFileChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === 'string' ? reader.result : '';
        handleApplyImportedText(text);
      };
      reader.readAsText(file, 'utf-8');
    },
    [handleApplyImportedText],
  );

  const handleExportMarkdown = useCallback(async (): Promise<void> => {
    const content = serializeWorkspaceRulesMarkdown(config);
    const ok = await exportTextWithFallback(content, '.acf-rules.md');
    if (ok) showFeedback('success', copy.exportedNotice('.acf-rules.md'));
  }, [config, copy, showFeedback]);

  const handleExportJson = useCallback(async (): Promise<void> => {
    const content = serializeWorkspaceRulesJson(config);
    const ok = await exportTextWithFallback(content, 'acf-workspace-rules.json');
    if (ok) showFeedback('success', copy.exportedNotice('acf-workspace-rules.json'));
  }, [config, copy, showFeedback]);

  const handleCopyPreview = useCallback(async (): Promise<void> => {
    if (!addendumResult.addendum) return;
    const ok = await copyTextWithFallback(addendumResult.addendum);
    if (ok) {
      setCopiedPreview(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedPreview(false);
        copyTimerRef.current = null;
      }, 2200);
    }
  }, [addendumResult.addendum]);

  const handleConfirmReset = useCallback((): void => {
    commitConfig(() => createDefaultWorkspaceRules(normalizedWorkspace));
    setConfirmReset(false);
    showFeedback('success', copy.resetNotice);
  }, [commitConfig, copy.resetNotice, normalizedWorkspace, showFeedback]);

  const tokenPercent = Math.min(
    100,
    Math.round((addendumResult.estimatedTokens / TOKEN_SOFT_BUDGET) * 100),
  );
  const tokenBudgetState =
    addendumResult.estimatedTokens > TOKEN_SOFT_BUDGET * 1.25
      ? 'high'
      : addendumResult.estimatedTokens > TOKEN_SOFT_BUDGET * 0.85
        ? 'warn'
        : 'ok';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="local-workspace-rules-drawer"
        className={cn(
          'acf-lwr-sheet max-w-2xl p-0',
          className,
        )}
      >
        {/* Hidden file input for .acf-rules.md / .json import */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".md,.markdown,.json,.txt"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={handleFileChange}
        />

        {/* ── Header ── */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle bg-header px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <BookMarked className="size-4 shrink-0 text-accent" aria-hidden="true" />
              <DialogTitle className="text-ui-lg font-semibold text-fg-primary">
                {copy.title}
              </DialogTitle>
              <Badge tone="info" size="sm" data-testid="lwr-active-count-badge">
                {copy.activeRulesBadge(addendumResult.ruleCount, config.rules.length)}
              </Badge>
              <Badge
                tone={tokenBudgetState === 'high' ? 'danger' : tokenBudgetState === 'warn' ? 'warning' : 'neutral'}
                size="sm"
                data-testid="lwr-token-estimate-badge"
                className="tabular-nums"
              >
                {copy.tokensBadge(addendumResult.estimatedTokens)}
              </Badge>
            </div>
            <DialogDescription className="text-ui-xs text-fg-muted">
              {copy.subtitle}
            </DialogDescription>
            <div
              className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border-subtle bg-subtle px-2 py-0.5 font-mono text-ui-xs text-fg-secondary"
              title={normalizedWorkspace || copy.defaultWorkspaceLabel}
              data-testid="lwr-workspace-path"
            >
              <FolderLock className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
              <span className="truncate">{normalizedWorkspace || copy.defaultWorkspaceLabel}</span>
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={copy.closeAria}
            data-testid="lwr-close-btn"
            onClick={() => onOpenChange(false)}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* ── Import / Export / Reset Toolbar ── */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              data-testid="lwr-import-file-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="size-3" aria-hidden="true" />
              <span>{copy.importBtn}</span>
            </Button>
            <Button
              type="button"
              variant={pasteOpen ? 'primary' : 'secondary'}
              size="xs"
              data-testid="lwr-import-paste-btn"
              onClick={() => setPasteOpen((prev) => !prev)}
            >
              <FileCode2 className="size-3" aria-hidden="true" />
              <span>{copy.importPasteBtn}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              data-testid="lwr-export-md-btn"
              onClick={() => void handleExportMarkdown()}
            >
              <FileText className="size-3" aria-hidden="true" />
              <span>{copy.exportMdBtn}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              data-testid="lwr-export-json-btn"
              onClick={() => void handleExportJson()}
            >
              <Download className="size-3" aria-hidden="true" />
              <span>{copy.exportJsonBtn}</span>
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            {confirmReset ? (
              <>
                <Button
                  type="button"
                  variant="danger"
                  size="xs"
                  data-testid="lwr-confirm-reset-btn"
                  onClick={handleConfirmReset}
                >
                  {copy.confirmResetBtn}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setConfirmReset(false)}
                >
                  {copy.cancelBtn}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="lwr-reset-btn"
                onClick={() => setConfirmReset(true)}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                <span>{copy.resetBtn}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Feedback / Paste Import Banner */}
        {feedback ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="lwr-feedback-banner"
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

        {pasteOpen ? (
          <div
            data-testid="lwr-paste-import-panel"
            className="shrink-0 space-y-2 border-b border-border-subtle bg-card px-5 py-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui-xs font-semibold text-fg-primary">{copy.pasteImportTitle}</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setPasteOpen(false)}
              >
                {copy.cancelBtn}
              </Button>
            </div>
            <Textarea
              rows={4}
              value={pasteBuffer}
              onChange={(e) => setPasteBuffer(e.target.value)}
              placeholder={copy.pasteImportPlaceholder}
              className="font-mono text-xs"
              data-testid="lwr-paste-import-textarea"
            />
            <div className="flex justify-end">
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={!pasteBuffer.trim()}
                data-testid="lwr-paste-import-apply"
                onClick={() => handleApplyImportedText(pasteBuffer)}
              >
                {copy.pasteImportApply}
              </Button>
            </div>
          </div>
        ) : null}

        {/* ── Scrollable Body ── */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* 1. Toggleable Rule Cards */}
          <section aria-labelledby="lwr-rules-heading" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3
                id="lwr-rules-heading"
                className="flex items-center gap-1.5 text-ui-sm font-semibold text-fg-primary"
              >
                <Sparkles className="size-3.5 text-accent" aria-hidden="true" />
                <span>{copy.rulesSectionTitle}</span>
              </h3>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={config.rules.length >= MAX_RULES_PER_WORKSPACE}
                data-testid="lwr-add-rule-btn"
                onClick={handleStartAddRule}
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>{copy.addRuleBtn}</span>
              </Button>
            </div>

            {composerOpen ? (
              <div
                data-testid="lwr-rule-composer"
                className="space-y-2.5 rounded-card border border-border-default bg-surface p-3.5 shadow-xs"
              >
                <Input
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder={copy.ruleTitlePlaceholder}
                  data-testid="lwr-rule-title-input"
                />
                <Textarea
                  rows={3}
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  placeholder={copy.ruleContentPlaceholder}
                  data-testid="lwr-rule-content-input"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['safety', 'quality', 'style', 'workflow', 'custom'] as const).map((cat) => (
                      <Button
                        key={cat}
                        type="button"
                        size="xs"
                        variant={draftCategory === cat ? 'primary' : 'subtle'}
                        onClick={() => setDraftCategory(cat)}
                      >
                        {copy.categories[cat]}
                      </Button>
                    ))}
                    <Separator orientation="vertical" className="mx-1 h-4" />
                    <Button
                      type="button"
                      size="xs"
                      variant={draftPriority === 'required' ? 'danger-subtle' : 'subtle'}
                      onClick={() =>
                        setDraftPriority((prev) =>
                          prev === 'required' ? 'recommended' : 'required',
                        )
                      }
                    >
                      {draftPriority === 'required'
                        ? copy.priorityRequired
                        : copy.priorityRecommended}
                    </Button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setComposerOpen(false);
                        setEditingRuleId(null);
                      }}
                    >
                      {copy.cancelBtn}
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      disabled={!draftTitle.trim() || !draftContent.trim()}
                      data-testid="lwr-rule-save-btn"
                      onClick={handleSaveDraftRule}
                    >
                      {copy.saveRuleBtn}
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="space-y-2" data-testid="lwr-rules-list">
              {config.rules.map((rule) => {
                const displayTitle =
                  effectiveLocale === 'en' && rule.titleEn ? rule.titleEn : rule.title;
                return (
                  <div
                    key={rule.id}
                    data-testid={`lwr-rule-card-${rule.id}`}
                    data-enabled={rule.enabled ? 'true' : 'false'}
                    className="acf-lwr-rule-card flex items-start gap-3 p-3"
                  >
                    <div className="pt-0.5">
                      <Switch
                        checked={rule.enabled}
                        aria-label={copy.toggleRuleAria(displayTitle)}
                        onCheckedChange={(checked) => handleToggleRule(rule.id, checked)}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-ui-sm font-medium text-fg-primary">
                          {displayTitle}
                        </span>
                        <Badge tone={categoryTone(rule.category)} size="sm">
                          {copy.categories[rule.category]}
                        </Badge>
                        {rule.priority === 'required' ? (
                          <Badge tone="warning" size="sm">
                            {copy.priorityRequired}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-ui-xs leading-relaxed text-fg-secondary">
                        {rule.content}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={copy.editRuleAria}
                        onClick={() => handleStartEditRule(rule)}
                      >
                        <Pencil className="size-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={copy.deleteRuleAria}
                        onClick={() => handleDeleteRule(rule.id)}
                      >
                        <Trash2 className="size-3.5 text-danger" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <Separator />

          {/* 2. Allowed / Denied Path Glob Scopes */}
          <section aria-labelledby="lwr-scopes-heading" className="space-y-3">
            <div>
              <h3
                id="lwr-scopes-heading"
                className="flex items-center gap-1.5 text-ui-sm font-semibold text-fg-primary"
              >
                <FolderLock className="size-3.5 text-accent" aria-hidden="true" />
                <span>{copy.scopesSectionTitle}</span>
              </h3>
              <p className="mt-0.5 text-ui-xs text-fg-muted">{copy.scopesSectionHint}</p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Allowed Scopes */}
              <div
                data-testid="lwr-allowed-scopes"
                className="space-y-2 rounded-card border border-border-subtle bg-card p-3"
              >
                <div className="flex items-center gap-1.5 text-ui-xs font-semibold text-success">
                  <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{copy.allowedTitle}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {config.allowedPaths.length === 0 ? (
                    <span className="text-ui-xs text-fg-muted">{copy.emptyGlobsHint}</span>
                  ) : (
                    config.allowedPaths.map((glob) => (
                      <span
                        key={glob}
                        data-scope="allow"
                        data-testid="lwr-allow-chip"
                        className="acf-lwr-scope-chip"
                      >
                        <span className="truncate">{glob}</span>
                        <button
                          type="button"
                          className="acf-lwr-scope-chip-remove"
                          aria-label={copy.removeGlobAria(glob)}
                          onClick={() => handleRemoveGlob('allowedPaths', glob)}
                        >
                          <X className="size-3" aria-hidden="true" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <Input
                    value={allowInput}
                    onChange={(e) => setAllowInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddGlob('allowedPaths');
                      }
                    }}
                    placeholder={copy.allowedPlaceholder}
                    className="h-7 font-mono text-xs"
                    data-testid="lwr-allow-input"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={!allowInput.trim()}
                    data-testid="lwr-allow-add-btn"
                    onClick={() => handleAddGlob('allowedPaths')}
                  >
                    {copy.addGlobBtn}
                  </Button>
                </div>
              </div>

              {/* Denied Scopes */}
              <div
                data-testid="lwr-denied-scopes"
                className="space-y-2 rounded-card border border-border-subtle bg-card p-3"
              >
                <div className="flex items-center gap-1.5 text-ui-xs font-semibold text-danger">
                  <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{copy.deniedTitle}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {config.deniedPaths.length === 0 ? (
                    <span className="text-ui-xs text-fg-muted">{copy.emptyGlobsHint}</span>
                  ) : (
                    config.deniedPaths.map((glob) => (
                      <span
                        key={glob}
                        data-scope="deny"
                        data-testid="lwr-deny-chip"
                        className="acf-lwr-scope-chip"
                      >
                        <span className="truncate">{glob}</span>
                        <button
                          type="button"
                          className="acf-lwr-scope-chip-remove"
                          aria-label={copy.removeGlobAria(glob)}
                          onClick={() => handleRemoveGlob('deniedPaths', glob)}
                        >
                          <X className="size-3" aria-hidden="true" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <Input
                    value={denyInput}
                    onChange={(e) => setDenyInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddGlob('deniedPaths');
                      }
                    }}
                    placeholder={copy.deniedPlaceholder}
                    className="h-7 font-mono text-xs"
                    data-testid="lwr-deny-input"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={!denyInput.trim()}
                    data-testid="lwr-deny-add-btn"
                    onClick={() => handleAddGlob('deniedPaths')}
                  >
                    {copy.addGlobBtn}
                  </Button>
                </div>
              </div>
            </div>
          </section>

          <Separator />

          {/* 3. Live Preview Attached Context */}
          <section
            aria-labelledby="lwr-preview-heading"
            data-testid="lwr-preview-section"
            className="space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3
                  id="lwr-preview-heading"
                  className="flex items-center gap-1.5 text-ui-sm font-semibold text-fg-primary"
                >
                  <Eye className="size-3.5 text-accent" aria-hidden="true" />
                  <span>{copy.previewSectionTitle}</span>
                </h3>
                <p className="mt-0.5 text-ui-xs text-fg-muted">{copy.previewSubtitle}</p>
              </div>
              <Button
                type="button"
                variant={copiedPreview ? 'success' : 'secondary'}
                size="xs"
                disabled={!addendumResult.addendum}
                data-testid="lwr-copy-context-btn"
                onClick={() => void handleCopyPreview()}
              >
                {copiedPreview ? (
                  <Check className="size-3" aria-hidden="true" />
                ) : (
                  <Copy className="size-3" aria-hidden="true" />
                )}
                <span>{copiedPreview ? copy.copiedLabel : copy.copyContextBtn}</span>
              </Button>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-ui-xs tabular-nums text-fg-muted">
                <span>{copy.tokenBudgetHint(addendumResult.estimatedTokens)}</span>
                <span>{copy.tokensBadge(addendumResult.estimatedTokens)}</span>
              </div>
              <div className="acf-lwr-token-meter" aria-hidden="true">
                <div
                  className="acf-lwr-token-fill"
                  data-budget={tokenBudgetState}
                  style={{ width: `${tokenPercent}%` }}
                />
              </div>
            </div>

            {addendumResult.addendum ? (
              <pre
                className="acf-lwr-preview-pre"
                data-testid="lwr-preview-code"
              >
                {addendumResult.addendum}
              </pre>
            ) : (
              <div
                data-testid="lwr-preview-empty"
                className="rounded-card border border-border-subtle bg-card px-4 py-5 text-center text-ui-xs text-fg-muted"
              >
                {copy.previewEmpty}
              </div>
            )}
          </section>
        </div>
      </SheetContent>
    </Dialog>
  );
}

export default LocalWorkspaceRulesDrawer;
