// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 953 > 900、LocalChangeFilmstrip@L570 函数体 516 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * INNOV-11 · Local Workspace Diff Filmstrip & 1-Click Undo Ribbon
 *
 * 让个人研发在桌面端一眼看穿本地 Agent 本轮触碰了哪些文件：
 * - 纯函数 `classifyFileRisk(path)` 自动标记 `.env*`、Dockerfile/K8s/CI workflow、
 *   数据库 `migrations/`、`package.json`/锁文件、权限/安全配置等敏感触碰为醒目橙红徽标；
 * - 横向紧凑变更胶片条：展示 `A/M/D` 徽标、`+added / -removed` 等宽计数、风险标签、
 *   点击预览回调 `onInspectFile(path)`；
 * - 带内联二次确认（`role="alertdialog"` + Esc 取消）的单文件回退 `onRevertFile(path)`
 *   与整轮回退 `onRevertTurn()`；
 * - 全量使用桌面端语义令牌，零 antd、零全属性过渡、遵守 `prefers-reduced-motion`。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileDiff,
  RotateCcw,
  ShieldAlert,
  Undo2,
  X,
} from 'lucide-react';
import { Badge, Button, cn, type StatusTone } from '../ui';
import { prefersReducedMotion } from '../utils/scroll-reduced';

export type FileChangeStatus = 'A' | 'M' | 'D';

export type FileRiskLevel = 'high' | 'medium' | 'normal';

export type FileRiskCategory =
  | 'env_secret'
  | 'security_permission'
  | 'db_migration'
  | 'ci_workflow'
  | 'container_infra'
  | 'dependency_manifest'
  | 'normal';

export interface FileRiskClassification {
  level: FileRiskLevel;
  category: FileRiskCategory;
  /** 是否命中高/中风险规则（用于汇总计数与醒目橙红徽标） */
  isRisky: boolean;
  /** 简短中文徽标文案；普通文件为空字符串 */
  label: string;
  /** 简短英文徽标文案；普通文件为空字符串 */
  labelEn: string;
  /** 风险原因说明（供悬浮提示与二次确认警示使用） */
  reason: string;
  /** 对应桌面端设计系统语义色 */
  tone: StatusTone;
}

export interface LocalFileChangeEntry {
  /** 工作区相对路径（兼容 POSIX / Windows 分隔符） */
  path: string;
  /** 文件变更类型：A=新增, M=修改, D=删除 */
  status: FileChangeStatus;
  /** 新增行数 */
  added: number;
  /** 删除行数 */
  removed: number;
  /** 可选：关联步骤序号 */
  stepSeq?: number;
  /** 可选：是否已回退（已回退条目不再计入活跃变更且禁用重复回退） */
  reverted?: boolean;
  /** 可选：变更摘要说明 */
  summary?: string;
}

export interface DecoratedFileChange extends LocalFileChangeEntry {
  normalizedPath: string;
  fileName: string;
  dirName: string;
  addedSafe: number;
  removedSafe: number;
  risk: FileRiskClassification;
}

export interface LocalChangeSummary {
  totalFiles: number;
  activeFiles: number;
  revertedFiles: number;
  addedFiles: number;
  modifiedFiles: number;
  deletedFiles: number;
  totalAddedLines: number;
  totalRemovedLines: number;
  highRiskCount: number;
  mediumRiskCount: number;
  riskyCount: number;
  riskyPaths: string[];
  categories: FileRiskCategory[];
}

export interface LocalChangeFilmstripProps {
  locale?: 'zh' | 'en';
  /** 本轮本地 Agent 变更文件清单 */
  changes: readonly LocalFileChangeEntry[];
  /** 当前正在预览/选中的文件路径（受控高亮） */
  activePath?: string | null;
  /** 本轮标题，默认「本轮变更」 */
  turnLabel?: string;
  /** 点击胶片卡片查看 diff / 预览回调 */
  onInspectFile?: (path: string, entry: LocalFileChangeEntry) => void;
  /** 二次确认后的单文件回退回调（支持异步） */
  onRevertFile?: (path: string, entry: LocalFileChangeEntry) => void | Promise<void>;
  /** 二次确认后的整轮回退回调（支持异步） */
  onRevertTurn?: () => void | Promise<void>;
  /** 外部受控：整轮正在回退中 */
  revertingTurn?: boolean;
  /** 外部受控：正在回退中的单文件路径列表 */
  revertingPaths?: readonly string[];
  /** 是否禁用回退动作（如任务运行中或本地快照不可用） */
  revertDisabled?: boolean;
  /** 禁用回退时的悬浮提示文案 */
  revertDisabledReason?: string;
  /** 默认折叠成单行 32px 摘要条，避免挤压对话与审批视口（默认 false 保持组件独立调用兼容）。 */
  defaultCollapsed?: boolean;
  className?: string;
}

type PendingConfirmState =
  | { kind: 'file'; entry: DecoratedFileChange }
  | { kind: 'turn' }
  | null;

interface ActionFeedback {
  tone: 'success' | 'danger';
  text: string;
}

const NORMAL_RISK: FileRiskClassification = {
  level: 'normal',
  category: 'normal',
  isRisky: false,
  label: '',
  labelEn: '',
  reason: '',
  tone: 'neutral',
};

