// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1581 > 900、DesktopVaultAndDoctorDrawer@L641 函数体 1091 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * AutoCodeFlow Desktop — Local Workstation Doctor & Encrypted Backup Vault Drawer (R9/R12/R14)
 *
 * Dual-tab Radix UI slide-over drawer styled strictly with globals.css semantic tokens
 * (Tailwind v4 + Radix UI + lucide-react, zero AntD imports, zero raw hex colors,
 * explicit transitions only, AA contrast in light & dark themes, reduced-motion safe).
 *
 *   Tab 1 — Workstation Doctor:
 *     - One-click "Run Diagnostics" across 7 local dimensions (Node, Python/uv, Git,
 *       WorkDir & free disk space, Sandbox readiness, Control Plane config, Executor health).
 *     - Pass / Warn / Fail semantic badges with actionable remediation guidance.
 *     - "Copy Sanitized Report" button + expandable sanitized Markdown preview.
 *
 *   Tab 2 — Encrypted Backup Vault (`.acfvault`, scrypt + AES-256-GCM):
 *     - Export card: masked passphrase + confirm passphrase, live 8+ char strength meter,
 *       optional note, Export `.acfvault` action, and structured export receipt.
 *     - Restore card: Pick & Inspect `.acfvault` header BEFORE decrypting (format version,
 *       createdAt, entry count, total bytes, appVersion, manifest entries), passphrase input,
 *       apply-config toggle, Restore action, and clear typed error guidance
 *       (`WRONG_PASSPHRASE_OR_TAMPERED`, `INVALID_FORMAT`, `CHECKSUM_MISMATCH`, etc.).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  FolderOpen,
  GitBranch,
  HardDrive,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
  Terminal,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type {
  LocalDoctorCheck,
  LocalDoctorCheckId,
  LocalDoctorCheckStatus,
  LocalDoctorOverallStatus,
  LocalDoctorReport,
} from '../../main/local-doctor';
import type {
  BackupVaultErrorCode,
  BackupVaultExportResult,
  BackupVaultHeaderView,
  BackupVaultImportResult,
  BackupVaultInspectResult,
} from '../electron-api';
import { getRendererLocale } from '../i18n';
import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogDescription,
  DialogTitle,
  Field,
  Input,
  Separator,
  SheetContent,
  StatusDot,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
  type StatusTone,
} from '../ui';

/* ============================================================================
 * 1. Types & Pure Helpers
 * ========================================================================== */

export const MIN_VAULT_PASSPHRASE_LENGTH = 8;

export type VaultAndDoctorTab = 'doctor' | 'vault';

export type PassphraseStrengthLevel = 'empty' | 'too_short' | 'weak' | 'fair' | 'strong';

export interface PassphraseStrengthResult {
  level: PassphraseStrengthLevel;
  score: 0 | 1 | 2 | 3 | 4;
  meetsMinLength: boolean;
  length: number;
  charClasses: number;
}

export interface DesktopVaultBridge {
  exportVault?: (input: {
    passphrase: string;
    localState?: Record<string, unknown>;
    entries?: Record<string, unknown>;
    note?: string;
  }) => Promise<BackupVaultExportResult>;
  inspectVault?: () => Promise<BackupVaultInspectResult>;
  importVault?: (input: {
    passphrase: string;
    selectionId?: string;
    applyConfig?: boolean;
  }) => Promise<BackupVaultImportResult>;
}

export interface DesktopVaultAndDoctorDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Active tab when the drawer opens (defaults to `'doctor'`). */
  defaultTab?: VaultAndDoctorTab;
  /** Optional explicit UI locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  /** Optional custom doctor runner (defaults to `window.electronAPI.runLocalDoctor`). */
  onRunDoctor?: () => Promise<LocalDoctorReport>;
  /** Optional pre-populated doctor report. */
  initialReport?: LocalDoctorReport | null;
  /**
   * Optional custom clipboard writer (defaults to `navigator.clipboard.writeText`).
   * Return `true` on success, `false` on failure, or `undefined` to fall through
   * to `navigator.clipboard.writeText`.
   */
  onCopyReport?: (markdown: string) => Promise<boolean | void> | boolean | void;
  /** Optional vault bridge override (defaults to `window.electronAPI.{exportVault,inspectVault,importVault}`). */
  vaultBridge?: DesktopVaultBridge;
  /** Optional callback after a successful vault import. */
  onVaultImported?: (result: Extract<BackupVaultImportResult, { ok: true }>) => void;
  className?: string;
}

interface ElectronApiDoctorExtension {
  runLocalDoctor?: () => Promise<
    | LocalDoctorReport
    | { ok: true; report: LocalDoctorReport }
    | { ok: false; error?: string }
  >;
}

interface ExportReceiptState {
  fileName: string;
  entryCount: number;
  createdAt: string;
  appVersion: string;
}

interface InspectedVaultState {
  selectionId: string;
  fileName: string;
  header: BackupVaultHeaderView;
}

interface ImportReceiptState {
  fileName: string;
  configApplied: boolean;
  reloadError?: string;
  restartDeferred?: boolean;
  note?: string;
}

interface TypedVaultErrorState {
  code: BackupVaultErrorCode | string;
  rawError: string;
}

/**
 * Evaluates backup passphrase strength with a hard 8-character minimum matching
 * `backup-vault.ts` (`MIN_PASSPHRASE_LENGTH = 8`).
 */
export function evaluatePassphraseStrength(passphrase: string): PassphraseStrengthResult {
  const length = passphrase.length;
  if (length === 0) {
    return { level: 'empty', score: 0, meetsMinLength: false, length: 0, charClasses: 0 };
  }

  let charClasses = 0;
  if (/[a-z]/.test(passphrase)) charClasses += 1;
  if (/[A-Z]/.test(passphrase)) charClasses += 1;
  if (/\d/.test(passphrase)) charClasses += 1;
  if (/[^A-Za-z0-9]/.test(passphrase)) charClasses += 1;

  if (length < MIN_VAULT_PASSPHRASE_LENGTH) {
    return { level: 'too_short', score: 1, meetsMinLength: false, length, charClasses };
  }

  if ((length >= 12 && charClasses >= 3) || (length >= 16 && charClasses >= 2)) {
    return { level: 'strong', score: 4, meetsMinLength: true, length, charClasses };
  }

  if (length >= 12 || (length >= 8 && charClasses >= 2)) {
    return { level: 'fair', score: 3, meetsMinLength: true, length, charClasses };
  }

  return { level: 'weak', score: 2, meetsMinLength: true, length, charClasses };
}

export function formatVaultBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const num = idx === 0 ? String(Math.round(value)) : value.toFixed(value >= 100 ? 0 : 1);
  return `${num} ${units[idx]}`;
}

