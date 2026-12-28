// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2268 > 900、RunbookPacksPage@L168 函数体 2225 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Enterprise Runbook Pack Catalog & 1-Click Safe Installer Page (`/runbook-packs`).
 *
 * Connects end-to-end with `/api/runbook-packs`:
 * - Catalog of signed enterprise automation packs (SOPs + Digital Employee specs
 *   + Trigger/Schedule templates) with category pills, search, version/SHA-256
 *   verification badges, asset counts, and declared capability surface summaries.
 * - Zero-write Preflight & 1-Click Safe Draft Installer Modal (`POST /:slug/preflight`
 *   and ADMIN-gated `POST /:slug/install`) displaying capability surface requirements,
 *   environment keys, SOP slug collision warnings, explicit draft/disabled notice,
 *   and risk acknowledgment gate when dangerous flags or high risk are declared.
 * - Install History tab (`GET /installs` with `utils/timeFormat` timestamps and
 *   created resource breakdown drawer) plus ADMIN-only Register Custom Signed Pack
 *   JSON modal (`POST /custom`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Col,
  Divider,
  Drawer,
  Empty,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  AppstoreOutlined,
  CheckCircleOutlined,
  CloudDownloadOutlined,
  CodeOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  FileTextOutlined,
  HistoryOutlined,
  InfoCircleOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { projectsApi } from '../../api/projects';
import {
  PRIMARY_CATALOG_PILL_KEYS,
  RUNBOOK_PACK_COLLISION_STRATEGIES,
  RUNBOOK_PACK_INSTALL_STATUSES,
  RUNBOOK_PACK_SCHEMA,
  SAMPLE_CUSTOM_PACK_MANIFEST,
  SHA256_HEX_RE,
  runbookPacksApi,
  type CatalogFilterPillKey,
  type ProjectOption,
  type RunbookPackCategory,
  type RunbookPackCollisionStrategy,
  type RunbookPackInstallResponse,
  type RunbookPackInstallStatus,
  type RunbookPackInstallView,
  type RunbookPackPreflightResponse,
  type RunbookPackView,
} from '../../api/runbookPacks';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import {
  MetricTile,
  PageCanvas,
  SectionBlock,
} from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatRelativeTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  categoryLabel,
  categoryTagColor,
  collisionStrategyLabel,
  countSurfaceEntries,
  installStatusLabel,
  installStatusTagColor,
  parseCustomPackManifestJson,
  riskLevelLabel,
  riskLevelTagColor,
  shortSha256,
} from './runbookPacksTypes';
import './runbook-packs.css';

const { Text } = Typography;
const { TextArea } = Input;

type ActiveTabKey = 'catalog' | 'history';
type HistoryStatusFilter = 'all' | RunbookPackInstallStatus;

function buildDefaultParams(
  pack: RunbookPackView,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const param of pack.parameters ?? []) {
    if (param.defaultValue !== undefined) {
      out[param.key] = param.defaultValue;
    } else if (param.type === 'boolean') {
      out[param.key] = false;
    }
  }
  return out;
}

function normalizeInstallParams(
  pack: RunbookPackView,
  raw: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const param of pack.parameters ?? []) {
    const val = raw[param.key];
    if (val === undefined || val === null) continue;
    if (param.type === 'boolean') {
      out[param.key] = Boolean(val);
    } else if (param.type === 'number') {
      const n = Number(val);
      if (!Number.isNaN(n) && String(val).trim() !== '') {
        out[param.key] = n;
      }
    } else {
      const s = String(val).trim();
      if (s.length > 0) {
        out[param.key] = s;
      }
    }
  }
  return out;
}

function serializePreflightInputs(opts: {
  projectId: string | null;
  slugPrefix: string;
  params: Record<string, string | number | boolean>;
}): string {
  const sortedParams: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(opts.params).sort()) {
    sortedParams[key] = opts.params[key];
  }
  return JSON.stringify({
    projectId: opts.projectId ?? null,
    slugPrefix: opts.slugPrefix,
    params: sortedParams,
  });
}