const RISK_SEVERITY_WEIGHT: Readonly<Record<FileRiskLevel, number>> = {
  high: 0,
  medium: 1,
  normal: 2,
};

const CATEGORY_SORT_ORDER: Readonly<Record<FileRiskCategory, number>> = {
  env_secret: 0,
  security_permission: 1,
  db_migration: 2,
  ci_workflow: 3,
  container_infra: 4,
  dependency_manifest: 5,
  normal: 6,
};

const STATUS_META: Readonly<
  Record<FileChangeStatus, { title: string; badgeClass: string }>
> = {
  A: {
    title: '新增文件',
    badgeClass: 'bg-success-soft text-success border-success/30',
  },
  M: {
    title: '修改文件',
    badgeClass: 'bg-info-soft text-info border-info/30',
  },
  D: {
    title: '删除文件',
    badgeClass: 'bg-danger-soft text-danger border-danger/30',
  },
};

const SECURITY_DIR_SEGMENTS = new Set([
  'rbac',
  'acl',
  'iam',
  'security',
  'authz',
  'policies',
  'permissions',
]);

const CONTAINER_INFRA_DIR_SEGMENTS = new Set([
  'k8s',
  'kubernetes',
  'helm',
  'charts',
  'manifests',
  'terraform',
]);

const EXACT_DEPENDENCY_FILES = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.toml',
  'cargo.lock',
  'go.mod',
  'go.sum',
  'pyproject.toml',
  'poetry.lock',
  'uv.lock',
  'pipfile',
  'pipfile.lock',
  'gemfile',
  'gemfile.lock',
  'composer.json',
  'composer.lock',
  'pom.xml',
  'flake.lock',
]);

function sanitizeNonNegativeInt(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

/** 将路径归一为 POSIX 相对路径（去除首尾空白、反斜杠转正斜杠、去除开头 `./` 与重复斜杠）。 */
export function normalizeChangePath(rawPath: string): string {
  if (typeof rawPath !== 'string') return '';
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/{2,}/g, '/');
}

/** 拆分路径为文件名与父目录，供胶片卡片双行紧凑排版。 */
export function splitChangePath(rawPath: string): { fileName: string; dirName: string } {
  const normalized = normalizeChangePath(rawPath);
  if (!normalized) return { fileName: '', dirName: '' };
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) return { fileName: normalized, dirName: '' };
  return {
    fileName: normalized.slice(idx + 1),
    dirName: normalized.slice(0, idx),
  };
}

function isDocLikeFile(basenameLower: string): boolean {
  return /\.(md|mdx|txt|rst)$/i.test(basenameLower);
}

/**
 * 纯函数：根据文件路径自动识别高风险/敏感触碰。
 *
 * 覆盖 6 类敏感资产（高危红色 `danger` + 警戒橙色 `warning`）：
 * 1. `.env*` 与私钥/凭据文件 (`env_secret`)
 * 2. 权限与安全策略配置 (`security_permission`)
 * 3. 数据库 `migrations/` 与 schema 变更 (`db_migration`)
 * 4. CI/CD workflow 流水线配置 (`ci_workflow`)
 * 5. Dockerfile / Compose / K8s / Helm / Terraform (`container_infra`)
 * 6. `package.json` 与各类依赖锁文件 (`dependency_manifest`)
 */