export function formatIsoTimestamp(iso: string, locale: 'zh' | 'en'): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(parsed));
  } catch {
    return iso;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Accepts either a raw `LocalDoctorReport` or an IPC envelope
 * `{ ok: true, report: LocalDoctorReport }` and narrows safely without `any`.
 */
export function normalizeDoctorInvokeResult(raw: unknown): LocalDoctorReport | null {
  if (!isRecord(raw)) return null;
  const candidate = isRecord(raw.report) ? raw.report : raw;
  if (
    candidate.format === 'acf-local-doctor/1' &&
    Array.isArray(candidate.checks) &&
    typeof candidate.checkedAt === 'string' &&
    typeof candidate.summaryMarkdown === 'string'
  ) {
    return candidate as unknown as LocalDoctorReport;
  }
  return null;
}

export function describeVaultErrorCode(
  code: BackupVaultErrorCode | string,
  locale: 'zh' | 'en',
  fallbackError?: string,
): { title: string; remediation: string } {
  const zh = locale === 'zh';
  switch (code) {
    case 'WRONG_PASSPHRASE_OR_TAMPERED':
      return {
        title: zh ? '口令不正确或备份文件已被篡改' : 'Incorrect passphrase or tampered vault file',
        remediation: zh
          ? '请确认解密口令是否输入正确（区分大小写）；若确认口令无误，则该 .acfvault 文件可能在传输或存储过程中损坏。'
          : 'Double-check your passphrase (case-sensitive). If the passphrase is correct, the .acfvault file may have been corrupted or modified.',
      };
    case 'INVALID_FORMAT':
      return {
        title: zh ? '不是有效的 .acfvault 加密备份文件' : 'Invalid .acfvault backup format',
        remediation: zh
          ? '请选择由 AutoCodeFlow 桌面端导出的 acf-vault-backup/1 格式 .acfvault 文件。'
          : 'Select an encrypted .acfvault file exported by AutoCodeFlow Desktop (format acf-vault-backup/1).',
      };
    case 'CHECKSUM_MISMATCH':
      return {
        title: zh ? '备份条目 SHA-256 校验失败' : 'Vault entry SHA-256 checksum mismatch',
        remediation: zh
          ? '解密后的条目内容与清单摘要不一致，已中止恢复。请使用其他完好备份重试。'
          : 'Decrypted entry contents did not match the manifest digest. Restore aborted; retry with an intact backup.',
      };
    case 'WEAK_PASSPHRASE':
      return {
        title: zh ? '备份口令强度不足' : 'Backup passphrase is too short',
        remediation: zh
          ? '请使用至少 8 位字符的强口令（建议 12 位以上并混合大小写字母、数字与符号）。'
          : 'Use a passphrase of at least 8 characters (12+ with mixed letters, numbers, and symbols recommended).',
      };
    case 'FILE_TOO_LARGE':
      return {
        title: zh ? '备份文件超过 25 MiB 体积上限' : 'Backup file exceeds the 25 MiB safety limit',
        remediation: zh
          ? '为防止内存溢出，系统拒绝读取超过 25 MiB 的文件，请确认没有选错归档包。'
          : 'Files larger than 25 MiB are rejected to prevent memory exhaustion. Confirm you selected the right .acfvault file.',
      };
    case 'CONFIG_REJECTED':
      return {
        title: zh ? '备份中的配置未通过安全策略校验' : 'Restored configuration failed safety policy validation',
        remediation: zh
          ? '备份已解密，但配置中的控制面地址或路径不符合本机安全策略；可关闭“应用恢复配置”后仅核验备份内容。'
          : 'The vault decrypted, but its configuration failed local safety checks. Retry with "Apply restored config" off to inspect safely.',
      };
    default:
      return {
        title: zh ? '备份操作失败' : 'Backup vault operation failed',
        remediation:
          fallbackError && fallbackError.trim()
            ? fallbackError.trim()
            : zh
              ? '请稍后重试，或先运行“工作站诊断”检查本地工作目录权限。'
              : 'Retry the operation or run Workstation Doctor to verify local directory permissions.',
      };
  }
}

/* ============================================================================
 * 2. Bilingual Copy Dictionary (Self-Contained, i18n-Guard Clean)
 * ========================================================================== */

const DRAWER_COPY = {
  zh: {
    title: '工作站诊断与加密备份',
    subtitle: '本机 7 维环境自检（脱敏可发工单）与 scrypt + AES-256-GCM 便携配置保险箱',
    closeAria: '关闭抽屉',
    tabDoctor: '工作站诊断',
    tabVault: '加密备份保险箱',
    // Doctor tab
    doctorRunBtn: '运行诊断',
    doctorRunningBtn: '正在检查…',
    doctorCopyBtn: '复制脱敏报告',
    doctorCopiedBtn: '已复制脱敏报告',
    doctorCopyFailed: '无法写入剪贴板，请展开下方脱敏报告手动复制。',
    doctorUnavailable: '当前宿主环境未挂载本地诊断通道（diagnostics:local-doctor）。请更新或重启桌面端后再试。',
    doctorEmptyTitle: '一键检查本地工作站就绪状态',
    doctorEmptyDesc:
      '快速探测 Node.js、Python / uv、Git CLI、工作目录可写性与磁盘余量、沙箱就绪度、控制面配置及执行器健康态。所有凭据、Token 与用户名均自动脱敏。',
    doctorStatusHealthy: '健康',
    doctorStatusDegraded: '存在告警',
    doctorStatusUnhealthy: '存在异常',
    doctorStatusIdle: '未检测',
    doctorCheckPass: '通过',
    doctorCheckWarn: '告警',
    doctorCheckFail: '失败',
    doctorCheckedAt: (ts: string) => `检测时间：${ts}`,
    doctorCounts: (pass: number, warn: number, fail: number) =>
      `${pass} 通过 · ${warn} 告警 · ${fail} 失败`,
    doctorRemediationLabel: '修复建议',
    doctorPreviewSummary: '查看脱敏 Markdown 报告原文（确认无敏感凭据）',
    doctorPrivacyNote: '安全承诺：全部检查仅在本地执行，令牌、密码与本机用户路径已脱敏。',
    doctorCheckNames: {
      node_runtime: 'Node.js 运行时',
      python_runtime: 'Python / uv 环境',
      git_cli: 'Git 命令行',
      work_dir: '工作目录与磁盘空间',
      sandbox_readiness: '沙箱隔离就绪度',
      control_plane_config: '控制面配置与凭据态',
      executor_health: '执行器健康与负载',
    } as Record<LocalDoctorCheckId, string>,
    // Vault tab
    vaultSecurityBanner:
      '采用 scrypt 密钥派生 + AES-256-GCM 认证加密与条目级 SHA-256 校验。口令仅留存内存，不写日志、不上传。',
    vaultBridgeUnavailable: '当前运行环境未暴露加密备份 IPC 通道（exportVault / inspectVault / importVault）。',
    exportTitle: '导出加密备份（.acfvault）',
    exportDesc: '打包当前工作站脱敏配置与元数据为便携加密文件，可用于跨设备迁移或灾难恢复。',
    exportPassphraseLabel: '加密口令',
    exportPassphrasePlaceholder: '至少 8 位字符（建议 12 位以上混合字符）',
    exportConfirmLabel: '确认加密口令',
    exportConfirmPlaceholder: '再次输入相同口令',
    exportMismatchError: '两次输入的口令不一致。',
    exportNoteLabel: '备份备注（可选）',
    exportNotePlaceholder: '例如：换机前快照 / 生产环境工作站备份',
    exportNoteHint: '最多 500 字，保存在加密载荷元数据中。',
    exportBtn: '导出 .acfvault',
    exportBusyBtn: '正在加密导出…',
    exportCanceled: '已取消导出备份文件。',
    exportReceiptTitle: '加密备份导出成功',
    exportReceiptFile: '文件名',
    exportReceiptEntries: '条目数',
    exportReceiptTime: '创建时间',
    exportReceiptVersion: '应用版本',
    exportReceiptTip: '请妥善离线保管加密口令；遗忘口令将无法解密恢复该备份。',
    strengthLabel: '口令强度',
    strengthLevels: {
      empty: '未输入',
      too_short: '过短（至少 8 位）',
      weak: '较弱',
      fair: '中等',
      strong: '强',
    } as Record<PassphraseStrengthLevel, string>,
    strengthMinRule: (len: number) => `长度 ${len} / ≥ 8 字符`,
    toggleShowPassphrase: '显示口令',
    toggleHidePassphrase: '隐藏口令',
    restoreTitle: '检视并恢复加密备份',
    restoreDesc: '先免解密预览 .acfvault 文件头（格式版本、时间、条目数、应用版本），核对无误后再输入口令恢复。',
    inspectBtn: '选择并检视 .acfvault',
    inspectBusyBtn: '正在读取文件头…',
    inspectClearBtn: '清除选择',
    inspectPreviewTitle: '已检视备份头信息（尚未解密）',
    inspectFormat: '格式版本',
    inspectCreatedAt: '创建时间',
    inspectEntryCount: '条目数量',
    inspectAppVersion: '导出应用版本',
    inspectPlaintextBytes: '明文总大小',
    inspectCrypto: '加密套件',
    inspectEntriesHeading: '包含条目清单',
    restorePassphraseLabel: '解密口令',
    restorePassphrasePlaceholder: '输入导出该备份时设置的口令',
    restoreApplyConfigLabel: '恢复并应用桌面端配置',
    restoreApplyConfigHint: '关闭时仅校验并解包备份，不覆盖当前本机配置。',
    restoreBtn: '解密并恢复备份',
    restoreBusyBtn: '正在解密恢复…',
    restorePickDirectHint: '也可不先检视，直接点击恢复并在系统弹窗中选择 .acfvault 文件。',
    restoreCanceled: '已取消恢复备份。',
    restoreReceiptTitle: '备份恢复完成',
    restoreConfigAppliedYes: '配置已应用到本地',
    restoreConfigAppliedNo: '仅完成解密校验（未改写本机配置）',
    restoreRestartDeferred: '提示：部分核心配置变更将在下次重启执行器后生效。',
    restoreReloadWarn: (err: string) => `配置已保存，但热重载执行器时出现提示：${err}`,
    restoreNoteLabel: '备份备注',
    errorCodeLabel: '错误码',
  },
  en: {
    title: 'Workstation Doctor & Encrypted Vault',
    subtitle: '7-point local environment diagnostics (sanitized) & scrypt + AES-256-GCM portable backup vault',
    closeAria: 'Close drawer',
    tabDoctor: 'Workstation Doctor',
    tabVault: 'Encrypted Backup Vault',
    // Doctor tab
    doctorRunBtn: 'Run Diagnostics',
    doctorRunningBtn: 'Running checks…',
    doctorCopyBtn: 'Copy Sanitized Report',
    doctorCopiedBtn: 'Copied Sanitized Report',
    doctorCopyFailed: 'Clipboard write failed. Expand the sanitized report below to copy manually.',
    doctorUnavailable: 'Local doctor IPC bridge (diagnostics:local-doctor) is unavailable in this host build.',
    doctorEmptyTitle: 'Verify local workstation readiness in one click',
    doctorEmptyDesc:
      'Runs fast, bounded probes across Node.js, Python / uv, Git CLI, work directory permissions & disk space, sandbox readiness, Control Plane config, and executor health. All tokens and user paths are automatically redacted.',
    doctorStatusHealthy: 'Healthy',
    doctorStatusDegraded: 'Degraded',
    doctorStatusUnhealthy: 'Unhealthy',
    doctorStatusIdle: 'Not run',
    doctorCheckPass: 'PASS',
    doctorCheckWarn: 'WARN',
    doctorCheckFail: 'FAIL',
    doctorCheckedAt: (ts: string) => `Checked: ${ts}`,
    doctorCounts: (pass: number, warn: number, fail: number) =>
      `${pass} pass · ${warn} warn · ${fail} fail`,
    doctorRemediationLabel: 'Remediation',
    doctorPreviewSummary: 'Inspect sanitized Markdown report (verify zero secrets)',
    doctorPrivacyNote: 'Privacy guarantee: all checks run locally; tokens, secrets, and OS usernames are redacted.',
    doctorCheckNames: {
      node_runtime: 'Node.js Runtime',
      python_runtime: 'Python / uv Runtime',
      git_cli: 'Git CLI',
      work_dir: 'Work Directory & Disk Space',
      sandbox_readiness: 'Sandbox Readiness',
      control_plane_config: 'Control Plane Configuration',
      executor_health: 'Executor Health',
    } as Record<LocalDoctorCheckId, string>,
    // Vault tab
    vaultSecurityBanner:
      'Protected with scrypt KDF + AES-256-GCM authenticated encryption and per-entry SHA-256 checksums. Passphrases stay in memory only and are never logged.',
    vaultBridgeUnavailable: 'Encrypted backup vault IPC methods (exportVault / inspectVault / importVault) are unavailable.',
    exportTitle: 'Export Encrypted Backup (.acfvault)',
    exportDesc: 'Bundle workstation configuration and metadata into a portable encrypted vault for migration or recovery.',
    exportPassphraseLabel: 'Encryption Passphrase',
    exportPassphrasePlaceholder: 'Minimum 8 characters (12+ mixed characters recommended)',
    exportConfirmLabel: 'Confirm Passphrase',
    exportConfirmPlaceholder: 'Re-enter passphrase to confirm',
    exportMismatchError: 'Passphrases do not match.',
    exportNoteLabel: 'Backup Note (optional)',
    exportNotePlaceholder: 'e.g. Pre-migration snapshot / Work laptop',
    exportNoteHint: 'Up to 500 characters, stored inside the encrypted payload metadata.',
    exportBtn: 'Export .acfvault',
    exportBusyBtn: 'Encrypting & Exporting…',
    exportCanceled: 'Backup export was canceled.',
    exportReceiptTitle: 'Encrypted Vault Exported',
    exportReceiptFile: 'File',
    exportReceiptEntries: 'Entries',
    exportReceiptTime: 'Created At',
    exportReceiptVersion: 'App Version',
    exportReceiptTip: 'Store this passphrase safely offline — forgotten passphrases cannot be recovered.',
    strengthLabel: 'Passphrase strength',
    strengthLevels: {
      empty: 'Not set',
      too_short: 'Too short (min 8 chars)',
      weak: 'Weak',
      fair: 'Fair',
      strong: 'Strong',
    } as Record<PassphraseStrengthLevel, string>,
    strengthMinRule: (len: number) => `${len} / ≥ 8 chars`,
    toggleShowPassphrase: 'Show passphrase',
    toggleHidePassphrase: 'Hide passphrase',
    restoreTitle: 'Inspect & Restore Encrypted Backup',
    restoreDesc: 'Inspect the unencrypted .acfvault header (format version, timestamp, entry count, app version) before decrypting.',
    inspectBtn: 'Pick & Inspect .acfvault',
    inspectBusyBtn: 'Inspecting header…',
    inspectClearBtn: 'Clear selection',
    inspectPreviewTitle: 'Inspected Vault Header (Not Decrypted Yet)',
    inspectFormat: 'Format Version',
    inspectCreatedAt: 'Created At',
    inspectEntryCount: 'Entry Count',
    inspectAppVersion: 'App Version',
    inspectPlaintextBytes: 'Plaintext Size',
    inspectCrypto: 'Cipher Suite',
    inspectEntriesHeading: 'Entry Manifest',
    restorePassphraseLabel: 'Decryption Passphrase',
    restorePassphrasePlaceholder: 'Enter the passphrase used when exporting this vault',
    restoreApplyConfigLabel: 'Apply restored desktop configuration',
    restoreApplyConfigHint: 'Turn off to verify and decrypt the vault without overwriting current local config.',
    restoreBtn: 'Restore Backup',
    restoreBusyBtn: 'Decrypting & Restoring…',
    restorePickDirectHint: 'You can also restore directly without inspecting first to pick a .acfvault file.',
    restoreCanceled: 'Backup restore was canceled.',
    restoreReceiptTitle: 'Backup Restored Successfully',
    restoreConfigAppliedYes: 'Configuration applied locally',
    restoreConfigAppliedNo: 'Decrypted & verified (local config left unchanged)',
    restoreRestartDeferred: 'Note: Some core setting changes will take effect the next time the executor restarts.',
    restoreReloadWarn: (err: string) => `Config saved, but executor hot-reload reported: ${err}`,
    restoreNoteLabel: 'Backup Note',
    errorCodeLabel: 'Code',
  },
};

/* ============================================================================
 * 3. Visual Mapping Helpers (Semantic Tokens Only)
 * ========================================================================== */

function statusToTone(status: LocalDoctorCheckStatus): StatusTone {
  if (status === 'pass') return 'success';
  if (status === 'warn') return 'warning';
  return 'danger';
}

function overallToTone(status: LocalDoctorOverallStatus): StatusTone {
  if (status === 'healthy') return 'success';
  if (status === 'degraded') return 'warning';
  return 'danger';
}

function CheckDimensionIcon({ id }: { id: LocalDoctorCheckId }): React.JSX.Element {
  const iconClass = 'size-4 shrink-0 text-fg-secondary';
  switch (id) {
    case 'node_runtime':
      return <Cpu className={iconClass} aria-hidden="true" />;
    case 'python_runtime':
      return <Terminal className={iconClass} aria-hidden="true" />;
    case 'git_cli':
      return <GitBranch className={iconClass} aria-hidden="true" />;
    case 'work_dir':
      return <HardDrive className={iconClass} aria-hidden="true" />;
    case 'sandbox_readiness':
      return <ShieldCheck className={iconClass} aria-hidden="true" />;
    case 'control_plane_config':
      return <Server className={iconClass} aria-hidden="true" />;
    case 'executor_health':
      return <Activity className={iconClass} aria-hidden="true" />;
  }
}

function CheckStatusIcon({ status }: { status: LocalDoctorCheckStatus }): React.JSX.Element {
  if (status === 'pass') {
    return <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />;
  }
  if (status === 'warn') {
    return <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />;
  }
  return <XCircle className="size-3.5 shrink-0 text-danger" aria-hidden="true" />;
}

function strengthSegmentClass(active: boolean, level: PassphraseStrengthLevel): string {
  if (!active) return 'bg-muted';
  if (level === 'too_short') return 'bg-danger';
  if (level === 'weak') return 'bg-warning';
  if (level === 'fair') return 'bg-info';
  return 'bg-success';
}

function strengthTextClass(level: PassphraseStrengthLevel): string {
  if (level === 'empty') return 'text-fg-muted';
  if (level === 'too_short') return 'text-danger';
  if (level === 'weak') return 'text-warning';
  if (level === 'fair') return 'text-info';
  return 'text-success';
}

export async function copySanitizedDoctorReport(
  markdown: string,
  options: {
    onCopyReport?: (markdown: string) => Promise<boolean | void> | boolean | void;
    clipboardWriteText?: (text: string) => Promise<void> | void;
  } = {},
): Promise<boolean> {
  if (!markdown) return false;
  try {
    let handled = false;
    if (options.onCopyReport) {
      const res = await options.onCopyReport(markdown);
      if (res === false) return false;
      if (res === true) handled = true;
      // `res === undefined` is treated as unhandled -> fall through to navigator.clipboard.
    }
    if (!handled) {
      const writeText =
        options.clipboardWriteText ??
        (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function'
          ? (text: string) => navigator.clipboard.writeText(text)
          : undefined);
      if (typeof writeText !== 'function') return false;
      await writeText(markdown);
    }
    return true;
  } catch {
    return false;
  }
}

/* ============================================================================
 * 4. Component Implementation
 * ========================================================================== */

export function DesktopVaultAndDoctorDrawer({
  open,
  onOpenChange,
  defaultTab = 'doctor',
  locale,
  onRunDoctor,
  initialReport = null,
  onCopyReport,
  vaultBridge,
  onVaultImported,
  className,
}: DesktopVaultAndDoctorDrawerProps): React.JSX.Element {
  const effectiveLocale: 'zh' | 'en' = locale ?? getRendererLocale();
  const copy = DRAWER_COPY[effectiveLocale];

  const [activeTab, setActiveTab] = useState<VaultAndDoctorTab>(defaultTab);

  // ── Doctor State ──
  const [doctorReport, setDoctorReport] = useState<LocalDoctorReport | null>(initialReport);
  const [doctorRunning, setDoctorRunning] = useState(false);
  const [doctorError, setDoctorError] = useState<string | null>(null);
  const [copiedState, setCopiedState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Vault Export State ──
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportConfirm, setExportConfirm] = useState('');
  const [exportNote, setExportNote] = useState('');
  const [showExportPassphrase, setShowExportPassphrase] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportReceipt, setExportReceipt] = useState<ExportReceiptState | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<TypedVaultErrorState | null>(null);

  // ── Vault Inspect & Restore State ──
  const [inspecting, setInspecting] = useState(false);
  const [inspected, setInspected] = useState<InspectedVaultState | null>(null);
  const [inspectError, setInspectError] = useState<TypedVaultErrorState | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [showRestorePassphrase, setShowRestorePassphrase] = useState(false);
  const [applyConfig, setApplyConfig] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importReceipt, setImportReceipt] = useState<ImportReceiptState | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [importError, setImportError] = useState<TypedVaultErrorState | null>(null);

  // Sync defaultTab when reopening; scrub passphrases from memory when closing.
  useEffect(() => {
    if (open) {
      setActiveTab(defaultTab);
    } else {
      setExportPassphrase('');
      setExportConfirm('');
      setRestorePassphrase('');
      setShowExportPassphrase(false);
      setShowRestorePassphrase(false);
    }
  }, [open, defaultTab]);

  useEffect(() => {
    if (initialReport) {
      setDoctorReport(initialReport);
    }
  }, [initialReport]);

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current) {
        clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const resolvedVaultBridge = useMemo<DesktopVaultBridge>(() => {
    if (vaultBridge) return vaultBridge;
    const api = typeof window === 'undefined' ? undefined : window.electronAPI;
    return {
      exportVault: api?.exportVault,
      inspectVault: api?.inspectVault,
      importVault: api?.importVault,
    };
  }, [vaultBridge]);

  const vaultBridgeAvailable = Boolean(
    resolvedVaultBridge.exportVault ||
      resolvedVaultBridge.inspectVault ||
      resolvedVaultBridge.importVault,
  );

  const strength = useMemo(
    () => evaluatePassphraseStrength(exportPassphrase),
    [exportPassphrase],
  );
  const confirmMismatch =
    exportConfirm.length > 0 && exportPassphrase !== exportConfirm;
  const canSubmitExport =
    !exporting &&
    strength.meetsMinLength &&
    exportConfirm === exportPassphrase &&
    typeof resolvedVaultBridge.exportVault === 'function';

  // ── Doctor Handlers ──
  const handleRunDiagnostics = useCallback(async (): Promise<void> => {
    setDoctorRunning(true);
    setDoctorError(null);
    setCopiedState('idle');
    try {
      if (onRunDoctor) {
        const result = await onRunDoctor();
        setDoctorReport(result);
        return;
      }

      const api = typeof window === 'undefined'
        ? undefined
        : (window.electronAPI as (typeof window.electronAPI & ElectronApiDoctorExtension) | undefined);

      if (typeof api?.runLocalDoctor !== 'function') {
        setDoctorError(copy.doctorUnavailable);
        return;
      }

      const raw: unknown = await api.runLocalDoctor();
      const parsed = normalizeDoctorInvokeResult(raw);
      if (parsed) {
        setDoctorReport(parsed);
        return;
      }

      const errMsg =
        isRecord(raw) && typeof raw.error === 'string' && raw.error.trim()
          ? raw.error.trim()
          : copy.doctorUnavailable;
      setDoctorError(errMsg);
    } catch (err: unknown) {
      setDoctorError(err instanceof Error ? err.message : String(err));
    } finally {
      setDoctorRunning(false);
    }
  }, [copy.doctorUnavailable, onRunDoctor]);

  const handleCopySanitizedReport = useCallback(async (): Promise<void> => {
    if (!doctorReport?.summaryMarkdown) return;
    if (copyResetTimerRef.current) {
      clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }

    const ok = await copySanitizedDoctorReport(doctorReport.summaryMarkdown, { onCopyReport });
    if (!ok) {
      setCopiedState('failed');
      return;
    }
    setCopiedState('copied');
    copyResetTimerRef.current = setTimeout(() => {
      setCopiedState('idle');
    }, 2400);
  }, [doctorReport, onCopyReport]);

  // ── Vault Handlers ──
  const handleExportVault = useCallback(
    async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      if (!canSubmitExport || typeof resolvedVaultBridge.exportVault !== 'function') return;

      setExporting(true);
      setExportError(null);
      setExportNotice(null);
      setExportReceipt(null);
      try {
        const trimmedNote = exportNote.trim();
        const res = await resolvedVaultBridge.exportVault({
          passphrase: exportPassphrase,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        });

        if (res.ok) {
          setExportReceipt({
            fileName: res.fileName,
            entryCount: res.entryCount,
            createdAt: res.createdAt,
            appVersion: res.appVersion,
          });
          // Scrub passphrases immediately from React state after successful export.
          setExportPassphrase('');
          setExportConfirm('');
          setShowExportPassphrase(false);
          return;
        }

        if ('canceled' in res && res.canceled) {
          setExportNotice(copy.exportCanceled);
          return;
        }

        if ('code' in res) {
          setExportError({ code: res.code, rawError: res.error });
        }
      } catch (err: unknown) {
        setExportError({
          code: 'INTERNAL_ERROR',
          rawError: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setExporting(false);
      }
    },
    [canSubmitExport, copy.exportCanceled, exportNote, exportPassphrase, resolvedVaultBridge],
  );

  const handleInspectVault = useCallback(async (): Promise<void> => {
    if (typeof resolvedVaultBridge.inspectVault !== 'function') {
      setInspectError({ code: 'INTERNAL_ERROR', rawError: copy.vaultBridgeUnavailable });
      return;
    }

    setInspecting(true);
    setInspectError(null);
    setImportError(null);
    setImportNotice(null);
    setImportReceipt(null);
    try {
      const res = await resolvedVaultBridge.inspectVault();
      if (res.ok) {
        setInspected({
          selectionId: res.selectionId,
          fileName: res.fileName,
          header: res.header,
        });
        return;
      }

      if ('canceled' in res && res.canceled) {
        return;
      }

      if ('code' in res) {
        setInspectError({ code: res.code, rawError: res.error });
      }
    } catch (err: unknown) {
      setInspectError({
        code: 'INTERNAL_ERROR',
        rawError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInspecting(false);
    }
  }, [copy.vaultBridgeUnavailable, resolvedVaultBridge]);

  const handleImportVault = useCallback(
    async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      if (importing || !restorePassphrase || typeof resolvedVaultBridge.importVault !== 'function') {
        return;
      }

      setImporting(true);
      setImportError(null);
      setImportNotice(null);
      setImportReceipt(null);
      try {
        const res = await resolvedVaultBridge.importVault({
          passphrase: restorePassphrase,
          ...(inspected ? { selectionId: inspected.selectionId } : {}),
          applyConfig,
        });

        if (res.ok) {
          const noteValue =
            res.metadata && typeof res.metadata.note === 'string' && res.metadata.note.trim()
              ? res.metadata.note.trim()
              : undefined;
          setImportReceipt({
            fileName: res.fileName,
            configApplied: res.configApplied,
            reloadError: res.reloadError,
            restartDeferred: res.restartDeferred,
            note: noteValue,
          });
          // Scrub passphrase immediately after successful restore.
          setRestorePassphrase('');
          setShowRestorePassphrase(false);
          onVaultImported?.(res);
          return;
        }

        if ('canceled' in res && res.canceled) {
          setImportNotice(copy.restoreCanceled);
          return;
        }

        if ('code' in res) {
          setImportError({ code: res.code, rawError: res.error });
        }
      } catch (err: unknown) {
        setImportError({
          code: 'INTERNAL_ERROR',
          rawError: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setImporting(false);
      }
    },
    [
      applyConfig,
      copy.restoreCanceled,
      importing,
      inspected,
      onVaultImported,
      resolvedVaultBridge,
      restorePassphrase,
    ],
  );

  const overallBadgeLabel = doctorReport
    ? doctorReport.overallStatus === 'healthy'
      ? copy.doctorStatusHealthy
      : doctorReport.overallStatus === 'degraded'
        ? copy.doctorStatusDegraded
        : copy.doctorStatusUnhealthy
    : copy.doctorStatusIdle;

  const overallTone: StatusTone = doctorReport
    ? overallToTone(doctorReport.overallStatus)
    : 'neutral';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="vault-doctor-drawer"
        className={cn(
          'max-w-2xl border-l border-border-default bg-elevated p-0 text-fg-primary shadow-lg',
          className,
        )}
      >
        {/* ── Drawer Header ── */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle bg-header px-5 py-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Stethoscope className="size-4 shrink-0 text-accent" aria-hidden="true" />
              <DialogTitle className="text-ui-lg font-semibold text-fg-primary">
                {copy.title}
              </DialogTitle>
              <Badge
                tone={overallTone}
                size="sm"
                data-testid="doctor-overall-badge"
              >
                <StatusDot tone={overallTone} />
                <span>{overallBadgeLabel}</span>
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
            data-testid="vault-doctor-close-btn"
            onClick={() => onOpenChange(false)}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* ── Dual-Tab Navigation & Scrollable Body ── */}
        <Tabs
          value={activeTab}
          onValueChange={(val) => {
            if (val === 'doctor' || val === 'vault') setActiveTab(val);
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="shrink-0 border-b border-border-subtle bg-surface px-5 py-2.5">
            <TabsList className="w-full justify-start" data-testid="vault-doctor-tabs">
              <TabsTrigger
                value="doctor"
                data-testid="vault-doctor-tab-doctor"
                className="flex-1 sm:flex-none"
              >
                <Stethoscope className="size-3.5" aria-hidden="true" />
                <span>{copy.tabDoctor}</span>
              </TabsTrigger>
              <TabsTrigger
                value="vault"
                data-testid="vault-doctor-tab-vault"
                className="flex-1 sm:flex-none"
              >
                <Lock className="size-3.5" aria-hidden="true" />
                <span>{copy.tabVault}</span>
              </TabsTrigger>
            </TabsList>
          </div>

          {/* ================================================================
           * TAB 1: WORKSTATION DOCTOR
           * ============================================================== */}
          <TabsContent
            value="doctor"
            data-testid="doctor-tab-panel"
            className="min-h-0 flex-1 overflow-y-auto px-5 py-4 focus:outline-none"
          >
            <div className="space-y-4">
              {/* Action Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border-subtle bg-surface px-3.5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={doctorRunning}
                    data-testid="doctor-run-btn"
                    onClick={() => void handleRunDiagnostics()}
                  >
                    {!doctorRunning ? (
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                    ) : null}
                    <span>{doctorRunning ? copy.doctorRunningBtn : copy.doctorRunBtn}</span>
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={!doctorReport || doctorRunning}
                    data-testid="doctor-copy-btn"
                    onClick={() => void handleCopySanitizedReport()}
                  >
                    {copiedState === 'copied' ? (
                      <Check className="size-3.5 text-success" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {copiedState === 'copied' ? copy.doctorCopiedBtn : copy.doctorCopyBtn}
                    </span>
                  </Button>
                </div>

                {doctorReport ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-ui-xs text-fg-muted tabular-nums">
                    <Badge tone="success" size="sm">
                      {copy.doctorCheckPass} {doctorReport.counts.pass}
                    </Badge>
                    <Badge tone="warning" size="sm">
                      {copy.doctorCheckWarn} {doctorReport.counts.warn}
                    </Badge>
                    <Badge tone="danger" size="sm">
                      {copy.doctorCheckFail} {doctorReport.counts.fail}
                    </Badge>
                  </div>
                ) : null}
              </div>

              {/* Error / Clipboard Banners */}
              {doctorError ? (
                <div
                  role="alert"
                  data-testid="doctor-error-banner"
                  className="flex items-start gap-2 rounded-card border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-ui-xs text-danger"
                >
                  <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{doctorError}</span>
                </div>
              ) : null}

              {copiedState === 'failed' ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-start gap-2 rounded-card border border-warning/30 bg-warning-soft px-3.5 py-2 text-ui-xs text-warning"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>{copy.doctorCopyFailed}</span>
                </div>
              ) : null}

              {/* Empty State vs Checks List */}
              {!doctorReport ? (
                <Card
                  data-testid="doctor-empty-state"
                  className="flex flex-col items-center justify-center gap-3 px-5 py-8 text-center"
                >
                  <div className="flex size-10 items-center justify-center rounded-full bg-accent-soft text-accent">
                    <Stethoscope className="size-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-ui-sm font-semibold text-fg-primary">
                      {copy.doctorEmptyTitle}
                    </p>
                    <p className="mx-auto max-w-md text-ui-xs leading-relaxed text-fg-muted">
                      {copy.doctorEmptyDesc}
                    </p>
                  </div>
                </Card>
              ) : (
                <div className="space-y-3" data-testid="doctor-report-body">
                  {/* Metadata Line */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-fg-muted">
                    <span>
                      {copy.doctorCheckedAt(
                        formatIsoTimestamp(doctorReport.checkedAt, effectiveLocale),
                      )}
                    </span>
                    <span className="font-mono">
                      {doctorReport.platform} ({doctorReport.arch})
                      {doctorReport.appVersion ? ` · v${doctorReport.appVersion}` : ''}
                    </span>
                  </div>

                  {/* 7 Check Cards */}
                  <div className="space-y-2.5" data-testid="doctor-checks-list">
                    {doctorReport.checks.map((item: LocalDoctorCheck) => {
                      const tone = statusToTone(item.status);
                      const statusLabel =
                        item.status === 'pass'
                          ? copy.doctorCheckPass
                          : item.status === 'warn'
                            ? copy.doctorCheckWarn
                            : copy.doctorCheckFail;
                      const localizedLabel =
                        copy.doctorCheckNames[item.id] ?? item.label;

                      return (
                        <Card
                          key={item.id}
                          data-testid={`doctor-check-${item.id}`}
                          className="space-y-2 bg-card p-3.5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <CheckDimensionIcon id={item.id} />
                              <span className="text-ui-sm font-semibold text-fg-primary">
                                {localizedLabel}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              <span className="font-mono text-ui-xs text-fg-subtle tabular-nums">
                                {item.durationMs}ms
                              </span>
                              <Badge
                                tone={tone}
                                size="sm"
                                data-testid={`doctor-check-badge-${item.id}`}
                              >
                                <CheckStatusIcon status={item.status} />
                                <span>{statusLabel}</span>
                              </Badge>
                            </div>
                          </div>

                          <p className="text-ui-xs leading-relaxed text-fg-primary">
                            {item.summary}
                          </p>

                          {item.detail ? (
                            <p className="break-words rounded-sm bg-subtle/70 px-2.5 py-1.5 font-mono text-ui-xs text-fg-secondary">
                              {item.detail}
                            </p>
                          ) : null}

                          {item.remediation ? (
                            <div
                              data-testid={`doctor-check-remediation-${item.id}`}
                              className={cn(
                                'flex items-start gap-2 rounded-sm border px-2.5 py-2 text-ui-xs leading-relaxed',
                                item.status === 'fail'
                                  ? 'border-danger/30 bg-danger-soft text-danger'
                                  : item.status === 'warn'
                                    ? 'border-warning/30 bg-warning-soft text-warning'
                                    : 'border-border-subtle bg-subtle/60 text-fg-secondary',
                              )}
                            >
                              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                              <div>
                                <span className="font-semibold">
                                  {copy.doctorRemediationLabel}:{' '}
                                </span>
                                <span>{item.remediation}</span>
                              </div>
                            </div>
                          ) : null}
                        </Card>
                      );
                    })}
                  </div>

                  {/* Sanitized Report Preview */}
                  <details className="rounded-card border border-border-subtle bg-surface px-3.5 py-2.5">
                    <summary className="cursor-pointer select-none text-ui-xs font-medium text-fg-secondary hover:text-fg-primary">
                      {copy.doctorPreviewSummary}
                    </summary>
                    <pre
                      data-testid="doctor-sanitized-markdown"
                      className="mt-2.5 max-h-60 overflow-auto rounded-sm border border-border-subtle bg-elevated p-3 font-mono text-ui-xs leading-relaxed text-fg-secondary whitespace-pre-wrap break-words"
                    >
                      {doctorReport.summaryMarkdown}
                    </pre>
                  </details>
                </div>
              )}

              <p className="flex items-center gap-1.5 text-ui-xs text-fg-muted">
                <ShieldCheck className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                <span>{copy.doctorPrivacyNote}</span>
              </p>
            </div>
          </TabsContent>

          {/* ================================================================
           * TAB 2: ENCRYPTED BACKUP VAULT
           * ============================================================== */}
          <TabsContent
            value="vault"
            data-testid="vault-tab-panel"
            className="min-h-0 flex-1 overflow-y-auto px-5 py-4 focus:outline-none"
          >
            <div className="space-y-4">
              {/* Security Banner */}
              <div className="flex items-start gap-2 rounded-card border border-border-subtle bg-accent-soft px-3.5 py-2.5 text-ui-xs leading-relaxed text-fg-primary">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
                <span>{copy.vaultSecurityBanner}</span>
              </div>

              {!vaultBridgeAvailable ? (
                <div
                  role="alert"
                  data-testid="vault-bridge-unavailable"
                  className="flex items-start gap-2 rounded-card border border-warning/30 bg-warning-soft px-3.5 py-2.5 text-ui-xs text-warning"
                >
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{copy.vaultBridgeUnavailable}</span>
                </div>
              ) : null}

              {/* ── Export Encrypted Backup Card ── */}
              <Card
                data-testid="vault-export-card"
                className="space-y-3.5 bg-card p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Download className="size-4 shrink-0 text-accent" aria-hidden="true" />
                    <h3 className="text-ui-sm font-semibold text-fg-primary">
                      {copy.exportTitle}
                    </h3>
                  </div>
                  <p className="text-ui-xs leading-relaxed text-fg-muted">
                    {copy.exportDesc}
                  </p>
                </div>

                <form onSubmit={(e) => void handleExportVault(e)} className="space-y-3">
                  <Field
                    label={copy.exportPassphraseLabel}
                    htmlFor="vault-export-passphrase"
                    required
                  >
                    <div className="relative flex items-center gap-1.5">
                      <Input
                        id="vault-export-passphrase"
                        type={showExportPassphrase ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={exportPassphrase}
                        onChange={(e) => {
                          setExportPassphrase(e.target.value);
                          setExportError(null);
                          setExportNotice(null);
                        }}
                        placeholder={copy.exportPassphrasePlaceholder}
                        invalid={strength.level === 'too_short'}
                        data-testid="vault-export-passphrase"
                        className="pr-9"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={
                          showExportPassphrase
                            ? copy.toggleHidePassphrase
                            : copy.toggleShowPassphrase
                        }
                        data-testid="vault-export-toggle-visibility"
                        onClick={() => setShowExportPassphrase((prev) => !prev)}
                        className="absolute right-1"
                      >
                        {showExportPassphrase ? (
                          <EyeOff className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Eye className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                    </div>

                    {/* Live Strength Meter */}
                    <div
                      data-testid="vault-passphrase-strength"
                      data-strength-level={strength.level}
                      className="mt-1.5 space-y-1"
                    >
                      <div className="grid grid-cols-4 gap-1" aria-hidden="true">
                        {[1, 2, 3, 4].map((seg) => (
                          <div
                            key={seg}
                            className={cn(
                              'h-1.5 rounded-full transition-colors duration-fast motion-reduce:transition-none',
                              strengthSegmentClass(strength.score >= seg, strength.level),
                            )}
                          />
                        ))}
                      </div>
                      <div className="flex items-center justify-between text-ui-xs">
                        <span className={cn('font-medium', strengthTextClass(strength.level))}>
                          {copy.strengthLabel}: {copy.strengthLevels[strength.level]}
                        </span>
                        <span className="font-mono text-fg-muted tabular-nums">
                          {copy.strengthMinRule(strength.length)}
                        </span>
                      </div>
                    </div>
                  </Field>

                  <Field
                    label={copy.exportConfirmLabel}
                    htmlFor="vault-export-confirm"
                    error={confirmMismatch ? copy.exportMismatchError : undefined}
                    required
                  >
                    <Input
                      id="vault-export-confirm"
                      type={showExportPassphrase ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={exportConfirm}
                      onChange={(e) => {
                        setExportConfirm(e.target.value);
                        setExportError(null);
                      }}
                      placeholder={copy.exportConfirmPlaceholder}
                      invalid={confirmMismatch}
                      data-testid="vault-export-confirm"
                    />
                  </Field>

                  <Field
                    label={copy.exportNoteLabel}
                    htmlFor="vault-export-note"
                    hint={copy.exportNoteHint}
                  >
                    <Input
                      id="vault-export-note"
                      type="text"
                      maxLength={500}
                      value={exportNote}
                      onChange={(e) => setExportNote(e.target.value)}
                      placeholder={copy.exportNotePlaceholder}
                      data-testid="vault-export-note"
                    />
                  </Field>

                  <div className="flex items-center justify-end pt-1">
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={exporting}
                      disabled={!canSubmitExport}
                      data-testid="vault-export-btn"
                    >
                      {!exporting ? <Lock className="size-3.5" aria-hidden="true" /> : null}
                      <span>{exporting ? copy.exportBusyBtn : copy.exportBtn}</span>
                    </Button>
                  </div>
                </form>

                {exportNotice ? (
                  <p
                    role="status"
                    aria-live="polite"
                    className="rounded-sm bg-subtle px-3 py-2 text-ui-xs text-fg-secondary"
                  >
                    {exportNotice}
                  </p>
                ) : null}

                {exportError ? (
                  <VaultTypedErrorAlert
                    error={exportError}
                    locale={effectiveLocale}
                    codeLabel={copy.errorCodeLabel}
                    testId="vault-export-error"
                  />
                ) : null}

                {exportReceipt ? (
                  <div
                    role="status"
                    aria-live="polite"
                    data-testid="vault-export-receipt"
                    className="space-y-2 rounded-card border border-success/30 bg-success-soft p-3 text-ui-xs"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-success">
                      <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                      <span>{copy.exportReceiptTitle}</span>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-fg-primary">
                      <dt className="text-fg-muted">{copy.exportReceiptFile}</dt>
                      <dd className="truncate font-mono font-medium">{exportReceipt.fileName}</dd>
                      <dt className="text-fg-muted">{copy.exportReceiptEntries}</dt>
                      <dd className="font-mono tabular-nums">{exportReceipt.entryCount}</dd>
                      <dt className="text-fg-muted">{copy.exportReceiptVersion}</dt>
                      <dd className="font-mono">v{exportReceipt.appVersion}</dd>
                      <dt className="text-fg-muted">{copy.exportReceiptTime}</dt>
                      <dd className="tabular-nums">
                        {formatIsoTimestamp(exportReceipt.createdAt, effectiveLocale)}
                      </dd>
                    </dl>
                    <p className="text-fg-secondary">{copy.exportReceiptTip}</p>
                  </div>
                ) : null}
              </Card>

              <Separator />

              {/* ── Inspect & Restore Encrypted Backup Card ── */}
              <Card
                data-testid="vault-restore-card"
                className="space-y-3.5 bg-card p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Upload className="size-4 shrink-0 text-accent" aria-hidden="true" />
                    <h3 className="text-ui-sm font-semibold text-fg-primary">
                      {copy.restoreTitle}
                    </h3>
                  </div>
                  <p className="text-ui-xs leading-relaxed text-fg-muted">
                    {copy.restoreDesc}
                  </p>
                </div>

                {/* Step 1: Pick & Inspect Header Before Decrypting */}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={inspecting}
                    disabled={typeof resolvedVaultBridge.inspectVault !== 'function' || importing}
                    data-testid="vault-inspect-btn"
                    onClick={() => void handleInspectVault()}
                  >
                    {!inspecting ? <FolderOpen className="size-3.5" aria-hidden="true" /> : null}
                    <span>{inspecting ? copy.inspectBusyBtn : copy.inspectBtn}</span>
                  </Button>

                  {inspected ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-testid="vault-inspect-clear-btn"
                      onClick={() => {
                        setInspected(null);
                        setInspectError(null);
                      }}
                    >
                      <X className="size-3" aria-hidden="true" />
                      <span>{copy.inspectClearBtn}</span>
                    </Button>
                  ) : null}
                </div>

                {inspectError ? (
                  <VaultTypedErrorAlert
                    error={inspectError}
                    locale={effectiveLocale}
                    codeLabel={copy.errorCodeLabel}
                    testId="vault-inspect-error"
                  />
                ) : null}

                {inspected ? (
                  <div
                    data-testid="vault-inspect-preview"
                    className="space-y-2.5 rounded-card border border-border-default bg-surface p-3 text-ui-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5 font-semibold text-fg-primary">
                        <FileArchive className="size-4 shrink-0 text-accent" aria-hidden="true" />
                        <span className="truncate font-mono">{inspected.fileName}</span>
                      </div>
                      <Badge tone="info" size="sm">
                        {copy.inspectPreviewTitle}
                      </Badge>
                    </div>

                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                      <dt className="text-fg-muted">{copy.inspectFormat}</dt>
                      <dd className="font-mono text-fg-primary">{inspected.header.format}</dd>

                      <dt className="text-fg-muted">{copy.inspectCreatedAt}</dt>
                      <dd className="tabular-nums text-fg-primary">
                        {formatIsoTimestamp(inspected.header.createdAt, effectiveLocale)}
                      </dd>

                      <dt className="text-fg-muted">{copy.inspectEntryCount}</dt>
                      <dd className="font-mono tabular-nums text-fg-primary">
                        {inspected.header.entryCount}
                      </dd>

                      <dt className="text-fg-muted">{copy.inspectAppVersion}</dt>
                      <dd className="font-mono text-fg-primary">
                        v{inspected.header.appVersion}
                      </dd>

                      <dt className="text-fg-muted">{copy.inspectPlaintextBytes}</dt>
                      <dd className="font-mono tabular-nums text-fg-primary">
                        {formatVaultBytes(inspected.header.totalPlaintextBytes)}
                      </dd>

                      <dt className="text-fg-muted">{copy.inspectCrypto}</dt>
                      <dd className="font-mono text-fg-secondary">
                        {inspected.header.kdf.algorithm} (N={inspected.header.kdf.N}) ·{' '}
                        {inspected.header.cipher.algorithm}
                      </dd>
                    </dl>

                    {inspected.header.entries.length > 0 ? (
                      <div className="space-y-1 border-t border-border-subtle pt-2">
                        <p className="font-medium text-fg-secondary">
                          {copy.inspectEntriesHeading}
                        </p>
                        <ul className="space-y-1">
                          {inspected.header.entries.map((entry) => (
                            <li
                              key={entry.name}
                              className="flex items-center justify-between gap-2 rounded-sm bg-subtle/70 px-2 py-1 font-mono"
                            >
                              <span className="truncate text-fg-primary">{entry.name}</span>
                              <span className="shrink-0 text-fg-muted tabular-nums">
                                {formatVaultBytes(entry.bytes)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-ui-xs text-fg-muted">{copy.restorePickDirectHint}</p>
                )}

                {/* Step 2: Passphrase & Restore Action */}
                <form onSubmit={(e) => void handleImportVault(e)} className="space-y-3">
                  <Field
                    label={copy.restorePassphraseLabel}
                    htmlFor="vault-restore-passphrase"
                    required
                  >
                    <div className="relative flex items-center gap-1.5">
                      <Input
                        id="vault-restore-passphrase"
                        type={showRestorePassphrase ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={restorePassphrase}
                        onChange={(e) => {
                          setRestorePassphrase(e.target.value);
                          setImportError(null);
                          setImportNotice(null);
                        }}
                        placeholder={copy.restorePassphrasePlaceholder}
                        data-testid="vault-restore-passphrase"
                        className="pr-9"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={
                          showRestorePassphrase
                            ? copy.toggleHidePassphrase
                            : copy.toggleShowPassphrase
                        }
                        data-testid="vault-restore-toggle-visibility"
                        onClick={() => setShowRestorePassphrase((prev) => !prev)}
                        className="absolute right-1"
                      >
                        {showRestorePassphrase ? (
                          <EyeOff className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Eye className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                    </div>
                  </Field>

                  <div className="flex items-center justify-between gap-3 rounded-sm border border-border-subtle bg-surface px-3 py-2">
                    <div className="min-w-0 space-y-0.5">
                      <label
                        htmlFor="vault-apply-config-switch"
                        className="block cursor-pointer text-ui-xs font-medium text-fg-primary"
                      >
                        {copy.restoreApplyConfigLabel}
                      </label>
                      <p className="text-ui-xs text-fg-muted">
                        {copy.restoreApplyConfigHint}
                      </p>
                    </div>
                    <Switch
                      id="vault-apply-config-switch"
                      checked={applyConfig}
                      onCheckedChange={setApplyConfig}
                      data-testid="vault-apply-config-switch"
                    />
                  </div>

                  <div className="flex items-center justify-end pt-1">
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={importing}
                      disabled={
                        importing ||
                        !restorePassphrase ||
                        typeof resolvedVaultBridge.importVault !== 'function'
                      }
                      data-testid="vault-import-btn"
                    >
                      {!importing ? <KeyRound className="size-3.5" aria-hidden="true" /> : null}
                      <span>{importing ? copy.restoreBusyBtn : copy.restoreBtn}</span>
                    </Button>
                  </div>
                </form>

                {importNotice ? (
                  <p
                    role="status"
                    aria-live="polite"
                    className="rounded-sm bg-subtle px-3 py-2 text-ui-xs text-fg-secondary"
                  >
                    {importNotice}
                  </p>
                ) : null}

                {importError ? (
                  <VaultTypedErrorAlert
                    error={importError}
                    locale={effectiveLocale}
                    codeLabel={copy.errorCodeLabel}
                    testId="vault-import-error"
                  />
                ) : null}

                {importReceipt ? (
                  <div
                    role="status"
                    aria-live="polite"
                    data-testid="vault-import-receipt"
                    className="space-y-1.5 rounded-card border border-success/30 bg-success-soft p-3 text-ui-xs"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-success">
                      <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                      <span>{copy.restoreReceiptTitle}</span>
                    </div>
                    <p className="font-mono text-fg-primary">{importReceipt.fileName}</p>
                    <p className="text-fg-secondary">
                      {importReceipt.configApplied
                        ? copy.restoreConfigAppliedYes
                        : copy.restoreConfigAppliedNo}
                    </p>
                    {importReceipt.note ? (
                      <p className="text-fg-secondary">
                        <span className="font-medium">{copy.restoreNoteLabel}: </span>
                        {importReceipt.note}
                      </p>
                    ) : null}
                    {importReceipt.restartDeferred ? (
                      <p className="text-warning">{copy.restoreRestartDeferred}</p>
                    ) : null}
                    {importReceipt.reloadError ? (
                      <p className="text-warning">
                        {copy.restoreReloadWarn(importReceipt.reloadError)}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            </div>
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Dialog>
  );
}

function VaultTypedErrorAlert({
  error,
  locale,
  codeLabel,
  testId,
}: {
  error: TypedVaultErrorState;
  locale: 'zh' | 'en';
  codeLabel: string;
  testId: string;
}): React.JSX.Element {
  const described = describeVaultErrorCode(error.code, locale, error.rawError);
  return (
    <div
      role="alert"
      data-testid={testId}
      data-error-code={error.code}
      className="space-y-1.5 rounded-card border border-danger/30 bg-danger-soft p-3 text-ui-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-danger">
          <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
          <span>{described.title}</span>
        </div>
        <Badge tone="danger" size="sm" className="font-mono">
          {codeLabel}: {error.code}
        </Badge>
      </div>
      <p className="leading-relaxed text-fg-primary">{described.remediation}</p>
    </div>
  );
}

export default DesktopVaultAndDoctorDrawer;