export function RunbookPacksPage() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi = useCallback((zh: string, en: string) => (isZh ? zh : en), [isZh]);

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const [activeTab, setActiveTab] = useState<ActiveTabKey>('catalog');

  // ── Catalog state ────────────────────────────────────────────────────────
  const [packs, setPacks] = useState<RunbookPackView[]>([]);
  const [allPacksSnapshot, setAllPacksSnapshot] = useState<RunbookPackView[]>(
    [],
  );
  const [packsLoading, setPacksLoading] = useState(false);
  const [packsError, setPacksError] = useState<unknown>(null);

  const [categoryFilter, setCategoryFilter] =
    useState<CatalogFilterPillKey>('all');
  const [searchText, setSearchText] = useState('');
  const [serverSearch, setServerSearch] = useState('');

  // ── Install history state ────────────────────────────────────────────────
  const [installs, setInstalls] = useState<RunbookPackInstallView[]>([]);
  const [installsTotal, setInstallsTotal] = useState(0);
  const [installsLoading, setInstallsLoading] = useState(false);
  const [installsError, setInstallsError] = useState<unknown>(null);
  const [historyPackFilter, setHistoryPackFilter] = useState<
    string | undefined
  >(undefined);
  const [historyStatusFilter, setHistoryStatusFilter] =
    useState<HistoryStatusFilter>('all');

  // ── Projects enrichment ──────────────────────────────────────────────────
  const [projects, setProjects] = useState<ProjectOption[]>([]);

  // ── Pack inspector drawer ────────────────────────────────────────────────
  const [inspectPack, setInspectPack] = useState<RunbookPackView | null>(null);

  // ── Install record detail drawer ─────────────────────────────────────────
  const [inspectInstall, setInspectInstall] =
    useState<RunbookPackInstallView | null>(null);

  // ── Preflight & 1-Click Safe Installer modal ─────────────────────────────
  const [installerPack, setInstallerPack] = useState<RunbookPackView | null>(
    null,
  );
  const [preflightData, setPreflightData] =
    useState<RunbookPackPreflightResponse | null>(null);
  const [preflightFingerprint, setPreflightFingerprint] = useState<
    string | null
  >(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<unknown>(null);

  const [installProjectId, setInstallProjectId] = useState<string | null>(null);
  const [installSlugPrefix, setInstallSlugPrefix] = useState('');
  const [installCollisionStrategy, setInstallCollisionStrategy] =
    useState<RunbookPackCollisionStrategy>('fail');
  const [installParamValues, setInstallParamValues] = useState<
    Record<string, string | number | boolean>
  >({});
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installResult, setInstallResult] =
    useState<RunbookPackInstallResponse | null>(null);

  // ── Register Custom Pack modal (ADMIN) ───────────────────────────────────
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customJsonText, setCustomJsonText] = useState('');
  const [customExpectedSha256, setCustomExpectedSha256] = useState('');
  const [customSubmitting, setCustomSubmitting] = useState(false);

  // ── Race guards & abort controllers ──────────────────────────────────────
  const packsGuard = useRaceGuard();
  const installsGuard = useRaceGuard();
  const preflightGuard = useRaceGuard();
  const packsAbortRef = useRef<AbortController | null>(null);
  const installsAbortRef = useRef<AbortController | null>(null);
  const preflightAbortRef = useRef<AbortController | null>(null);

  const projectsMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  const loadPacks = useCallback(async () => {
    packsAbortRef.current?.abort();
    const controller = new AbortController();
    packsAbortRef.current = controller;
    const seq = packsGuard.next();

    setPacksLoading(true);
    setPacksError(null);
    try {
      const query =
        categoryFilter === 'all'
          ? { search: serverSearch || undefined }
          : categoryFilter === 'custom'
            ? {
                source: 'custom' as const,
                search: serverSearch || undefined,
              }
            : {
                category: categoryFilter as RunbookPackCategory,
                search: serverSearch || undefined,
              };

      const res = await runbookPacksApi.listPacks(query, controller.signal);
      if (!packsGuard.isLatest(seq)) return;
      const list = Array.isArray(res?.items) ? res.items : [];
      setPacks(list);
      if (categoryFilter === 'all' && !serverSearch) {
        setAllPacksSnapshot(list);
      }
    } catch (err) {
      if (controller.signal.aborted || !packsGuard.isLatest(seq)) return;
      setPacksError(err);
    } finally {
      if (packsGuard.isLatest(seq)) {
        setPacksLoading(false);
      }
    }
  }, [categoryFilter, packsGuard, serverSearch]);

  const loadInstalls = useCallback(async () => {
    installsAbortRef.current?.abort();
    const controller = new AbortController();
    installsAbortRef.current = controller;
    const seq = installsGuard.next();

    setInstallsLoading(true);
    setInstallsError(null);
    try {
      const res = await runbookPacksApi.listInstalls(
        {
          packSlug: historyPackFilter,
          status:
            historyStatusFilter === 'all' ? undefined : historyStatusFilter,
          limit: 50,
        },
        controller.signal,
      );
      if (!installsGuard.isLatest(seq)) return;
      const list = Array.isArray(res?.items) ? res.items : [];
      setInstalls(list);
      setInstallsTotal(typeof res?.total === 'number' ? res.total : list.length);
    } catch (err) {
      if (controller.signal.aborted || !installsGuard.isLatest(seq)) return;
      setInstallsError(err);
    } finally {
      if (installsGuard.isLatest(seq)) {
        setInstallsLoading(false);
      }
    }
  }, [historyPackFilter, historyStatusFilter, installsGuard]);

  useEffect(() => {
    void loadPacks();
    return () => {
      packsAbortRef.current?.abort();
    };
  }, [loadPacks]);

  useEffect(() => {
    void loadInstalls();
    return () => {
      installsAbortRef.current?.abort();
    };
  }, [loadInstalls]);

  useEffect(() => {
    const controller = new AbortController();
    projectsApi
      .list(controller.signal)
      .then((rows) => {
        if (!Array.isArray(rows)) return;
        setProjects(rows.map((r) => ({ id: r.id, name: r.name })));
      })
      .catch(() => {
        // Non-blocking project enrichment.
      });
    return () => controller.abort();
  }, []);

  const copySha256 = useCallback(
    async (hash: string) => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(hash);
          message.success(
            bi('已复制完整 SHA-256 摘要', 'Copied full SHA-256 digest'),
          );
          return;
        }
      } catch {
        // Fall through to info fallback.
      }
      message.info(hash);
    },
    [bi],
  );

  // ── Category pill counts & visible pills ─────────────────────────────────
  const countSource = allPacksSnapshot.length > 0 ? allPacksSnapshot : packs;

  const pillCounts = useMemo(() => {
    const counts: Record<CatalogFilterPillKey, number> = {
      all: countSource.length,
      sre: 0,
      release: 0,
      database: 0,
      security: 0,
      platform: 0,
      custom: 0,
    };
    for (const pack of countSource) {
      if (pack.category in counts) {
        counts[pack.category] += 1;
      }
      if (pack.isCustom || pack.source === 'custom') {
        if (pack.category !== 'custom') {
          counts.custom += 1;
        }
      }
    }
    return counts;
  }, [countSource]);

  const visibleCategoryPills = useMemo<CatalogFilterPillKey[]>(() => {
    const pills: CatalogFilterPillKey[] = [...PRIMARY_CATALOG_PILL_KEYS];
    if (pillCounts.platform > 0 || categoryFilter === 'platform') {
      pills.splice(pills.length - 1, 0, 'platform');
    }
    return pills;
  }, [categoryFilter, pillCounts.platform]);

  const filteredPacks = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return packs.filter((pack) => {
      if (categoryFilter === 'custom') {
        if (
          !pack.isCustom &&
          pack.source !== 'custom' &&
          pack.category !== 'custom'
        ) {
          return false;
        }
      } else if (
        categoryFilter !== 'all' &&
        pack.category !== categoryFilter
      ) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        pack.name,
        pack.slug,
        pack.description,
        pack.version,
        pack.manifestSha256,
        ...(pack.tags ?? []),
        ...(pack.requiredCapabilities ?? []),
        ...(pack.declaredSurface?.tools ?? []),
        ...(pack.declaredSurface?.envKeys ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [categoryFilter, packs, searchText]);

  const kpiStats = useMemo(() => {
    const basis = countSource;
    let verifiedCount = 0;
    let customCount = 0;
    let totalAssets = 0;
    for (const p of basis) {
      if (p.verified) verifiedCount += 1;
      if (p.isCustom || p.source === 'custom') customCount += 1;
      totalAssets +=
        (p.sopCount ?? 0) +
        (p.roleSpecCount ?? 0) +
        (p.triggerTemplateCount ?? 0);
    }
    return {
      totalPacks: basis.length,
      verifiedCount,
      customCount,
      totalAssets,
    };
  }, [countSource]);

  // ── Preflight & Installer handlers ───────────────────────────────────────
  const executePreflight = useCallback(
    async (
      pack: RunbookPackView,
      opts: {
        projectId: string | null;
        slugPrefix: string;
        paramValues: Record<string, string | number | boolean>;
      },
    ) => {
      preflightAbortRef.current?.abort();
      const controller = new AbortController();
      preflightAbortRef.current = controller;
      const seq = preflightGuard.next();

      setPreflightLoading(true);
      setPreflightError(null);
      try {
        const snapshotFingerprint = serializePreflightInputs({
          projectId: opts.projectId,
          slugPrefix: opts.slugPrefix,
          params: opts.paramValues,
        });
        const normalizedParams = normalizeInstallParams(pack, opts.paramValues);
        const res = await runbookPacksApi.preflightPack(
          pack.slug,
          {
            projectId: opts.projectId,
            slugPrefix: opts.slugPrefix.trim() || undefined,
            params:
              Object.keys(normalizedParams).length > 0
                ? normalizedParams
                : undefined,
          },
          controller.signal,
        );
        if (!preflightGuard.isLatest(seq)) return;
        setPreflightData(res);
        setPreflightFingerprint(snapshotFingerprint);
      } catch (err) {
        if (controller.signal.aborted || !preflightGuard.isLatest(seq)) return;
        setPreflightError(err);
      } finally {
        if (preflightGuard.isLatest(seq)) {
          setPreflightLoading(false);
        }
      }
    },
    [preflightGuard],
  );

  const openPreflightModal = useCallback(
    (pack: RunbookPackView) => {
      const defaults = buildDefaultParams(pack);
      setInstallerPack(pack);
      setPreflightData(null);
      setPreflightFingerprint(null);
      setPreflightError(null);
      setInstallProjectId(null);
      setInstallSlugPrefix('');
      setInstallCollisionStrategy('fail');
      setInstallParamValues(defaults);
      setRiskAcknowledged(false);
      setInstallResult(null);
      void executePreflight(pack, {
        projectId: null,
        slugPrefix: '',
        paramValues: defaults,
      });
    },
    [executePreflight],
  );

  const closePreflightModal = useCallback(() => {
    preflightAbortRef.current?.abort();
    setInstallerPack(null);
    setPreflightData(null);
    setPreflightFingerprint(null);
    setPreflightError(null);
    setInstallResult(null);
  }, []);

  const handleRerunPreflight = useCallback(() => {
    if (!installerPack) return;
    setInstallResult(null);
    void executePreflight(installerPack, {
      projectId: installProjectId,
      slugPrefix: installSlugPrefix,
      paramValues: installParamValues,
    });
  }, [
    executePreflight,
    installParamValues,
    installProjectId,
    installSlugPrefix,
    installerPack,
  ]);

  const currentPreflightFingerprint = useMemo(
    () =>
      serializePreflightInputs({
        projectId: installProjectId,
        slugPrefix: installSlugPrefix,
        params: installParamValues,
      }),
    [installParamValues, installProjectId, installSlugPrefix],
  );

  const isPreflightStale = useMemo(
    () =>
      Boolean(
        preflightData &&
          preflightFingerprint !== null &&
          currentPreflightFingerprint !== preflightFingerprint,
      ),
    [currentPreflightFingerprint, preflightData, preflightFingerprint],
  );

  const installDisabledReason = useMemo(() => {
    if (!isAdmin) {
      return bi(
        '仅管理员 (ADMIN) 可执行安全安装操作',
        'Administrator (ADMIN) role is required to install runbook packs',
      );
    }
    if (installResult) {
      return bi(
        '本次会话已完成安装，请重新预检或关闭弹窗',
        'Pack already installed in this session. Re-run preflight or close modal.',
      );
    }
    if (preflightLoading || !preflightData) {
      return bi(
        '请等待预检完成',
        'Waiting for preflight check to complete',
      );
    }
    if (isPreflightStale) {
      return bi(
        '安装参数已变更，请先点击「重新预检」后再执行安装',
        'Install options changed since the last preflight. Re-run preflight before installing.',
      );
    }
    if (!preflightData.manifestVerified) {
      return bi(
        'Manifest 摘要校验未通过，已阻断安装',
        'Manifest digest verification failed; installation is blocked',
      );
    }
    if ((preflightData.missingRequiredParams?.length ?? 0) > 0) {
      return bi(
        '请补齐所有必填模板参数后重新预检',
        'Fill in all required pack parameters and re-run preflight',
      );
    }
    if (
      (preflightData.sopSlugCollisions?.length ?? 0) > 0 &&
      installCollisionStrategy === 'fail'
    ) {
      return bi(
        '检测到 SOP 标识冲突：请切换冲突策略（suffix / skip）或填写前缀并重新预检',
        'SOP slug collision detected: choose suffix/skip collision strategy or set a slug prefix and re-run preflight',
      );
    }
    if (preflightData.requiresRiskAck && !riskAcknowledged) {
      return bi(
        '该运行手册包声明了高风险权限面，请先勾选风险确认',
        'This pack declares elevated capability surface risk; acknowledge risk before installing',
      );
    }
    return '';
  }, [
    bi,
    installCollisionStrategy,
    installResult,
    isAdmin,
    isPreflightStale,
    preflightData,
    preflightLoading,
    riskAcknowledged,
  ]);

  const handleConfirmInstall = useCallback(async () => {
    if (!installerPack || !isAdmin || installDisabledReason) return;
    setInstalling(true);
    try {
      const normalizedParams = normalizeInstallParams(
        installerPack,
        installParamValues,
      );
      const res = await runbookPacksApi.installPack(installerPack.slug, {
        projectId: installProjectId,
        slugPrefix: installSlugPrefix.trim() || undefined,
        params:
          Object.keys(normalizedParams).length > 0
            ? normalizedParams
            : undefined,
        collisionStrategy: installCollisionStrategy,
        acknowledgeRisk: preflightData?.requiresRiskAck
          ? riskAcknowledged
          : undefined,
      });
      setInstallResult(res);
      message.success(
        bi(
          `运行手册包「${installerPack.name}」已以草稿/停用安全模式安装`,
          `Runbook pack "${installerPack.name}" installed in safe draft/disabled mode`,
        ),
      );
      void loadPacks();
      void loadInstalls();
    } catch (err) {
      showApiError(
        err,
        bi('安装运行手册包失败', 'Failed to install runbook pack'),
      );
    } finally {
      setInstalling(false);
    }
  }, [
    bi,
    installCollisionStrategy,
    installDisabledReason,
    installParamValues,
    installProjectId,
    installSlugPrefix,
    installerPack,
    isAdmin,
    loadInstalls,
    loadPacks,
    preflightData?.requiresRiskAck,
    riskAcknowledged,
  ]);

  // ── Register Custom Pack handlers ────────────────────────────────────────
  const parsedCustomManifest = useMemo(
    () => parseCustomPackManifestJson(customJsonText),
    [customJsonText],
  );

  const expectedShaValid = useMemo(() => {
    const trimmed = customExpectedSha256.trim();
    if (!trimmed) return true;
    return SHA256_HEX_RE.test(trimmed);
  }, [customExpectedSha256]);

  const handleOpenCustomModal = useCallback(() => {
    if (!isAdmin) return;
    setCustomModalOpen(true);
  }, [isAdmin]);

  const handleLoadSampleManifest = useCallback(() => {
    setCustomJsonText(JSON.stringify(SAMPLE_CUSTOM_PACK_MANIFEST, null, 2));
    setCustomExpectedSha256('');
  }, []);

  const handleFormatCustomJson = useCallback(() => {
    const res = parseCustomPackManifestJson(customJsonText);
    if (!res.ok) {
      message.warning(bi(res.errorZh, res.errorEn));
      return;
    }
    setCustomJsonText(JSON.stringify(res.manifest, null, 2));
  }, [bi, customJsonText]);

  const handleRegisterCustomPack = useCallback(async () => {
    if (!isAdmin) return;
    if (!parsedCustomManifest.ok) {
      message.warning(
        bi(parsedCustomManifest.errorZh, parsedCustomManifest.errorEn),
      );
      return;
    }
    if (!expectedShaValid) {
      message.warning(
        bi(
          '预期 SHA-256 必须为 64 位十六进制字符串',
          'Expected SHA-256 digest must be a 64-character hex string',
        ),
      );
      return;
    }

    setCustomSubmitting(true);
    try {
      const created = await runbookPacksApi.registerCustomPack({
        manifest: parsedCustomManifest.manifest,
        expectedManifestSha256: customExpectedSha256.trim() || undefined,
      });
      message.success(
        bi(
          `自定义运行手册包「${created.name}」已注册并签名校验通过 (${shortSha256(created.manifestSha256)})`,
          `Custom runbook pack "${created.name}" registered and verified (${shortSha256(created.manifestSha256)})`,
        ),
      );
      setCustomModalOpen(false);
      setCustomJsonText('');
      setCustomExpectedSha256('');
      setCategoryFilter('all');
      setServerSearch('');
      void loadPacks();
    } catch (err) {
      showApiError(
        err,
        bi('注册自定义运行手册包失败', 'Failed to register custom runbook pack'),
      );
    } finally {
      setCustomSubmitting(false);
    }
  }, [
    bi,
    customExpectedSha256,
    expectedShaValid,
    isAdmin,
    loadPacks,
    parsedCustomManifest,
  ]);

  // ── Install History table columns ────────────────────────────────────────
  const installColumns: TableProps<RunbookPackInstallView>['columns'] = useMemo(
    () => [
      {
        title: bi('运行手册包', 'Runbook Pack'),
        key: 'pack',
        render: (_, row) => (
          <Space orientation="vertical" size={2}>
            <Space size={6} wrap>
              <Text strong>{row.packSlug}</Text>
              <Tag>v{row.packVersion}</Tag>
            </Space>
            <Tooltip title={row.manifestSha256}>
              <span className="acf-rp-card-slug">
                sha256:{shortSha256(row.manifestSha256)}
              </span>
            </Tooltip>
          </Space>
        ),
      },
      {
        title: bi('状态', 'Status'),
        dataIndex: 'status',
        key: 'status',
        width: 170,
        render: (status: RunbookPackInstallStatus) => (
          <Tag color={installStatusTagColor(status)}>
            {installStatusLabel(status, bi)}
          </Tag>
        ),
      },
      {
        title: bi('已生成安全草稿资源', 'Created Safe Draft Resources'),
        key: 'resources',
        render: (_, row) => {
          const res = row.createdResources;
          const sopCount = res?.sops?.length ?? 0;
          const roleCount = res?.roleSpecs?.length ?? 0;
          const trigCount = res?.triggerTemplates?.length ?? 0;
          const modeLabel =
            res?.sopPersistenceMode === 'persisted'
              ? bi('已落库草稿', 'Persisted Draft')
              : bi('规划清单', 'Plan Only');
          return (
            <Space wrap size={6}>
              <Tag icon={<FileTextOutlined />} color="blue">
                {sopCount} {bi('SOP (草稿)', 'SOPs (draft)')}
              </Tag>
              <Tag icon={<RobotOutlined />} color="purple">
                {roleCount} {bi('数字员工规格', 'Role Specs')}
              </Tag>
              <Tag icon={<ThunderboltOutlined />} color="default">
                {trigCount} {bi('触发器 (停用)', 'Triggers (disabled)')}
              </Tag>
              <Tag>{modeLabel}</Tag>
            </Space>
          );
        },
      },
      {
        title: bi('项目作用域', 'Project Scope'),
        dataIndex: 'projectId',
        key: 'projectId',
        width: 160,
        render: (projectId: string | null) =>
          projectId ? (
            <Text>{projectsMap.get(projectId) ?? projectId}</Text>
          ) : (
            <Text type="secondary">{bi('全局', 'Global')}</Text>
          ),
      },
      {
        title: bi('安装时间', 'Installed At'),
        dataIndex: 'installedAt',
        key: 'installedAt',
        width: 210,
        render: (val: string) => (
          <Space orientation="vertical" size={0}>
            <Text>{formatDateTime(val)}</Text>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {formatRelativeTime(val)}
            </Text>
          </Space>
        ),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        width: 110,
        render: (_, row) => (
          <Button
            size="small"
            icon={<EyeOutlined />}
            onClick={() => setInspectInstall(row)}
          >
            {bi('详情', 'Details')}
          </Button>
        ),
      },
    ],
    [bi, projectsMap],
  );

  const packSlugOptions = useMemo(() => {
    const slugs = new Set<string>();
    for (const p of countSource) slugs.add(p.slug);
    for (const inst of installs) slugs.add(inst.packSlug);
    return Array.from(slugs)
      .sort()
      .map((slug) => ({ label: slug, value: slug }));
  }, [countSource, installs]);

  const registerBtn = (
    <Tooltip
      title={
        isAdmin
          ? ''
          : bi(
              '仅管理员 (ADMIN) 可注册自定义签名运行手册包',
              'Administrator (ADMIN) role is required to register custom signed runbook packs',
            )
      }
    >
      <span>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={!isAdmin}
          onClick={handleOpenCustomModal}
          data-testid="register-custom-pack-btn"
        >
          {bi('注册自定义包', 'Register Custom Pack')}
        </Button>
      </span>
    </Tooltip>
  );

  return (
    <PageCanvas testId="runbook-packs-page">
      <div className="acf-runbook-packs-page">
        <PageHeader
          title={bi('企业运行手册包目录', 'Enterprise Runbook Pack Catalog')}
          description={bi(
            '可移植的企业级自动化组合包（SOP 模板 + 数字员工职责规格 + 触发器/调度模板），支持无写入预检与一键安全草稿安装。',
            'Portable enterprise automation bundles (SOP templates + Digital Employee role specs + trigger/schedule templates) with zero-write preflight and 1-click safe draft installation.',
          )}
          extra={
            <Space wrap>
              <Button
                icon={<ReloadOutlined />}
                loading={packsLoading || installsLoading}
                onClick={() => {
                  void loadPacks();
                  void loadInstalls();
                }}
                data-testid="refresh-runbook-packs-btn"
              >
                {bi('刷新', 'Refresh')}
              </Button>
              {registerBtn}
            </Space>
          }
        />

        {/* KPI summary row */}
        <Row gutter={[16, 16]}>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="kpi-total-packs"
              label={bi('可用运行手册包', 'Available Packs')}
              value={kpiStats.totalPacks}
              icon={<AppstoreOutlined />}
              hint={bi(
                `内置 ${kpiStats.totalPacks - kpiStats.customCount} · 自定义 ${kpiStats.customCount}`,
                `Built-in ${kpiStats.totalPacks - kpiStats.customCount} · Custom ${kpiStats.customCount}`,
              )}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="kpi-verified-packs"
              label={bi('SHA-256 校验通过', 'SHA-256 Verified')}
              value={kpiStats.verifiedCount}
              icon={<SafetyCertificateOutlined />}
              hint={bi(
                '全部支持签名摘要校验',
                'Signed manifest integrity verified',
              )}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="kpi-bundled-assets"
              label={bi('预置自动化资产', 'Bundled Automation Assets')}
              value={kpiStats.totalAssets}
              icon={<FileTextOutlined />}
              hint={bi(
                'SOP + 数字员工 + 触发器模板',
                'SOPs + Role Specs + Triggers',
              )}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <MetricTile
              testId="kpi-install-records"
              label={bi('安全安装记录', 'Recorded Installs')}
              value={installsTotal}
              icon={<HistoryOutlined />}
              hint={bi(
                '所有资源默认草稿/停用态',
                'All resources start draft/disabled',
              )}
            />
          </Col>
        </Row>

        {/* Main Tabs: Catalog vs Install History */}
        <Tabs
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key as ActiveTabKey)}
          items={[
            {
              key: 'catalog',
              label: (
                <Space size={6}>
                  <AppstoreOutlined />
                  <span>{bi('自动化包目录', 'Automation Pack Catalog')}</span>
                </Space>
              ),
              children: (
                <SectionBlock plain testId="runbook-pack-catalog-section">
                  {/* Category pills & Search */}
                  <div className="acf-rp-toolbar">
                    <div
                      className="acf-rp-category-pills"
                      role="group"
                      aria-label={bi('按类别筛选运行手册包', 'Filter runbook packs by category')}
                    >
                      {visibleCategoryPills.map((pillKey) => {
                        const active = categoryFilter === pillKey;
                        return (
                          <button
                            key={pillKey}
                            type="button"
                            className={`acf-rp-pill${active ? ' acf-rp-pill--active' : ''}`}
                            aria-pressed={active}
                            data-testid={`category-pill-${pillKey}`}
                            onClick={() => setCategoryFilter(pillKey)}
                          >
                            <span>{categoryLabel(pillKey, bi)}</span>
                            <span className="acf-rp-pill-count">
                              {pillCounts[pillKey] ?? 0}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="acf-rp-search-wrap">
                      <Input
                        allowClear
                        value={searchText}
                        onChange={(e) => {
                          const next = e.target.value;
                          setSearchText(next);
                          if (!next.trim() && serverSearch) {
                            setServerSearch('');
                          }
                        }}
                        onPressEnter={() => setServerSearch(searchText.trim())}
                        placeholder={bi(
                          '搜索包名、标识、标签、工具或环境变量...',
                          'Search pack name, slug, tags, tools, or env keys...',
                        )}
                        prefix={<SearchOutlined />}
                        data-testid="pack-search-input"
                      />
                    </div>
                  </div>

                  {packsError ? (
                    <div style={{ marginTop: 16 }}>
                      <StateError
                        error={packsError}
                        onRetry={() => void loadPacks()}
                      />
                    </div>
                  ) : packsLoading && packs.length === 0 ? (
                    <div style={{ padding: 48, textAlign: 'center' }}>
                      <Spin />
                    </div>
                  ) : filteredPacks.length === 0 ? (
                    <div style={{ padding: 48 }}>
                      <Empty
                        description={bi(
                          '当前筛选条件下暂无匹配的运行手册包',
                          'No runbook packs match the current filter',
                        )}
                      />
                    </div>
                  ) : (
                    <div
                      className="acf-rp-grid"
                      style={{ marginTop: 16 }}
                      data-testid="runbook-pack-grid"
                    >
                      {filteredPacks.map((pack) => {
                        const tools = pack.declaredSurface?.tools ?? [];
                        const envKeys = pack.declaredSurface?.envKeys ?? [];
                        const egressHosts =
                          pack.declaredSurface?.egressHosts ?? [];
                        const dangerousFlags =
                          pack.declaredSurface?.dangerousFlags ?? [];
                        const surfaceTotal = countSurfaceEntries(
                          pack.declaredSurface,
                        );

                        return (
                          <article
                            key={pack.slug}
                            className="acf-rp-card"
                            data-testid={`pack-card-${pack.slug}`}
                          >
                            <div className="acf-rp-card-top">
                              <div className="acf-rp-card-title-group">
                                <h3 className="acf-rp-card-title">
                                  {pack.name}
                                </h3>
                                <span className="acf-rp-card-slug">
                                  {pack.slug}
                                </span>
                              </div>
                              <Space size={4} wrap>
                                <Tag color={categoryTagColor(pack.category)}>
                                  {categoryLabel(pack.category, bi)}
                                </Tag>
                                <Tag>v{pack.version}</Tag>
                                {pack.isCustom || pack.source === 'custom' ? (
                                  <Tag color="geekblue">
                                    {bi('自定义', 'Custom')}
                                  </Tag>
                                ) : null}
                              </Space>
                            </div>

                            <p className="acf-rp-card-desc">
                              {pack.description}
                            </p>

                            {/* Signed SHA-256 fingerprint */}
                            <div className="acf-rp-signature-row">
                              <Tooltip
                                title={bi(
                                  `完整 Manifest SHA-256：${pack.manifestSha256}`,
                                  `Full Manifest SHA-256: ${pack.manifestSha256}`,
                                )}
                              >
                                <span
                                  className={`acf-rp-hash-chip${pack.verified ? ' acf-rp-hash-chip--verified' : ''}`}
                                  data-testid={`pack-sha-${pack.slug}`}
                                >
                                  <SafetyCertificateOutlined />
                                  <span>
                                    sha256:{shortSha256(pack.manifestSha256)}
                                  </span>
                                </span>
                              </Tooltip>
                              <Tooltip
                                title={bi('复制 SHA-256 摘要', 'Copy SHA-256 digest')}
                              >
                                <Button
                                  type="text"
                                  size="small"
                                  icon={<CopyOutlined />}
                                  aria-label={bi(
                                    `复制 ${pack.name} 的 SHA-256 摘要`,
                                    `Copy SHA-256 digest for ${pack.name}`,
                                  )}
                                  onClick={() =>
                                    void copySha256(pack.manifestSha256)
                                  }
                                />
                              </Tooltip>
                              {pack.verified ? (
                                <Tag
                                  icon={<CheckCircleOutlined />}
                                  color="success"
                                >
                                  {bi('已签名校验', 'Signed')}
                                </Tag>
                              ) : (
                                <Tag
                                  icon={<WarningOutlined />}
                                  color="warning"
                                >
                                  {bi('未校验', 'Unverified')}
                                </Tag>
                              )}
                            </div>

                            {/* Included asset counts */}
                            <div className="acf-rp-counts-row">
                              <div className="acf-rp-count-cell">
                                <span className="acf-rp-count-num">
                                  {pack.sopCount}
                                </span>
                                <span className="acf-rp-count-label">
                                  {bi('SOP 模板', 'SOP Templates')}
                                </span>
                              </div>
                              <div className="acf-rp-count-cell">
                                <span className="acf-rp-count-num">
                                  {pack.roleSpecCount}
                                </span>
                                <span className="acf-rp-count-label">
                                  {bi('数字员工规格', 'Role Specs')}
                                </span>
                              </div>
                              <div className="acf-rp-count-cell">
                                <span className="acf-rp-count-num">
                                  {pack.triggerTemplateCount}
                                </span>
                                <span className="acf-rp-count-label">
                                  {bi('触发器模板', 'Triggers')}
                                </span>
                              </div>
                            </div>

                            {/* Capability surface summary */}
                            <div className="acf-rp-surface-summary">
                              <div className="acf-rp-surface-summary-head">
                                <span>
                                  {bi('声明权限面摘要', 'Capability Surface Summary')}
                                </span>
                                <Space size={4}>
                                  <Tag>
                                    {surfaceTotal} {bi('项', 'items')}
                                  </Tag>
                                  {dangerousFlags.length > 0 ? (
                                    <Tag color="error">
                                      {dangerousFlags.length}{' '}
                                      {bi('高危标记', 'elevated')}
                                    </Tag>
                                  ) : null}
                                </Space>
                              </div>
                              <div className="acf-rp-chip-list">
                                {tools.slice(0, 3).map((tool) => (
                                  <span
                                    key={`t-${tool}`}
                                    className="acf-rp-mono-pill"
                                  >
                                    {tool}
                                  </span>
                                ))}
                                {envKeys.slice(0, 2).map((envKey) => (
                                  <span
                                    key={`e-${envKey}`}
                                    className="acf-rp-mono-pill acf-rp-mono-pill--warn"
                                  >
                                    ENV:{envKey}
                                  </span>
                                ))}
                                {dangerousFlags.slice(0, 2).map((flag) => (
                                  <span
                                    key={`d-${flag}`}
                                    className="acf-rp-mono-pill acf-rp-mono-pill--danger"
                                  >
                                    {flag}
                                  </span>
                                ))}
                                {egressHosts.length > 0 ? (
                                  <span className="acf-rp-mono-pill">
                                    {bi(
                                      `外联 ${egressHosts.length} 域名`,
                                      `${egressHosts.length} egress host(s)`,
                                    )}
                                  </span>
                                ) : null}
                                {surfaceTotal === 0 ? (
                                  <Text type="secondary" style={{ fontSize: 12 }}>
                                    {bi('无额外权限面声明', 'No additional surface declarations')}
                                  </Text>
                                ) : null}
                              </div>
                            </div>

                            {/* Card Footer */}
                            <div className="acf-rp-card-footer">
                              <span className="acf-rp-install-meta">
                                {bi(
                                  `已安装 ${pack.installCount} 次`,
                                  `${pack.installCount} install(s)`,
                                )}
                                {pack.lastInstalledAt
                                  ? ` · ${formatRelativeTime(pack.lastInstalledAt)}`
                                  : ''}
                              </span>
                              <Space size={8}>
                                <Button
                                  size="small"
                                  icon={<EyeOutlined />}
                                  onClick={() => setInspectPack(pack)}
                                  data-testid={`inspect-pack-${pack.slug}`}
                                >
                                  {bi('清单', 'Manifest')}
                                </Button>
                                <Button
                                  type="primary"
                                  size="small"
                                  icon={<CloudDownloadOutlined />}
                                  onClick={() => openPreflightModal(pack)}
                                  data-testid={`preflight-pack-${pack.slug}`}
                                >
                                  {bi('预检与安装', 'Preflight & Install')}
                                </Button>
                              </Space>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </SectionBlock>
              ),
            },
            {
              key: 'history',
              label: (
                <Space size={6}>
                  <HistoryOutlined />
                  <span>{bi('安装历史', 'Install History')}</span>
                  <Badge count={installsTotal} showZero color="blue" />
                </Space>
              ),
              children: (
                <SectionBlock
                  title={bi('运行手册包安装记录', 'Runbook Pack Install History')}
                  description={bi(
                    '完整追踪每次安装的 Manifest SHA-256 摘要、执行人、时间与生成的草稿/停用资源清单。',
                    'Audit trail of every installation including manifest SHA-256 digest, operator, timestamps, and created draft/disabled resources.',
                  )}
                  testId="runbook-pack-history-section"
                >
                  <div className="acf-rp-history-toolbar">
                    <Space wrap>
                      <Select
                        allowClear
                        style={{ minWidth: 220 }}
                        placeholder={bi('按运行手册包筛选', 'Filter by pack slug')}
                        value={historyPackFilter}
                        onChange={(val) => setHistoryPackFilter(val)}
                        options={packSlugOptions}
                      />
                      <Select
                        style={{ minWidth: 170 }}
                        value={historyStatusFilter}
                        onChange={(val) => setHistoryStatusFilter(val)}
                        options={[
                          { label: bi('全部状态', 'All Statuses'), value: 'all' },
                          ...RUNBOOK_PACK_INSTALL_STATUSES.map((s) => ({
                            label: installStatusLabel(s, bi),
                            value: s,
                          })),
                        ]}
                      />
                    </Space>
                    <Button
                      icon={<ReloadOutlined />}
                      loading={installsLoading}
                      onClick={() => void loadInstalls()}
                    >
                      {bi('刷新记录', 'Refresh History')}
                    </Button>
                  </div>

                  {installsError ? (
                    <StateError
                      error={installsError}
                      onRetry={() => void loadInstalls()}
                    />
                  ) : (
                    <Table<RunbookPackInstallView>
                      rowKey="id"
                      columns={installColumns}
                      dataSource={installs}
                      loading={installsLoading}
                      pagination={{ pageSize: 10, hideOnSinglePage: true }}
                      scroll={{ x: 860 }}
                      locale={{
                        emptyText: bi(
                          '暂无运行手册包安装记录',
                          'No runbook pack install records yet',
                        ),
                      }}
                    />
                  )}
                </SectionBlock>
              ),
            },
          ]}
        />
      </div>

      {/* ── Preflight & 1-Click Safe Draft Installer Modal ─────────────────── */}
      <Modal
        open={Boolean(installerPack)}
        onCancel={closePreflightModal}
        width={820}
        destroyOnHidden
        title={
          installerPack ? (
            <Space wrap>
              <SafetyCertificateOutlined />
              <span>
                {bi(
                  `安全预检与一键安装：${installerPack.name}`,
                  `Preflight & Safe Draft Installer: ${installerPack.name}`,
                )}
              </span>
              <Tag>v{installerPack.version}</Tag>
            </Space>
          ) : null
        }
        footer={
          <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
            <Button onClick={closePreflightModal}>
              {bi('关闭', 'Close')}
            </Button>
            <Space wrap>
              <Button
                icon={<ReloadOutlined />}
                loading={preflightLoading}
                onClick={handleRerunPreflight}
                data-testid="rerun-preflight-btn"
              >
                {bi('重新预检', 'Re-run Preflight')}
              </Button>
              <Tooltip title={installDisabledReason}>
                <span>
                  <Button
                    type="primary"
                    icon={
                      isAdmin ? <CloudDownloadOutlined /> : <LockOutlined />
                    }
                    loading={installing}
                    disabled={Boolean(installDisabledReason)}
                    onClick={() => void handleConfirmInstall()}
                    data-testid="confirm-install-pack-btn"
                  >
                    {bi(
                      '安全草稿安装 (Safe Draft)',
                      'Install Pack (Safe Draft)',
                    )}
                  </Button>
                </span>
              </Tooltip>
            </Space>
          </Space>
        }
      >
        {installerPack ? (
          <div className="acf-rp-modal-stack" data-testid="preflight-modal-body">
            {/* Explicit safe-draft notice */}
            <div
              className="acf-rp-draft-notice"
              role="note"
              data-testid="safe-draft-notice"
            >
              <InfoCircleOutlined style={{ marginTop: 3, flexShrink: 0 }} />
              <div>
                <strong>
                  {bi(
                    '安全默认保障：安装的 SOP 与触发器默认以草稿/停用状态创建。',
                    'Safe Default Guarantee: Installed SOPs/triggers start in draft/disabled state.',
                  )}
                </strong>
                <div>
                  {preflightData?.draftNotice
                    ? preflightData.draftNotice
                    : bi(
                        '预检阶段执行零数据库写入，安装后所有资产均需人工复核再启用。',
                        'Preflight performs zero database writes. Review generated drafts and enable triggers manually after verification.',
                      )}
                </div>
              </div>
            </div>

            {/* Install options & parameter overrides */}
            <div className="acf-rp-options-grid">
              <div className="acf-rp-field">
                <label
                  className="acf-rp-field-label"
                  htmlFor="acf-rp-project-select"
                >
                  {bi('目标项目 (可选)', 'Target Project (Optional)')}
                </label>
                <Select
                  id="acf-rp-project-select"
                  allowClear
                  placeholder={bi('全局作用域', 'Global scope')}
                  value={installProjectId ?? undefined}
                  onChange={(val) => setInstallProjectId(val ?? null)}
                  options={projects.map((p) => ({
                    label: p.name,
                    value: p.id,
                  }))}
                />
              </div>

              <div className="acf-rp-field">
                <label
                  className="acf-rp-field-label"
                  htmlFor="acf-rp-slug-prefix"
                >
                  {bi('SOP 标识前缀 (避免冲突)', 'SOP Slug Prefix (Collision Avoidance)')}
                </label>
                <Input
                  id="acf-rp-slug-prefix"
                  value={installSlugPrefix}
                  onChange={(e) => setInstallSlugPrefix(e.target.value)}
                  placeholder={bi('例如 prod- 或 team-a-', 'e.g. prod- or team-a-')}
                  data-testid="install-slug-prefix-input"
                />
              </div>

              <div className="acf-rp-field">
                <label
                  className="acf-rp-field-label"
                  htmlFor="acf-rp-collision-strategy"
                >
                  {bi('SOP 标识冲突策略', 'SOP Slug Collision Strategy')}
                </label>
                <Select
                  id="acf-rp-collision-strategy"
                  value={installCollisionStrategy}
                  onChange={(val) => setInstallCollisionStrategy(val)}
                  data-testid="collision-strategy-select"
                  options={RUNBOOK_PACK_COLLISION_STRATEGIES.map((st) => ({
                    label: collisionStrategyLabel(st, bi),
                    value: st,
                  }))}
                />
              </div>
            </div>

            {(installerPack.parameters?.length ?? 0) > 0 ? (
              <div className="acf-rp-options-grid">
                {installerPack.parameters.map((param) => {
                  const val = installParamValues[param.key];
                  return (
                    <div key={param.key} className="acf-rp-field">
                      <span className="acf-rp-field-label">
                        {param.label} ({param.key})
                        {param.required ? ' *' : ''}
                      </span>
                      {param.type === 'boolean' ? (
                        <Switch
                          checked={Boolean(val)}
                          onChange={(checked) =>
                            setInstallParamValues((prev) => ({
                              ...prev,
                              [param.key]: checked,
                            }))
                          }
                        />
                      ) : (
                        <Input
                          value={val !== undefined ? String(val) : ''}
                          placeholder={
                            param.example !== undefined
                              ? String(param.example)
                              : param.description
                          }
                          onChange={(e) =>
                            setInstallParamValues((prev) => ({
                              ...prev,
                              [param.key]: e.target.value,
                            }))
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {/* Preflight results */}
            {preflightError ? (
              <StateError
                error={preflightError}
                onRetry={handleRerunPreflight}
              />
            ) : preflightLoading ? (
              <div style={{ padding: 32, textAlign: 'center' }}>
                <Space orientation="vertical" size={8} align="center">
                  <Spin />
                  <Text type="secondary">
                    {bi(
                      '正在执行零写入安全预检...',
                      'Running zero-write safety preflight...',
                    )}
                  </Text>
                </Space>
              </div>
            ) : preflightData ? (
              <>
                {isPreflightStale ? (
                  <Alert
                    type="warning"
                    showIcon
                    data-testid="preflight-stale-alert"
                    title={bi(
                      '安装配置或参数已变更，当前预检结果已过期，请点击「重新预检」后再安装。',
                      'Install options or parameters changed since the last preflight. Re-run preflight before installing.',
                    )}
                  />
                ) : null}
                <div className="acf-rp-preflight-meta">
                  <div className="acf-rp-kv">
                    <span className="acf-rp-kv-label">
                      {bi('Manifest 签名校验', 'Manifest Verification')}
                    </span>
                    <span className="acf-rp-kv-value">
                      <Tag
                        color={
                          preflightData.manifestVerified ? 'success' : 'error'
                        }
                      >
                        {preflightData.manifestVerified
                          ? bi('校验通过', 'Verified')
                          : bi('校验失败', 'Failed')}
                      </Tag>
                    </span>
                  </div>
                  <div className="acf-rp-kv">
                    <span className="acf-rp-kv-label">SHA-256</span>
                    <Tooltip title={preflightData.manifestSha256}>
                      <span className="acf-rp-kv-value acf-rp-card-slug">
                        {shortSha256(preflightData.manifestSha256, 16)}
                      </span>
                    </Tooltip>
                  </div>
                  <div className="acf-rp-kv">
                    <span className="acf-rp-kv-label">
                      {bi('风险等级', 'Risk Level')}
                    </span>
                    <span className="acf-rp-kv-value">
                      <Tag color={riskLevelTagColor(preflightData.riskLevel)}>
                        {riskLevelLabel(preflightData.riskLevel, bi)}
                      </Tag>
                    </span>
                  </div>
                  <div className="acf-rp-kv">
                    <span className="acf-rp-kv-label">
                      {bi('预检模式', 'Preflight Guarantee')}
                    </span>
                    <span className="acf-rp-kv-value">
                      <Tag color="blue">
                        {bi('仅预检 · 零写入', 'Dry-Run · Zero DB Writes')}
                      </Tag>
                    </span>
                  </div>
                </div>

                {/* Collision warnings */}
                {(preflightData.sopSlugCollisions?.length ?? 0) > 0 ? (
                  <Alert
                    type="warning"
                    showIcon
                    icon={<ExclamationCircleOutlined />}
                    data-testid="preflight-collision-alert"
                    title={bi(
                      `检测到 ${preflightData.sopSlugCollisions.length} 个 SOP 标识冲突`,
                      `${preflightData.sopSlugCollisions.length} SOP slug collision(s) detected`,
                    )}
                    description={
                      <Space orientation="vertical" size={6}>
                        <div className="acf-rp-chip-list">
                          {preflightData.sopSlugCollisions.map((slug) => (
                            <span
                              key={slug}
                              className="acf-rp-mono-pill acf-rp-mono-pill--warn"
                            >
                              {slug}
                            </span>
                          ))}
                        </div>
                        <Text style={{ fontSize: 12 }}>
                          {bi(
                            '您可以将冲突策略切换为「自动追加后缀 (suffix)」或「跳过已存在 SOP (skip)」，或填写 SOP 标识前缀后重新预检。',
                            'Switch collision strategy to "suffix" or "skip", or specify a SOP slug prefix and re-run preflight.',
                          )}
                        </Text>
                      </Space>
                    }
                  />
                ) : null}

                {/* Missing required params warning */}
                {(preflightData.missingRequiredParams?.length ?? 0) > 0 ? (
                  <Alert
                    type="error"
                    showIcon
                    title={bi(
                      `缺少必填模板参数：${preflightData.missingRequiredParams.join(', ')}`,
                      `Missing required parameters: ${preflightData.missingRequiredParams.join(', ')}`,
                    )}
                  />
                ) : null}

                {/* Surface / general warnings */}
                {[
                  ...(preflightData.surfaceWarnings ?? []),
                  ...(preflightData.warnings ?? []),
                ].length > 0 ? (
                  <Alert
                    type="warning"
                    showIcon
                    title={bi('预检风险与环境提示', 'Preflight Warnings & Advisories')}
                    description={
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {[
                          ...(preflightData.surfaceWarnings ?? []),
                          ...(preflightData.warnings ?? []),
                        ].map((warn, idx) => (
                          <li key={idx}>{warn}</li>
                        ))}
                      </ul>
                    }
                  />
                ) : null}

                {/* Capability surface requirements grid */}
                <div>
                  <Text strong>
                    {bi(
                      '能力权限面与环境依赖检查',
                      'Capability Surface & Environment Requirements',
                    )}
                  </Text>
                  <div
                    className="acf-rp-surface-grid"
                    style={{ marginTop: 8 }}
                    data-testid="preflight-surface-grid"
                  >
                    <div className="acf-rp-surface-card">
                      <span className="acf-rp-surface-card-title">
                        {bi('声明工具与所需能力', 'Declared Tools & Capabilities')}
                      </span>
                      <div className="acf-rp-chip-list">
                        {(preflightData.declaredSurface?.tools ?? []).map(
                          (tool) => (
                            <span key={tool} className="acf-rp-mono-pill">
                              {tool}
                            </span>
                          ),
                        )}
                        {(preflightData.missingCapabilities ?? []).map(
                          (cap) => (
                            <span
                              key={`miss-${cap}`}
                              className="acf-rp-mono-pill acf-rp-mono-pill--warn"
                            >
                              {bi('缺失', 'missing')}:{cap}
                            </span>
                          ),
                        )}
                        {(preflightData.declaredSurface?.tools?.length ?? 0) ===
                          0 &&
                        (preflightData.missingCapabilities?.length ?? 0) ===
                          0 ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi('无', 'None')}
                          </Text>
                        ) : null}
                      </div>
                    </div>

                    <div
                      className={`acf-rp-surface-card${(preflightData.missingEnvKeys?.length ?? 0) > 0 ? ' acf-rp-surface-card--warn' : ''}`}
                    >
                      <span className="acf-rp-surface-card-title">
                        {bi('所需环境变量', 'Required Environment Keys')}
                      </span>
                      <div className="acf-rp-chip-list">
                        {(preflightData.requiredEnvKeys ?? []).map((envKey) => {
                          const isMissing = (
                            preflightData.missingEnvKeys ?? []
                          ).includes(envKey);
                          return (
                            <span
                              key={envKey}
                              className={`acf-rp-mono-pill ${isMissing ? 'acf-rp-mono-pill--warn' : 'acf-rp-mono-pill--ok'}`}
                            >
                              {envKey}
                              {isMissing
                                ? bi(' (待配置)', ' (missing)')
                                : ''}
                            </span>
                          );
                        })}
                        {(preflightData.requiredEnvKeys?.length ?? 0) === 0 ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi('无需额外环境变量', 'No extra env keys required')}
                          </Text>
                        ) : null}
                      </div>
                    </div>

                    <div className="acf-rp-surface-card">
                      <span className="acf-rp-surface-card-title">
                        {bi('出站外联域名', 'Outbound Egress Hosts')}
                      </span>
                      <div className="acf-rp-chip-list">
                        {(preflightData.declaredSurface?.egressHosts ?? []).map(
                          (host) => (
                            <span key={host} className="acf-rp-mono-pill">
                              {host}
                            </span>
                          ),
                        )}
                        {(preflightData.declaredSurface?.egressHosts?.length ??
                          0) === 0 ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi('无外部网络访问', 'No outbound hosts declared')}
                          </Text>
                        ) : null}
                      </div>
                    </div>

                    <div
                      className={`acf-rp-surface-card${(preflightData.declaredSurface?.dangerousFlags?.length ?? 0) > 0 ? ' acf-rp-surface-card--danger' : ''}`}
                    >
                      <span className="acf-rp-surface-card-title">
                        {bi('高危权限标记', 'Dangerous Flags')}
                      </span>
                      <div className="acf-rp-chip-list">
                        {(
                          preflightData.declaredSurface?.dangerousFlags ?? []
                        ).map((flag) => (
                          <span
                            key={flag}
                            className="acf-rp-mono-pill acf-rp-mono-pill--danger"
                          >
                            {flag}
                          </span>
                        ))}
                        {(preflightData.declaredSurface?.dangerousFlags
                          ?.length ?? 0) === 0 ? (
                          <span className="acf-rp-mono-pill acf-rp-mono-pill--ok">
                            {bi('无高危标记', 'No dangerous flags')}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Planned resources breakdown */}
                <div>
                  <Text strong>
                    {bi(
                      '计划安装的草稿/停用资产清单',
                      'Planned Safe Draft / Disabled Resources',
                    )}
                  </Text>
                  <div
                    className="acf-rp-planned-list"
                    style={{ marginTop: 8 }}
                  >
                    {(preflightData.plannedSops ?? []).map((sop) => (
                      <div
                        key={sop.targetSlug}
                        className={`acf-rp-planned-item${sop.collides ? ' acf-rp-planned-item--collision' : ''}`}
                      >
                        <Space size={8} wrap>
                          <Tag color="blue">SOP</Tag>
                          <Text strong>{sop.title}</Text>
                          <span className="acf-rp-card-slug">
                            {sop.targetSlug}
                          </span>
                        </Space>
                        <Space size={4}>
                          <Tag>{bi('草稿 (draft)', 'draft')}</Tag>
                          {sop.collides ? (
                            <Tag color="warning">
                              {bi('标识冲突', 'collision')}
                            </Tag>
                          ) : null}
                        </Space>
                      </div>
                    ))}
                    {(preflightData.plannedRoleSpecs ?? []).map((role) => (
                      <div key={role.roleKey} className="acf-rp-planned-item">
                        <Space size={8} wrap>
                          <Tag color="purple">
                            {bi('数字员工', 'Role Spec')}
                          </Tag>
                          <Text strong>{role.title}</Text>
                          <span className="acf-rp-card-slug">
                            {role.roleKey}
                          </span>
                        </Space>
                        <Space size={4}>
                          <Tag>{bi('草稿 (draft)', 'draft')}</Tag>
                          {role.approvalGateRequired ? (
                            <Tag color="gold">
                              {bi('需人工审批门禁', 'Approval Gate')}
                            </Tag>
                          ) : null}
                        </Space>
                      </div>
                    ))}
                    {(preflightData.plannedTriggerTemplates ?? []).map(
                      (trg) => (
                        <div key={trg.key} className="acf-rp-planned-item">
                          <Space size={8} wrap>
                            <Tag>{bi('触发器', 'Trigger')}</Tag>
                            <Text strong>{trg.name}</Text>
                            <span className="acf-rp-card-slug">{trg.kind}</span>
                          </Space>
                          <Tag color="default">
                            {bi('已停用 (disabled)', 'disabled')}
                          </Tag>
                        </div>
                      ),
                    )}
                  </div>
                </div>

                {/* Risk Ack gate when required */}
                {preflightData.requiresRiskAck ? (
                  <Alert
                    type="warning"
                    showIcon
                    title={bi('需要显式确认高风险权限面', 'Elevated Surface Risk Acknowledgment Required')}
                    description={
                      <Checkbox
                        checked={riskAcknowledged}
                        onChange={(e) => setRiskAcknowledged(e.target.checked)}
                        data-testid="acknowledge-risk-checkbox"
                      >
                        {bi(
                          '我已审阅上述权限面与高危标记，确认以草稿/停用安全模式安装此运行手册包。',
                          'I have reviewed the declared capability surface and elevated flags, and confirm installing this pack in safe draft/disabled mode.',
                        )}
                      </Checkbox>
                    }
                  />
                ) : null}

                {/* Install outcome banner */}
                {installResult ? (
                  <Alert
                    type="success"
                    showIcon
                    data-testid="install-success-alert"
                    title={bi(
                      `安全草稿安装成功（记录 ID：${installResult.installId}）`,
                      `Safe draft installation succeeded (Install ID: ${installResult.installId})`,
                    )}
                    description={
                      <Space orientation="vertical" size={6}>
                        <Text>
                          {bi(
                            `已处理 ${installResult.createdResources.sops.length} 条草稿 SOP、${installResult.createdResources.roleSpecs.length} 份数字员工规格、${installResult.createdResources.triggerTemplates.length} 条停用触发器模板。`,
                            `Created ${installResult.createdResources.sops.length} draft SOP(s), ${installResult.createdResources.roleSpecs.length} role spec(s), and ${installResult.createdResources.triggerTemplates.length} disabled trigger template(s).`,
                          )}
                        </Text>
                        <Button
                          size="small"
                          onClick={() => {
                            closePreflightModal();
                            setActiveTab('history');
                          }}
                        >
                          {bi('查看安装历史', 'View Install History')}
                        </Button>
                      </Space>
                    }
                  />
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* ── ADMIN-Only Register Custom Signed Pack JSON Modal ──────────────── */}
      <Modal
        open={customModalOpen}
        onCancel={() => setCustomModalOpen(false)}
        width={760}
        destroyOnHidden
        title={
          <Space>
            <CodeOutlined />
            <span>
              {bi(
                '注册自定义签名运行手册包 (JSON)',
                'Register Custom Signed Runbook Pack (JSON)',
              )}
            </span>
          </Space>
        }
        footer={
          <Space>
            <Button onClick={() => setCustomModalOpen(false)}>
              {bi('取消', 'Cancel')}
            </Button>
            <Button
              type="primary"
              loading={customSubmitting}
              disabled={!isAdmin || !parsedCustomManifest.ok || !expectedShaValid}
              onClick={() => void handleRegisterCustomPack()}
              data-testid="submit-custom-pack-btn"
            >
              {bi('校验并注册', 'Verify & Register')}
            </Button>
          </Space>
        }
      >
        <div className="acf-rp-modal-stack">
          <Alert
            type="info"
            showIcon
            title={bi(
              `Schema 要求：${RUNBOOK_PACK_SCHEMA}`,
              `Required schema: ${RUNBOOK_PACK_SCHEMA}`,
            )}
            description={bi(
              '所有 SOP 模板必须声明 initialStatus: "draft"，触发器模板必须声明 initialEnabled: false。服务端将自动计算并校验规范化 Manifest SHA-256。',
              'All SOP templates must declare initialStatus: "draft" and all trigger templates must declare initialEnabled: false. The server computes and verifies the canonical manifest SHA-256.',
            )}
          />

          <Space wrap>
            <Button
              size="small"
              onClick={handleLoadSampleManifest}
              data-testid="load-sample-manifest-btn"
            >
              {bi('填入示例 Manifest', 'Load Sample Manifest')}
            </Button>
            <Button size="small" onClick={handleFormatCustomJson}>
              {bi('格式化 JSON', 'Format JSON')}
            </Button>
            <Button
              size="small"
              onClick={() => {
                setCustomJsonText('');
                setCustomExpectedSha256('');
              }}
            >
              {bi('清空', 'Clear')}
            </Button>
          </Space>

          <div className="acf-rp-field">
            <label
              className="acf-rp-field-label"
              htmlFor="acf-rp-custom-sha256"
            >
              {bi(
                '预期 Manifest SHA-256 摘要（可选，64 位十六进制）',
                'Expected Manifest SHA-256 Digest (Optional, 64-char hex)',
              )}
            </label>
            <Input
              id="acf-rp-custom-sha256"
              value={customExpectedSha256}
              onChange={(e) => setCustomExpectedSha256(e.target.value)}
              placeholder="e.g. 64 lowercase hex characters for strict digest pinning"
              status={expectedShaValid ? undefined : 'error'}
              data-testid="custom-pack-sha-input"
            />
          </div>

          <div className="acf-rp-field">
            <label
              className="acf-rp-field-label"
              htmlFor="acf-rp-custom-json"
            >
              {bi('运行手册包 Manifest JSON', 'Runbook Pack Manifest JSON')}
            </label>
            <TextArea
              id="acf-rp-custom-json"
              className="acf-rp-json-editor"
              rows={12}
              value={customJsonText}
              onChange={(e) => setCustomJsonText(e.target.value)}
              placeholder={bi(
                '粘贴 acf-runbook-pack/1 JSON Manifest，或点击上方「填入示例 Manifest」',
                'Paste an acf-runbook-pack/1 JSON manifest or click "Load Sample Manifest" above',
              )}
              data-testid="custom-pack-json-textarea"
            />
          </div>

          {customJsonText.trim().length > 0 ? (
            parsedCustomManifest.ok ? (
              <div
                className="acf-rp-preview-strip"
                data-testid="custom-pack-preview-valid"
              >
                <CheckCircleOutlined />
                <span>
                  {bi(
                    `校验就绪：${parsedCustomManifest.preview.slug} v${parsedCustomManifest.preview.version} · ${parsedCustomManifest.preview.sopCount} SOP · ${parsedCustomManifest.preview.roleSpecCount} 数字员工 · ${parsedCustomManifest.preview.triggerTemplateCount} 触发器`,
                    `Ready: ${parsedCustomManifest.preview.slug} v${parsedCustomManifest.preview.version} · ${parsedCustomManifest.preview.sopCount} SOP(s) · ${parsedCustomManifest.preview.roleSpecCount} role(s) · ${parsedCustomManifest.preview.triggerTemplateCount} trigger(s)`,
                  )}
                </span>
              </div>
            ) : (
              <Alert
                type="error"
                showIcon
                data-testid="custom-pack-preview-error"
                title={bi(
                  parsedCustomManifest.errorZh,
                  parsedCustomManifest.errorEn,
                )}
              />
            )
          ) : null}
        </div>
      </Modal>

      {/* ── Pack Manifest Inspector Drawer ─────────────────────────────────── */}
      <Drawer
        open={Boolean(inspectPack)}
        onClose={() => setInspectPack(null)}
        size="large"
        destroyOnHidden
        data-testid="pack-manifest-drawer"
        title={
          inspectPack ? (
            <Space wrap>
              <span>{inspectPack.name}</span>
              <Tag>v{inspectPack.version}</Tag>
            </Space>
          ) : null
        }
        extra={
          inspectPack ? (
            <Button
              type="primary"
              size="small"
              icon={<CloudDownloadOutlined />}
              onClick={() => {
                const target = inspectPack;
                setInspectPack(null);
                openPreflightModal(target);
              }}
            >
              {bi('预检与安装', 'Preflight & Install')}
            </Button>
          ) : null
        }
      >
        {inspectPack ? (
          <div className="acf-rp-drawer-stack">
            <Text>{inspectPack.description}</Text>

            <div className="acf-rp-preflight-meta">
              <div className="acf-rp-kv">
                <span className="acf-rp-kv-label">Slug</span>
                <span className="acf-rp-kv-value acf-rp-card-slug">
                  {inspectPack.slug}
                </span>
              </div>
              <div className="acf-rp-kv">
                <span className="acf-rp-kv-label">Schema</span>
                <span className="acf-rp-kv-value">{inspectPack.schema}</span>
              </div>
              <div className="acf-rp-kv">
                <span className="acf-rp-kv-label">Manifest SHA-256</span>
                <span className="acf-rp-kv-value acf-rp-card-slug">
                  {inspectPack.manifestSha256}
                </span>
              </div>
            </div>

            <Divider style={{ margin: '4px 0' }} />
            <Text strong>
              {bi('包含 SOP 模板 (草稿)', 'Included SOP Templates (Draft)')} (
              {inspectPack.sopTemplates.length})
            </Text>
            <div className="acf-rp-planned-list">
              {inspectPack.sopTemplates.map((sop) => (
                <div key={sop.slug} className="acf-rp-planned-item">
                  <div>
                    <Text strong>{sop.title}</Text>
                    <div className="acf-rp-card-slug">{sop.slug}</div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {sop.summary}
                    </Text>
                  </div>
                  <Tag>{sop.initialStatus}</Tag>
                </div>
              ))}
            </div>

            <Text strong>
              {bi('数字员工职责规格', 'Digital Employee Role Specs')} (
              {inspectPack.roleSpecs.length})
            </Text>
            <div className="acf-rp-planned-list">
              {inspectPack.roleSpecs.map((role) => (
                <div key={role.roleKey} className="acf-rp-planned-item">
                  <div>
                    <Text strong>{role.title}</Text>
                    <div className="acf-rp-card-slug">
                      {role.roleKey} · {role.department} · {role.grade}
                    </div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {role.summary}
                    </Text>
                  </div>
                  <Space size={4}>
                    <Tag>{role.defaultPermissionProfile}</Tag>
                    {role.approvalGateRequired ? (
                      <Tag color="gold">
                        {bi('审批门禁', 'Approval Gate')}
                      </Tag>
                    ) : null}
                  </Space>
                </div>
              ))}
              {inspectPack.roleSpecs.length === 0 ? (
                <Text type="secondary">
                  {bi('无附带数字员工规格', 'No bundled role specs')}
                </Text>
              ) : null}
            </div>

            <Text strong>
              {bi('触发器/调度模板 (停用)', 'Trigger / Schedule Templates (Disabled)')}{' '}
              ({inspectPack.triggerTemplates.length})
            </Text>
            <div className="acf-rp-planned-list">
              {inspectPack.triggerTemplates.map((trg) => (
                <div key={trg.key} className="acf-rp-planned-item">
                  <div>
                    <Text strong>{trg.name}</Text>
                    <div className="acf-rp-card-slug">
                      {trg.kind}
                      {trg.cronExpression ? ` · ${trg.cronExpression}` : ''}
                    </div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {trg.filterSummary}
                    </Text>
                  </div>
                  <Tag>{bi('停用', 'disabled')}</Tag>
                </div>
              ))}
              {inspectPack.triggerTemplates.length === 0 ? (
                <Text type="secondary">
                  {bi('无附带触发器模板', 'No bundled trigger templates')}
                </Text>
              ) : null}
            </div>
          </div>
        ) : null}
      </Drawer>

      {/* ── Install Record Detail Drawer ───────────────────────────────────── */}
      <Drawer
        open={Boolean(inspectInstall)}
        onClose={() => setInspectInstall(null)}
        size="large"
        destroyOnHidden
        data-testid="install-record-drawer"
        title={
          inspectInstall ? (
            <Space wrap>
              <HistoryOutlined />
              <span>
                {bi(
                  `安装记录：${inspectInstall.packSlug}`,
                  `Install Record: ${inspectInstall.packSlug}`,
                )}
              </span>
              <Tag>v{inspectInstall.packVersion}</Tag>
            </Space>
          ) : null
        }
      >
        {inspectInstall ? (
          <div className="acf-rp-drawer-stack">
            <div className="acf-rp-preflight-meta">
              <div className="acf-rp-kv">
                <span className="acf-rp-kv-label">Install ID</span>
                <span className="acf-rp-kv-value acf-rp-card-slug">
                  {inspectInstall.id}
                </span>
              </div>
              <div className="acf-rp-kv">
                <span className="acf-rp-kv-label">
                  {bi('状态', 'Status')}
                </span>
                <span className="acf-rp-kv-value">
                  <Tag color={installStatusTagColor(inspectInstall.status)}>
                    {installStatusLabel(inspectInstall.status, bi)}
                  </Tag>
                </span>
              </div>
              <div className="acf-rp-kv">
                <span className="acf-rp-kv-label">
                  {bi('安装时间', 'Installed At')}
                </span>
                <span className="acf-rp-kv-value">
                  {formatDateTime(inspectInstall.installedAt)}
                </span>
              </div>
              <div className="acf-rp-kv">
                <span className="acf-rp-kv-label">SHA-256</span>
                <span className="acf-rp-kv-value acf-rp-card-slug">
                  {inspectInstall.manifestSha256}
                </span>
              </div>
            </div>

            <Text strong>
              {bi('SOP 资产', 'SOP Resources')} (
              {inspectInstall.createdResources?.sops?.length ?? 0})
            </Text>
            <div className="acf-rp-planned-list">
              {(inspectInstall.createdResources?.sops ?? []).map((sop) => (
                <div key={sop.slug} className="acf-rp-planned-item">
                  <div>
                    <Text strong>{sop.title}</Text>
                    <div className="acf-rp-card-slug">{sop.slug}</div>
                  </div>
                  <Space size={4}>
                    <Tag>{sop.status}</Tag>
                    <Tag
                      color={
                        sop.action === 'created'
                          ? 'success'
                          : sop.action === 'skipped'
                            ? 'warning'
                            : 'blue'
                      }
                    >
                      {sop.action}
                    </Tag>
                  </Space>
                </div>
              ))}
            </div>

            <Text strong>
              {bi('数字员工规格', 'Role Specs')} (
              {inspectInstall.createdResources?.roleSpecs?.length ?? 0})
            </Text>
            <div className="acf-rp-planned-list">
              {(inspectInstall.createdResources?.roleSpecs ?? []).map(
                (role) => (
                  <div key={role.roleKey} className="acf-rp-planned-item">
                    <div>
                      <Text strong>{role.title}</Text>
                      <div className="acf-rp-card-slug">{role.roleKey}</div>
                    </div>
                    <Tag>{role.status}</Tag>
                  </div>
                ),
              )}
            </div>

            <Text strong>
              {bi('触发器模板', 'Trigger Templates')} (
              {inspectInstall.createdResources?.triggerTemplates?.length ?? 0})
            </Text>
            <div className="acf-rp-planned-list">
              {(inspectInstall.createdResources?.triggerTemplates ?? []).map(
                (trg) => (
                  <div key={trg.key} className="acf-rp-planned-item">
                    <div>
                      <Text strong>{trg.name}</Text>
                      <div className="acf-rp-card-slug">{trg.kind}</div>
                    </div>
                    <Tag>{trg.status}</Tag>
                  </div>
                ),
              )}
            </div>

            {(inspectInstall.createdResources?.warnings?.length ?? 0) > 0 ? (
              <Alert
                type="warning"
                showIcon
                title={bi('安装警告记录', 'Installation Warnings')}
                description={
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {inspectInstall.createdResources.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                }
              />
            ) : null}
          </div>
        ) : null}
      </Drawer>
    </PageCanvas>
  );
}

export default RunbookPacksPage;