export function classifyFileRisk(path: string): FileRiskClassification {
  const normalized = normalizeChangePath(path);
  if (!normalized) return NORMAL_RISK;

  const lower = normalized.toLowerCase();
  const segments = lower.split('/').filter(Boolean);
  const basename = segments[segments.length - 1] ?? '';
  const dirSegments = segments.slice(0, -1);

  // 1. 环境变量与凭据私钥（.env* / secrets / private keys）
  if (/^\.env\.(example|sample|template|dist)$/i.test(basename)) {
    return {
      level: 'medium',
      category: 'env_secret',
      isRisky: true,
      label: '环境模板',
      labelEn: 'Env Template',
      reason: '触碰环境变量模板文件，请确认未写入真实密钥或破坏必填项',
      tone: 'warning',
    };
  }
  if (
    basename === '.env'
    || basename.startsWith('.env.')
    || basename === '.envrc'
    || /\.(pem|key|p12|pfx|jks|keystore)$/i.test(basename)
    || /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)$/i.test(basename)
    || /^\.?(npmrc|pypirc|netrc|htpasswd)$/i.test(basename)
    || /^(secrets?|credentials?)\.(ya?ml|json|toml|ini|conf|env)$/i.test(basename)
  ) {
    return {
      level: 'high',
      category: 'env_secret',
      isRisky: true,
      label: '敏感环境',
      labelEn: 'Env / Secret',
      reason: '触碰 .env 或密钥凭据文件，存在敏感信息泄露或运行环境偏移风险',
      tone: 'danger',
    };
  }

  // 2. 权限与安全策略配置（CODEOWNERS / RBAC / IAM / ACL / entitlements / security config）
  if (
    basename === 'codeowners'
    || basename === '.htaccess'
    || basename === 'sudoers'
    || basename === 'sshd_config'
    || /^entitlements(\.[^.]+)?\.plist$/i.test(basename)
    || /\.rego$/i.test(basename)
    || (!isDocLikeFile(basename)
      && (dirSegments.some((seg) => SECURITY_DIR_SEGMENTS.has(seg))
        || /(^|[._-])(rbac|acl|iam|authz|permissions?|security|cors|csp)([._-].*)?\.(ya?ml|json|toml|conf|ini|plist|xml|ts|js|mjs|cjs)$/i.test(
          basename,
        )))
  ) {
    return {
      level: 'high',
      category: 'security_permission',
      isRisky: true,
      label: '权限安全',
      labelEn: 'Security / Auth',
      reason: '触碰权限/安全策略或代码审批规则，建议逐行审阅后再保留',
      tone: 'danger',
    };
  }

  // 3. 数据库迁移与 Schema（migrations/ / prisma / alembic / numbered sql）
  if (
    (!isDocLikeFile(basename)
      && (dirSegments.some((seg) => seg === 'migrations' || seg === 'migrate')
        || lower.includes('alembic/versions/')
        || /[._-]migration\.(sql|ts|js|mjs|cjs|py|rb)$/i.test(basename)
        || /^\d{4,}[_-].+\.sql$/i.test(basename)))
    || basename === 'schema.prisma'
    || basename === 'drizzle.config.ts'
    || basename === 'drizzle.config.js'
  ) {
    return {
      level: 'high',
      category: 'db_migration',
      isRisky: true,
      label: '数据库迁移',
      labelEn: 'DB Migration',
      reason: '触碰数据库迁移脚本或 Schema，可能引起不可逆结构变更或锁表',
      tone: 'danger',
    };
  }

  // 4. CI/CD Workflow 流水线
  if (
    lower.startsWith('.github/workflows/')
    || lower.includes('/.github/workflows/')
    || lower.startsWith('.github/actions/')
    || lower.includes('/.github/actions/')
    || lower.startsWith('.circleci/')
    || lower.includes('/.circleci/')
    || lower.startsWith('.buildkite/')
    || lower.includes('/.buildkite/')
    || basename === '.gitlab-ci.yml'
    || basename === '.gitlab-ci.yaml'
    || basename === 'jenkinsfile'
    || basename.startsWith('jenkinsfile.')
    || basename === 'azure-pipelines.yml'
    || basename === 'azure-pipelines.yaml'
    || basename === '.drone.yml'
    || basename === '.travis.yml'
  ) {
    return {
      level: 'high',
      category: 'ci_workflow',
      isRisky: true,
      label: 'CI 流水线',
      labelEn: 'CI Workflow',
      reason: '触碰 CI/CD 自动化流水线，可能影响构建签名、发布门禁或凭据权限',
      tone: 'danger',
    };
  }

  // 5. 容器 / K8s / 基础设施编排
  if (basename === '.dockerignore') {
    return {
      level: 'medium',
      category: 'container_infra',
      isRisky: true,
      label: '容器忽略',
      labelEn: 'Dockerignore',
      reason: '触碰容器构建上下文过滤规则，请确认未将敏感文件打入镜像',
      tone: 'warning',
    };
  }
  if (
    basename === 'dockerfile'
    || basename.startsWith('dockerfile.')
    || basename.endsWith('.dockerfile')
    || basename === 'containerfile'
    || basename.startsWith('containerfile.')
    || basename.endsWith('.containerfile')
    || /^(docker-)?compose(\.[^.]+)?\.ya?ml$/i.test(basename)
    || basename === 'kustomization.yaml'
    || basename === 'kustomization.yml'
    || basename === 'chart.yaml'
    || basename === 'helmfile.yaml'
    || basename === 'skaffold.yaml'
    || /^values(\.[^.]+)?\.ya?ml$/i.test(basename)
    || /\.(tf|tfvars)$/i.test(basename)
    || basename === 'nginx.conf'
    || basename === 'caddyfile'
    || (!isDocLikeFile(basename)
      && dirSegments.some((seg) => CONTAINER_INFRA_DIR_SEGMENTS.has(seg)))
  ) {
    return {
      level: 'high',
      category: 'container_infra',
      isRisky: true,
      label: '容器/K8s',
      labelEn: 'Container / K8s',
      reason: '触碰容器镜像或 K8s/基础设施编排配置，可能影响部署拓扑与端口暴露',
      tone: 'danger',
    };
  }

  // 6. 依赖清单与锁文件（package.json / lockfile / Cargo / Python / Go）
  if (
    EXACT_DEPENDENCY_FILES.has(basename)
    || /^requirements([._-].+)?\.txt$/i.test(basename)
    || /^build\.gradle(\.kts)?$/i.test(basename)
    || /\.(lock|lockb)$/i.test(basename)
    || /-lock\.(json|ya?ml)$/i.test(basename)
  ) {
    return {
      level: 'medium',
      category: 'dependency_manifest',
      isRisky: true,
      label: '依赖/锁文件',
      labelEn: 'Deps / Lock',
      reason: '触碰依赖清单或锁文件，可能引入第三方供应链或版本漂移风险',
      tone: 'warning',
    };
  }

  return NORMAL_RISK;
}

/**
 * 汇总本轮文件变更统计。
 * 已回退文件计入 `revertedFiles`，活跃文件计入 `activeFiles`、行增删数与风险计数。
 */
export function summarizeLocalChanges(
  entries: readonly LocalFileChangeEntry[],
): LocalChangeSummary {
  const list = Array.isArray(entries) ? entries : [];
  let activeFiles = 0;
  let revertedFiles = 0;
  let addedFiles = 0;
  let modifiedFiles = 0;
  let deletedFiles = 0;
  let totalAddedLines = 0;
  let totalRemovedLines = 0;
  let highRiskCount = 0;
  let mediumRiskCount = 0;
  const riskyPaths: string[] = [];
  const categorySet = new Set<FileRiskCategory>();

  for (const entry of list) {
    if (!entry || typeof entry.path !== 'string') continue;
    if (entry.reverted) {
      revertedFiles += 1;
      continue;
    }
    activeFiles += 1;
    if (entry.status === 'A') addedFiles += 1;
    else if (entry.status === 'D') deletedFiles += 1;
    else modifiedFiles += 1;

    totalAddedLines += sanitizeNonNegativeInt(entry.added);
    totalRemovedLines += sanitizeNonNegativeInt(entry.removed);

    const risk = classifyFileRisk(entry.path);
    if (risk.level === 'high') {
      highRiskCount += 1;
      riskyPaths.push(normalizeChangePath(entry.path));
      categorySet.add(risk.category);
    } else if (risk.level === 'medium') {
      mediumRiskCount += 1;
      riskyPaths.push(normalizeChangePath(entry.path));
      categorySet.add(risk.category);
    }
  }

  const categories = [...categorySet].sort(
    (a, b) => CATEGORY_SORT_ORDER[a] - CATEGORY_SORT_ORDER[b],
  );

  return {
    totalFiles: activeFiles + revertedFiles,
    activeFiles,
    revertedFiles,
    addedFiles,
    modifiedFiles,
    deletedFiles,
    totalAddedLines,
    totalRemovedLines,
    highRiskCount,
    mediumRiskCount,
    riskyCount: highRiskCount + mediumRiskCount,
    riskyPaths,
    categories,
  };
}

/**
 * 为胶片条装饰并稳定排序变更条目：
 * 活跃高危优先、其次警戒、其次普通，已回退条目靠后，同级保持原有顺序。
 */
export function sortChangesForFilmstrip(
  entries: readonly LocalFileChangeEntry[],
): DecoratedFileChange[] {
  const list = Array.isArray(entries) ? entries : [];
  const indexed = list
    .filter((item): item is LocalFileChangeEntry => Boolean(item && typeof item.path === 'string'))
    .map((entry, index) => {
      const normalizedPath = normalizeChangePath(entry.path);
      const { fileName, dirName } = splitChangePath(normalizedPath);
      return {
        index,
        item: {
          ...entry,
          normalizedPath,
          fileName: fileName || entry.path,
          dirName,
          addedSafe: sanitizeNonNegativeInt(entry.added),
          removedSafe: sanitizeNonNegativeInt(entry.removed),
          risk: classifyFileRisk(normalizedPath),
        },
      };
    });

  indexed.sort((a, b) => {
    const revA = a.item.reverted ? 1 : 0;
    const revB = b.item.reverted ? 1 : 0;
    if (revA !== revB) return revA - revB;
    const wA = RISK_SEVERITY_WEIGHT[a.item.risk.level];
    const wB = RISK_SEVERITY_WEIGHT[b.item.risk.level];
    if (wA !== wB) return wA - wB;
    return a.index - b.index;
  });

  return indexed.map((entry) => entry.item);
}

function formatErrorMessage(err: unknown): string {
  if (typeof err === 'string' && err.trim()) return err.trim().slice(0, 180);
  if (err instanceof Error && err.message.trim()) return err.message.trim().slice(0, 180);
  return '回退失败，请检查工作区状态后重试';
}

export function LocalChangeFilmstrip({
  changes,
  locale = 'zh',
  activePath = null,
  turnLabel = '本轮变更',
  onInspectFile,
  onRevertFile,
  onRevertTurn,
  revertingTurn = false,
  revertingPaths = [],
  revertDisabled = false,
  revertDisabledReason,
  defaultCollapsed = false,
  className,
}: LocalChangeFilmstripProps): React.JSX.Element | null {
  const [collapsed, setCollapsed] = useState(Boolean(defaultCollapsed));
  const [riskOnly, setRiskOnly] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmState>(null);
  const [busyFilePath, setBusyFilePath] = useState<string | null>(null);
  const [busyTurn, setBusyTurn] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const collapseRef = useRef<HTMLButtonElement | null>(null);
  const en = locale === 'en';
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const summary = useMemo(() => summarizeLocalChanges(changes), [changes]);
  const decorated = useMemo(() => sortChangesForFilmstrip(changes), [changes]);

  const effectiveRiskOnly = riskOnly && summary.riskyCount > 0;
  const visibleEntries = useMemo(
    () =>
      effectiveRiskOnly
        ? decorated.filter((item) => !item.reverted && item.risk.isRisky)
        : decorated,
    [decorated, effectiveRiskOnly],
  );

  const normalizedActivePath = useMemo(
    () => (activePath ? normalizeChangePath(activePath) : null),
    [activePath],
  );

  const externalRevertingSet = useMemo(
    () => new Set(revertingPaths.map((p) => normalizeChangePath(p))),
    [revertingPaths],
  );

  // 派生当前有效二次确认态，避免宿主异步更新 changes 后残留过期目标
  const activeConfirm: PendingConfirmState = useMemo(() => {
    if (!pendingConfirm) return null;
    if (pendingConfirm.kind === 'turn') {
      return summary.activeFiles > 0 ? pendingConfirm : null;
    }
    const fresh = decorated.find(
      (item) => item.normalizedPath === pendingConfirm.entry.normalizedPath && !item.reverted,
    );
    return fresh ? { kind: 'file', entry: fresh } : null;
  }, [pendingConfirm, summary.activeFiles, decorated]);

  const cancelConfirm = useCallback(() => {
    setPendingConfirm(null);
    const opener = openerRef.current;
    (opener?.isConnected && !opener.disabled ? opener : collapseRef.current)?.focus();
  }, []);

  // Focus the safe choice. Ignore stale window Escape events from unrelated overlays.
  useEffect(() => {
    if (pendingConfirm) cancelRef.current?.focus();
  }, [pendingConfirm]);

  const scrollFilmstripBy = useCallback((delta: number) => {
    const el = stripRef.current;
    if (!el || typeof el.scrollBy !== 'function') return;
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    el.scrollBy({ left: delta, behavior });
  }, []);

  const handleConfirmAction = useCallback(async () => {
    if (!activeConfirm || revertDisabled || revertingTurn || busyTurn || busyFilePath !== null || externalRevertingSet.size) return;
    setFeedback(null);

    if (activeConfirm.kind === 'file') {
      if (!onRevertFile) {
        setPendingConfirm(null);
        return;
      }
      const target = activeConfirm.entry;
      setBusyFilePath(target.normalizedPath);
      try {
        await onRevertFile(target.path, target);
        if (mountedRef.current) {
          setPendingConfirm(null);
          setFeedback({ tone: 'success', text: en ? `Reverted ${target.fileName}` : `已回退 ${target.fileName}` });
          collapseRef.current?.focus();
        }
      } catch (err: unknown) {
        if (mountedRef.current) {
          setFeedback({ tone: 'danger', text: formatErrorMessage(err) });
        }
      } finally {
        if (mountedRef.current) setBusyFilePath(null);
      }
      return;
    }

    if (!onRevertTurn) {
      setPendingConfirm(null);
      return;
    }
    setBusyTurn(true);
    try {
      await onRevertTurn();
      if (mountedRef.current) {
        setPendingConfirm(null);
        setFeedback({ tone: 'success', text: en ? `Files reverted: ${summary.activeFiles}` : `已回退本轮 ${summary.activeFiles} 个文件` });
        collapseRef.current?.focus();
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        setFeedback({ tone: 'danger', text: formatErrorMessage(err) });
      }
    } finally {
      if (mountedRef.current) setBusyTurn(false);
    }
  }, [activeConfirm, onRevertFile, onRevertTurn, summary.activeFiles, revertDisabled, revertingTurn, busyTurn, busyFilePath, externalRevertingSet, en]);

  if (summary.totalFiles === 0) return null;

  const isAnyBusy = revertingTurn || busyTurn || busyFilePath !== null || externalRevertingSet.size > 0;
  const turnRevertBlocked =
    revertDisabled || isAnyBusy || summary.activeFiles === 0 || !onRevertTurn;
  const overallRiskLevel: FileRiskLevel =
    summary.highRiskCount > 0 ? 'high' : summary.mediumRiskCount > 0 ? 'medium' : 'normal';

  const containerBorderClass =
    overallRiskLevel === 'high'
      ? 'border-danger/35'
      : overallRiskLevel === 'medium'
        ? 'border-warning/35'
        : 'border-border-subtle';

  return (
    <section
      role="region"
      aria-label={en ? 'Files changed this turn' : '本地 Agent 本轮变更回放带'}
      data-testid="local-change-filmstrip"
      data-risk-level={overallRiskLevel}
      data-collapsed={collapsed ? 'true' : 'false'}
      className={cn(
        'acf-fade-up motion-reduce:animate-none motion-reduce:transition-none',
        'flex shrink-0 flex-col rounded-card border bg-panel text-fg-primary',
        collapsed ? 'gap-1.5 px-2.5 py-1' : 'gap-2 px-3 py-2 shadow-2xs',
        'transition-colors duration-fast ease-standard',
        containerBorderClass,
        className,
      )}
    >
      {/* 顶部紧凑总览与整轮回退栏 */}
      <header className="flex min-h-7 flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-fg-primary">
            <FileDiff className="size-3.5 shrink-0 text-fg-secondary" aria-hidden="true" />
            <span>{turnLabel}</span>
          </span>

          <span
            data-testid="filmstrip-file-count"
            className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-subtle px-2 py-0.5 text-ui-xs font-medium text-fg-secondary tabular-nums"
          >
            <span>{en ? `${summary.activeFiles} ${summary.activeFiles === 1 ? 'file' : 'files'}` : `${summary.activeFiles} 个文件`}</span>
            {summary.revertedFiles > 0 ? (
              <span className="text-fg-muted">· {en ? 'Reverted' : '已回退'} {summary.revertedFiles}</span>
            ) : null}
          </span>

          <span
            data-testid="filmstrip-line-totals"
            className="inline-flex items-center gap-1.5 font-mono text-ui-xs font-medium tabular-nums"
            aria-label={en ? `${summary.totalAddedLines} lines added, ${summary.totalRemovedLines} removed` : `新增 ${summary.totalAddedLines} 行，删除 ${summary.totalRemovedLines} 行`}
          >
            <span className="text-success">+{summary.totalAddedLines}</span>
            <span className="text-danger">-{summary.totalRemovedLines}</span>
          </span>

          {summary.riskyCount > 0 ? (
            <button
              type="button"
              data-testid="filmstrip-risk-filter"
              aria-pressed={effectiveRiskOnly}
              title={en ? (effectiveRiskOnly ? 'Show all files' : 'Show sensitive files') : (effectiveRiskOnly ? '点击显示全部变更文件' : '点击仅筛选高危/敏感文件')}
              onClick={() => { setCollapsed(false); setRiskOnly((prev) => !prev); }}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-ui-xs font-medium cursor-pointer',
                'transition-colors duration-fast ease-standard motion-reduce:transition-none',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel',
                summary.highRiskCount > 0
                  ? effectiveRiskOnly
                    ? 'border-danger bg-danger text-on-danger'
                    : 'border-danger/35 bg-danger-soft text-danger hover:border-danger/60'
                  : effectiveRiskOnly
                    ? 'border-warning bg-warning text-on-warning'
                    : 'border-warning/40 bg-warning-soft text-warning hover:border-warning/70',
              )}
            >
              <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
              <span className="tabular-nums">
                {en ? `Sensitive ${summary.riskyCount}` : summary.highRiskCount > 0
                  ? `高危敏感 ${summary.highRiskCount}${summary.mediumRiskCount > 0 ? ` · 警戒 ${summary.mediumRiskCount}` : ''}`
                  : `敏感配置 ${summary.mediumRiskCount}`}
              </span>
              {effectiveRiskOnly ? <span>{en ? '(filtered)' : '(已筛选)'}</span> : null}
            </button>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {!collapsed && visibleEntries.length > 3 ? (
            <div className="inline-flex items-center gap-0.5" role="group" aria-label={en ? 'Scroll changed files' : '横向滚动变更胶片'}>
              <button
                type="button"
                aria-label={en ? 'Scroll files left' : '向左滚动变更胶片'}
                onClick={() => scrollFilmstripBy(-240)}
                className={cn(
                  'inline-flex size-6 items-center justify-center rounded-sm border border-border-subtle bg-elevated text-fg-secondary',
                  'hover:bg-subtle hover:text-fg-primary transition-colors duration-fast ease-standard motion-reduce:transition-none cursor-pointer',
                )}
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={en ? 'Scroll files right' : '向右滚动变更胶片'}
                onClick={() => scrollFilmstripBy(240)}
                className={cn(
                  'inline-flex size-6 items-center justify-center rounded-sm border border-border-subtle bg-elevated text-fg-secondary',
                  'hover:bg-subtle hover:text-fg-primary transition-colors duration-fast ease-standard motion-reduce:transition-none cursor-pointer',
                )}
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <button
            type="button"
            ref={collapseRef}
            data-testid="filmstrip-collapse-toggle"
            aria-expanded={!collapsed}
            aria-label={en ? (collapsed ? 'Show changed files' : 'Hide changed files') : (collapsed ? '展开本轮文件变更列表' : '收起本轮文件变更列表')}
            onClick={() => { setPendingConfirm(null); setCollapsed((prev) => !prev); }}
            className={cn(
              'inline-flex h-8 items-center gap-1 rounded-md px-2 text-ui-sm font-medium text-fg-secondary',
              'hover:border-border-default hover:bg-subtle hover:text-fg-primary transition-colors duration-fast ease-standard motion-reduce:transition-none cursor-pointer',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
            )}
          >
            <span>{en ? (collapsed ? 'Show' : 'Hide') : (collapsed ? '展开' : '收起')}</span>
            {collapsed ? (
              <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronUp className="size-3 shrink-0" aria-hidden="true" />
            )}
          </button>

          {!collapsed && onRevertTurn ? (
            <Button
              type="button"
              variant={summary.highRiskCount > 0 ? 'danger-subtle' : 'secondary'}
              size="xs"
              data-testid="filmstrip-revert-turn-trigger"
              className="ml-2"
              disabled={turnRevertBlocked}
              loading={revertingTurn || busyTurn}
              title={revertDisabled && revertDisabledReason ? revertDisabledReason : (en ? 'Revert all files changed this turn' : '回退本轮全部文件变更')}
              onClick={(event) => {
                openerRef.current = event?.currentTarget;
                setFeedback(null);
                setPendingConfirm({ kind: 'turn' });
              }}
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>{en ? 'Revert turn' : '整轮回退'}</span>
            </Button>
          ) : null}
        </div>
      </header>

      {/* 二次确认条（单文件回退 / 整轮回退共用，支持 Esc 取消） */}
      {activeConfirm ? (
        <div
          role="alertdialog"
          aria-labelledby="filmstrip-confirm-title"
          data-testid="filmstrip-confirm-bar"
          data-confirm-kind={activeConfirm.kind}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.stopPropagation();
            event.preventDefault();
            if (!isAnyBusy) cancelConfirm();
          }}
          className={cn(
            'acf-fade-up motion-reduce:animate-none motion-reduce:transition-none',
            'flex flex-wrap items-center justify-between gap-2.5 rounded-control border px-3 py-2 text-xs',
            activeConfirm.kind === 'turn' || activeConfirm.entry.risk.level === 'high'
              ? 'border-danger/35 bg-danger-soft text-fg-primary'
              : 'border-warning/35 bg-warning-soft text-fg-primary',
          )}
        >
          <div className="flex min-w-0 flex-[1_1_220px] items-start gap-2 [overflow-wrap:anywhere]">
            <AlertCircle
              className={cn(
                'mt-0.5 size-4 shrink-0',
                activeConfirm.kind === 'turn' || activeConfirm.entry.risk.level === 'high'
                  ? 'text-danger'
                  : 'text-warning',
              )}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <strong id="filmstrip-confirm-title" className="block font-semibold text-fg-primary">
                {en ? (activeConfirm.kind === 'turn' ? `Revert all files from this turn (${summary.activeFiles})?` : `Revert ${activeConfirm.entry.fileName}?`) : activeConfirm.kind === 'turn'
                  ? `确认回退本轮全部 ${summary.activeFiles} 个文件？`
                  : `确认回退单文件「${activeConfirm.entry.fileName}」？`}
              </strong>
              <p className="mt-0.5 text-ui-xs text-fg-secondary">
                {activeConfirm.kind === 'turn' ? (
                  en ? `Undo +${summary.totalAddedLines} / -${summary.totalRemovedLines} lines. Sensitive files: ${summary.riskyCount}.` : summary.riskyCount > 0
                    ? `将撤销 +${summary.totalAddedLines} / -${summary.totalRemovedLines} 行改动（含 ${summary.riskyCount} 个敏感文件），工作区恢复至本轮前状态。`
                    : `将撤销 +${summary.totalAddedLines} / -${summary.totalRemovedLines} 行改动，工作区恢复至本轮前状态。`
                ) : (
                  <span className="font-mono break-all">
                    {activeConfirm.entry.normalizedPath}
                    {activeConfirm.entry.risk.isRisky
                      ? (en ? ` · ${activeConfirm.entry.risk.labelEn}` : ` · ${activeConfirm.entry.risk.label}（${activeConfirm.entry.risk.reason}）`)
                      : ''}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <Button
              ref={cancelRef}
              type="button"
              variant="secondary"
              size="xs"
              data-testid="filmstrip-confirm-cancel"
              disabled={busyTurn || busyFilePath !== null}
              onClick={cancelConfirm}
            >
              <span>{en ? 'Cancel' : '取消'}</span>
            </Button>
            <Button
              type="button"
              variant="danger"
              size="xs"
              data-testid="filmstrip-confirm-accept"
              disabled={revertDisabled || isAnyBusy}
              loading={busyTurn || busyFilePath !== null}
              onClick={() => void handleConfirmAction()}
            >
              <span>{en ? (activeConfirm.kind === 'turn' ? 'Revert turn' : 'Revert file') : (activeConfirm.kind === 'turn' ? '确认整轮回退' : '确认回退')}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* 操作反馈条（成功 / 失败） */}
      {feedback ? (
        <div
          role={feedback.tone === 'danger' ? 'alert' : 'status'}
          data-testid="filmstrip-feedback"
          className={cn(
            'flex items-center justify-between gap-2 rounded-sm border px-2.5 py-1 text-ui-xs',
            feedback.tone === 'danger'
              ? 'border-danger/30 bg-danger-soft text-danger'
              : 'border-success/30 bg-success-soft text-success',
          )}
        >
          <span className="truncate">{feedback.text}</span>
          <button
            type="button"
            aria-label={en ? 'Dismiss' : '关闭提示'}
            onClick={() => setFeedback(null)}
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-subtle/60 cursor-pointer"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {/* 横向紧凑变更胶片轨（折叠态隐藏以保留对话主视口呼吸感） */}
      {!collapsed ? (
      <div
        ref={stripRef}
        role="list"
        aria-label={en ? 'Files changed this turn' : '本轮变更文件胶片列表'}
        data-testid="filmstrip-track"
        className="flex items-stretch gap-2 overflow-x-auto overflow-y-hidden pb-1"
      >
        {visibleEntries.map((entry) => {
          const isSelected = normalizedActivePath !== null && normalizedActivePath === entry.normalizedPath;
          const isPendingFile =
            activeConfirm?.kind === 'file'
            && activeConfirm.entry.normalizedPath === entry.normalizedPath;
          const isRevertingThis =
            busyFilePath === entry.normalizedPath || externalRevertingSet.has(entry.normalizedPath);
          const statusMeta = STATUS_META[entry.status] ?? STATUS_META.M;
          const canRevertThis =
            Boolean(onRevertFile) && !entry.reverted && !revertDisabled && !isAnyBusy;

          const cardToneClass = entry.reverted
            ? 'border-border-subtle bg-subtle/60 opacity-65'
            : isPendingFile
              ? 'border-danger/60 bg-danger-soft/50'
              : isSelected
                ? 'border-focus-ring/60 bg-card-selected ring-1 ring-focus-ring/30'
                : entry.risk.level === 'high'
                  ? 'border-danger/35 bg-card hover:border-danger/60 hover:bg-danger-soft/25'
                  : entry.risk.level === 'medium'
                    ? 'border-warning/40 bg-card hover:border-warning/70 hover:bg-warning-soft/25'
                    : 'border-border-subtle bg-card hover:border-border-default hover:bg-subtle/60';

          return (
            <div
              key={entry.normalizedPath}
              role="listitem"
              data-testid="filmstrip-card"
              data-path={entry.normalizedPath}
              data-status={entry.status}
              data-risk-level={entry.risk.level}
              data-reverted={entry.reverted ? 'true' : 'false'}
              className={cn(
                'group relative flex min-w-[210px] max-w-[264px] shrink-0 flex-col justify-between gap-1.5 rounded-control border p-2',
                'transition-colors duration-fast ease-standard motion-reduce:transition-none',
                cardToneClass,
              )}
            >
              {/* 顶部区域：点击预览主按钮（文件名 + 父路径合一，绝不嵌套子按钮） + 独立单文件回退按钮 */}
              <div className="flex items-start justify-between gap-1.5">
                <button
                  type="button"
                  data-testid="filmstrip-inspect-btn"
                  title={`${en ? 'Preview: ' : '预览变更：'}${entry.normalizedPath}${entry.summary ? ` — ${entry.summary}` : ''}`}
                  onClick={() => onInspectFile?.(entry.path, entry)}
                  className={cn(
                    'flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm text-left cursor-pointer',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card',
                  )}
                >
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <span
                      data-testid="filmstrip-status-badge"
                      title={en ? ({ A: 'Added', M: 'Modified', D: 'Deleted' })[entry.status] : statusMeta.title}
                      className={cn(
                        'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm border font-mono text-ui-xs font-semibold leading-none',
                        statusMeta.badgeClass,
                      )}
                    >
                      {entry.status}
                    </span>
                    <span
                      className={cn(
                        'truncate font-mono text-xs font-medium text-fg-primary',
                        entry.reverted && 'line-through text-fg-muted',
                      )}
                    >
                      {entry.fileName}
                    </span>
                  </span>
                  <span className="block w-full truncate font-mono text-ui-xs text-fg-muted">
                    {entry.dirName || './'}
                  </span>
                </button>

                {onRevertFile && !entry.reverted ? (
                  <button
                    type="button"
                    data-testid="filmstrip-revert-file-trigger"
                    aria-label={`${en ? 'Revert' : '回退'} ${entry.normalizedPath}`}
                    title={
                      revertDisabled && revertDisabledReason
                        ? revertDisabledReason
                        : `${en ? 'Revert file: ' : '单文件回退：'}${entry.normalizedPath}`
                    }
                    disabled={!canRevertThis}
                    onClick={(event) => {
                      openerRef.current = event?.currentTarget;
                      setFeedback(null);
                      setPendingConfirm({ kind: 'file', entry });
                    }}
                    className={cn(
                      'inline-flex h-5 shrink-0 items-center gap-0.5 rounded-sm border px-1.5 text-ui-xs font-medium',
                      'transition-colors duration-fast ease-standard motion-reduce:transition-none',
                      'disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card',
                      isPendingFile
                        ? 'border-danger/50 bg-danger text-on-danger'
                        : entry.risk.level === 'high'
                          ? 'border-danger/30 bg-danger-soft text-danger hover:bg-danger hover:text-on-danger'
                          : 'border-border-subtle bg-elevated text-fg-secondary hover:border-border-strong hover:bg-subtle hover:text-fg-primary',
                    )}
                  >
                    <Undo2 className="size-3 shrink-0" aria-hidden="true" />
                    <span>{en ? (isRevertingThis ? 'Reverting' : 'Revert') : (isRevertingThis ? '回退中' : '回退')}</span>
                  </button>
                ) : null}
              </div>

              {/* 底部行：+added / -removed 等宽计数 + 敏感风险橙红徽标 */}
              <div className="flex items-center justify-between gap-1.5 pt-0.5">
                <span
                  data-testid="filmstrip-card-delta"
                  className="inline-flex items-center gap-1.5 font-mono text-ui-xs font-medium tabular-nums"
                >
                  <span className="text-success">+{entry.addedSafe}</span>
                  <span className="text-danger">-{entry.removedSafe}</span>
                </span>

                {entry.reverted ? (
                  <Badge tone="neutral" size="sm" data-testid="filmstrip-reverted-badge">
                    {en ? 'Reverted' : '已回退'}
                  </Badge>
                ) : entry.risk.isRisky ? (
                  <Badge
                    tone={entry.risk.tone}
                    size="sm"
                    data-testid="filmstrip-risk-badge"
                    title={en ? entry.risk.labelEn : entry.risk.reason}
                    className={cn(
                      'border',
                      entry.risk.level === 'high'
                        ? 'border-danger/35'
                        : 'border-warning/40',
                    )}
                  >
                    {entry.risk.level === 'high' ? (
                      <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                    )}
                    <span>{en ? entry.risk.labelEn : entry.risk.label}</span>
                  </Badge>
                ) : entry.stepSeq !== undefined ? (
                  <span className="font-mono text-ui-xs text-fg-subtle tabular-nums">
                    #{entry.stepSeq}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      ) : null}
    </section>
  );
}

export default LocalChangeFilmstrip;
