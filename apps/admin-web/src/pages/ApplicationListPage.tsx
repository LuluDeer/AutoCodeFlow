import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Table,
  Button,
  Space,
  Tag,
  Modal,
  Form,
  Input,
  Select,
  Upload,
  Typography,
  Tooltip,
  Badge,
  Empty,
  Pagination,
  InputNumber,
  Alert } from 'antd';
import { message } from '../utils/toast';
// MODAL-01：命令式 Modal.* 从 utils/modal 取（吃暗色主题 + i18n locale）；<Modal> JSX 仍用 antd。
import { Modal as confirmModal } from '../utils/modal';
import {
  PlusOutlined, UploadOutlined, ReloadOutlined, GithubOutlined,
  SearchOutlined, FilterOutlined, EyeOutlined, RocketOutlined,
  InfoCircleOutlined, CopyOutlined,
} from '@ant-design/icons';
import { applicationsApi, Application, deploymentsApi, mutexGroupsApi, MutexGroup } from '../api/applications';
import type { AppDeploymentStats } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { isFormValidationError, showApiError } from '../utils/error';
import { normFileList } from '../utils/upload';
import { formatDateTime, formatRelativeTime } from '../utils/timeFormat';
import { mergeAppsWithStats, describeStatsError, type AppWithStats } from './application-list-stats';
import { copyText } from '../utils/clipboard';
// D-P2-02b（设计审计 2026-09-22）：runtime 读面走唯一事实源 runtimeLabel
// （与筛选下拉同源；未知值回退原始 token）。
import { runtimeLabel } from '../utils/runtime-label';
import { useAuthStore, isAdminUser } from '../store/auth';
// RACE-PROJ：项目切换/写后刷新的请求乱序守卫（与 AgentSessionsPage / SopsPage
// / AppDeploymentPage 同款判据，纯逻辑收在 utils/raceGuard）。
import { useRaceGuard } from '../utils/raceGuard';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
// MOBILE-CARD-01：≤768px 表格 → 卡片列表（结构级降级，CSS 做不到）
import { useIsMobile } from '../hooks/useIsMobile';
// S3（R8）：<1440 收掉低优先列；≥1440 全列恢复。
import { LIST_TABLE_NARROW_HIDDEN_KEYS, useListTableCompact, useListTableNarrow } from './task-list/useListTableCompact';
import { useProjectFilter } from '../hooks/useProjectFilter';
import StateError from '../components/StateError';
// 新建/编辑弹窗外提（本页 ceiling 双顶格；弹窗是纯 Form 声明，数据流仍在本页）
import ApplicationFormModal, { runtimeOptions } from './application-list/ApplicationFormModal';
import ApplicationShareModal, { ApplicationShareButton } from './application-detail/ApplicationShareModal';
import DeployModeFields from '../components/DeployModeFields';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
import '../styles/resource-pages-v5.css';
import './application-list/apps-stat-grid.css';

const { Text } = Typography;

/** UI-08：首屏 Skeleton 渲染判据——初次加载（无数据）且未出错时以骨架屏替代表格 Spin */
function shouldShowSkeleton(loading: boolean, error: unknown, count: number): boolean {
  return loading && count === 0 && !error;
}

/**
 * R1-2：读应用列表，并把**截断信号**（后端响应头 `X-Result-Truncated`）带回。
 *
 * 为什么带存在性守卫：截断信号是**附加观测通道**，不是主链依赖。通道缺席时
 * （旧构建里的 api 模块、被局部替身的模块、方法未部署）退化成纯行数组读法，
 * 页面照常渲染、且按「没有信号」处理——不显示截断提示，绝不因为观测不到而
 * 崩掉整页或假报截断。
 */
async function loadApplicationList(projectId?: string): Promise<{
  rows: Application[];
  truncated: boolean;
  limit: number;
}> {
  const params = projectId ? { projectId } : undefined;
  const withTruncation = (
    applicationsApi as {
      listWithTruncation?: typeof applicationsApi.listWithTruncation;
    }
  ).listWithTruncation;
  if (typeof withTruncation === 'function') {
    return withTruncation(undefined, params);
  }
  return {
    rows: await applicationsApi.list(undefined, params),
    truncated: false, // mutation-residue-ok: 观测通道缺席时的降级值，非变异体
    limit: 0,
  };
}

/**
 * W3 RBAC：创建/上传/编辑/删除后端为 @Roles(ADMIN)；快速部署（deploy）
 * 后端为 @Roles(USER,ADMIN) + ExecutorOwnershipGuard，执行器绑定属主也可部署。
 * 读面（列表/详情）登录即可。
 * 普通用户：写按钮禁用并给出提示（读面保持可见），不发起会 403 的请求。
 */
function useIsAdmin() {
  const user = useAuthStore((s) => s.user);
  return isAdminUser(user);
}

/** 应用分享门槛：ADMIN 或应用属主（ownerUserId 在 ApplicationResponseDto 中已投影）。 */
const canShareApp = (app: Application, isAdmin: boolean, meId?: number) =>
  isAdmin || (meId !== undefined && app.ownerUserId === meId);


// F-2 + P1-12：整包 zip 上传体积上限。大包直传容易超时且无进度条，先在前端拦截并提示。
// P1-12：前端此前写死 50MB，而后端 multer limits.fileSize = 200 MiB
// （application.controller.ts:210）——用户在 50~200MB 之间会被前端先拦下、
// 误以为后端也只收 50MB。对齐到后端上限 200 MiB（跨包无法共享常量，这里显式
// 注明来源行，后端改了请同步）。
const MAX_ZIP_UPLOAD_BYTES = 200 * 1024 * 1024; // 200 MiB（对齐 multer limits）
const MAX_ZIP_UPLOAD_LABEL = '200MB';


const statusColors: Record<string, string> = {
  active: 'green', running: 'green', deploying: 'blue', failed: 'red', stopped: 'default',
};

const statusLabels = (t: (k: string) => string): Record<string, string> => ({
  active: t('appList.status.active'),
  running: t('apps.status.running'),
  deploying: t('appList.status.deploying'),
  failed: t('appList.status.failed'),
  stopped: t('apps.status.stopped'),
});

// AppWithStats（含 statsAvailable 降级标记）与合并/错误描述纯函数见
// ./application-list-stats.ts（P1-8：主列表与辅助统计解耦）。

export default function ApplicationListPage() {
  const nav = useNavigate();
  const { t } = useTranslation();
  const isAdmin = useIsAdmin();
  const me = useAuthStore((s) => s.user);
  // 与 AppDeploymentPage 同源：executorsApi.mine() 给出当前用户绑定设备集合；
  // 读失败按空集处理（fail-closed），不拖垮列表页。
  const [ownedExecutorIds, setOwnedExecutorIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    const read = typeof executorsApi.mine === 'function' ? executorsApi.mine() : Promise.resolve([]);
    void Promise.resolve(read)
      .then((rows) => {
        if (!cancelled) setOwnedExecutorIds(new Set((rows ?? []).map((e) => e.id).filter(Boolean)));
      })
      .catch(() => { if (!cancelled) setOwnedExecutorIds(new Set()); });
    return () => { cancelled = true; };
  }, [me?.id]);
  const canDeploy = isAdmin || ownedExecutorIds.size > 0;
  // P1-8：主列表（rawApps）与辅助统计（statsRows）两条独立链路。统计失败不再
  // 拖垮主列表——statsRows 置 null，合并结果的 statsAvailable=false，统计列显示
  // 「暂不可用 + 重试」；主列表自身失败才进入整页错误态（loadError）。
  const [rawApps, setRawApps] = useState<Application[]>([]);
  // R1-2：列表截断信号（后端响应头 X-Result-Truncated: 1）。后端对
  // GET /applications 有 500 行硬上限且**不改变响应体形状**，截断只能靠头观测：
  // 触顶时本页必须如实说明「仅显示前 N 条」，否则用户会把「较少的几条应用」
  // 当成全部——尤其在做「删这个应用安全吗」的判断时，看不见的行等于不存在。
  // null = 无信号（全量 / 旧后端 / 跨域未 expose），此时**不显示**任何提示。
  const [listTruncation, setListTruncation] = useState<{ limit: number } | null>(null);
  const [loading, setLoading] = useState(false);
  // UI-08：首屏加载失败不再只弹一次性 toast——记录错误并原位呈现「重试+复制」错误块
  const [loadError, setLoadError] = useState<unknown>(null);
  const [statsRows, setStatsRows] = useState<AppDeploymentStats[] | null>(null);
  const [statsError, setStatsError] = useState<unknown>(null);
  // 仅统计重试按钮的 loading——不带动主列表整页 Spin。
  const [statsLoading, setStatsLoading] = useState(false);
  // P3-06 同源：技术详情（URL/状态码/原始消息）默认折叠，展开后才可见。
  const [statsDetailOpen, setStatsDetailOpen] = useState(false);
  const apps = useMemo(
    () => mergeAppsWithStats(rawApps, statsRows),
    [rawApps, statsRows],
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<Application | null>(null);
  const [shareApp, setShareApp] = useState<Application | null>(null);
  const [form] = Form.useForm();
  const [uploadForm] = Form.useForm();
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [runtimeFilter, setRuntimeFilter] = useState<string | undefined>();
  const [quickDeployApp, setQuickDeployApp] = useState<string | null>(null);
  const [quickDeployExecutors, setQuickDeployExecutors] = useState<{id: string; name: string; address: string; status: string}[]>([]);
  // picker 超限状态（truncated=true 时非 null）——下拉内必须渲染显式告警，
  // 不许把截断后的候选集说成全量（复用 execList.truncated 文案）。
  const [quickDeployTruncated, setQuickDeployTruncated] = useState<{ total: number; limit: number } | null>(null);
  // UI-16 口径：picker 拉取失败不再只弹一闪而过的 toast（下拉空态无出口）——
  // 记录错误原位呈现「失败 + 重试」，用户可直接重试恢复，不必关窗重开。
  const [quickDeployLoadError, setQuickDeployLoadError] = useState<unknown>(null);
  const [quickDeployForm] = Form.useForm();
  const [quickDeploying, setQuickDeploying] = useState(false);
  // 防重复提交：新建/编辑保存期间禁用确定按钮（upload/quickDeploy/group 弹窗
  // 均有 confirmLoading 口径，唯独主编辑弹窗此前缺失——连点确定会对 create
  // 发两次请求，第二次撞 name 唯一约束报错 toast）。
  const [saving, setSaving] = useState(false);
  // F-2：整包 zip 上传期间禁用确定按钮并给 loading，避免重复点击触发多次上传
  //（与 ExecutorPackagesPage 的 uploading 模式对齐）。
  const [uploading, setUploading] = useState(false);
  // 删除：行级 loading 标识 + 同步 ref 锁。影响面拉取与 DELETE 两条路径都要挡连点——
  // 否则快速双击删除按钮会发出两发 removalImpact、叠两个确认弹窗，确认后还可能重复 DELETE。
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const deleteLockRef = useRef(false);
  // MUTEX-01：互斥组下拉数据 + 内联建组弹窗（应用编辑/创建均可挂组）。
  const [mutexGroups, setMutexGroups] = useState<MutexGroup[]>([]);
  // R188（P3-3）：互斥组下拉**读失败**此前被 `catch {}` 空吞 ⇒ 下拉空 ⇒ 用户以为「没配互斥组」
  // ⇒ 保存后应用**不带互斥约束**上线 ⇒ 两个都操作同一台设备的应用**同时跑、撞机**（互斥正是
  // 「同一时刻只允许一台在跑」的唯一保障）⇒ 记录错误并**原位呈现「失败 + 重试」**。
  const [mutexGroupsLoadError, setMutexGroupsLoadError] = useState<unknown>(null);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupForm] = Form.useForm();
  const [groupSaving, setGroupSaving] = useState(false);
  const fetchMutexGroups = useCallback(async () => {
    try {
      setMutexGroups(await mutexGroupsApi.list());
      setMutexGroupsLoadError(null);
    } catch (err: unknown) {
      // R188：不再空吞——**读失败 ≠ 没有互斥组**。表单仍可用，但下拉**必须**显示「没读到 + 重试」，
      // 否则用户会把「没读到」当成「没配互斥」⇒ 上线一个不带互斥约束的应用（→ 撞机）。
      setMutexGroupsLoadError(err);
    }
  }, []);
  // 统计口径（2026-10-13 生产报障重做）：聚合端点 GET /app-deployments/stats，
  // 服务端 GROUP BY——无论多少应用只发 1 个请求（旧实现逐应用扇出 26 个请求，
  // 共享同一个 60/min 限流桶 → 整页 429）。字段口径见后端 findStats 注释与
  // AppDeploymentStatsDto。
  const fetchStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const stats = await deploymentsApi.stats();
      setStatsRows(stats);
      setStatsError(null);
    } catch (err: unknown) {
      // P1-8：辅助统计失败**不阻断**主列表。该请求在 api/applications.ts 已带
      // skipGlobalToast——原始 URL/技术串不走全局错误 toast，原位 Warning Banner
      // 是唯一错误出口（摘要 + 折叠技术详情）；不另调 showApiError。统计列走
      // 「暂不可用」，不把未取到静默回落成 0/暂无部署（P1-13「中台显示不可信」
      // 同类：一个真有 2 台在跑的应用不能显示「暂无部署」）。
      setStatsError(err);
      setStatsRows(null);
    } finally {
      setStatsLoading(false);
    }
  }, []);

  // P1-2：全局当前项目上下文（?project=）；后端 /applications 已支持 projectId
  // 真过滤（含 "default" = 未分配 + 默认项目）。
  const { backendProjectId } = useProjectFilter();

  // RACE-PROJ（运行时审计）：`fetchApps` 此前**没有**「谁是最新一发」的判据。
  //
  // 缺陷现场：页头项目切换器每切一次项目就触发 `useEffect → fetchApps(project)`，
  // 而切换是并发的——切到项目 B 时项目 A 的请求可能还在飞。旧实现落地后无条件
  // `setRawApps(rows)`，于是 A 的慢响应晚到会把 B 的行覆盖回 A：页头显示项目 B、
  // 表格里却是项目 A 的应用，且不会有任何报错（用户会以为 A 的应用"跑到" B 里，
  // 进而对着错误的行点编辑/删除）。
  //
  // 同仓 `AppDeploymentPage`（W7）、`ApplicationDetailPage`（NETOPT-7④）、
  // `AgentSessionsPage`（RACE-POLL）、`SopsPage`（SOPS-RACE-01）都已用同一道序号
  // 守卫修过同形缺陷；判据统一收在 `utils/raceGuard`（纯逻辑、可单测）。本页是
  // 最后一个缺这道守卫的列表页。
  //
  // 守卫同时覆盖 loading 的归属：过期响应既不得写行，也不得把新请求的 spinner
  // 提前关掉（否则切项目时表格会"闪一下空白再变"）。
  // 反证见 `__tests__/application-list-project-switch-race.test.tsx`。
  const raceGuard = useRaceGuard();
  const fetchApps = useCallback(async (projectId?: string) => {
    const seq = raceGuard.next();
    setLoading(true);
    setLoadError(null);
    try {
      // R1-2：走带截断信号的读法（响应头 X-Result-Truncated / X-Result-Limit）。
      // 行数组形状与 applicationsApi.list 逐字一致，只是多带回元数据——
      // 任务表单下拉等其它调用方仍用 list，不受影响。
      const { rows, truncated, limit } = await loadApplicationList(projectId);
      if (!raceGuard.isLatest(seq)) return; // 过期响应（已切到别的项目/已卸载）：丢弃
      setRawApps(rows);
      setListTruncation(truncated ? { limit } : null);
    } catch (err: unknown) {
      if (!raceGuard.isLatest(seq)) return; // 过期失败同样不得覆盖当前项目的事实
      setLoadError(err);
      // 失败态没有可信的截断信号：清掉旧提示，绝不用上一拍的状态描述这一拍。
      setListTruncation(null);
      showApiError(err, t('appList.loadFail'));
    } finally {
      // 只由"最后一次 fetchApps"收 loading（见上方注释）。
      if (raceGuard.isLatest(seq)) setLoading(false);
    }
    // 「缺 t」是伪问题：i18next 的 t() 在调用期经模块级 i18n 实例动态解析
    // 当前语言（R8 轮已实证语言切换无需重建回调），把 t 加进依赖只会无谓
    // 重建 fetchApps 并触发整页重拉；本回调无真实外部依赖。刻意不列，勿补。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raceGuard]);

  // P1-8：两条链路独立触发——stats reject 不再把已取到的主列表拖进错误态。
  // P1-2：项目上下文变化后主列表按新项目重取（stats 聚合端点无项目维度，见下）。
  useEffect(() => {
    void fetchApps(backendProjectId);
    void fetchStats();
  }, [fetchApps, fetchStats, backendProjectId]);

  // 写面变更（删除/保存/上传/部署）后：主列表与统计一起后台刷新。stats 若仍
  // 失败只落 Banner，不影响列表渲染；刷新按钮同理走这里。
  const refreshAfterMutation = useCallback(() => {
    void fetchApps(backendProjectId);
    void fetchStats();
  }, [fetchApps, fetchStats, backendProjectId]);

  // Banner 技术详情复制（P3-06：原始 URL/技术串与本地化摘要分开，复制内容含原文）。
  const handleCopyStatsError = async () => {
    const tech = describeStatsError(statsError);
    const ok = await copyText(tech || t('stateError.requestFailed'));
    if (ok) message.success(t('stateError.copySuccess'));
    else message.error(t('stateError.copyFailed'));
  };

  // MOBILE-CARD-01：≤768px 表格 → 卡片列表（客户端分页与桌面 Table 同容量）
  const isMobile = useIsMobile();
  // S3（R8）：1024 内容宽 762，七列 1100 会内部横滚 338px。
  // <1440 只保留名称/状态/最后部署/操作四列；版本/运行时/实例统计收进紧凑模式，
  // 名称列 260→250 给 1024 留 2px 余量（760<762），≥1440 列宽逐字恢复。
  const isCompactTable = useListTableCompact();
  // AR-381-06：<1024 第二档——820 内容宽 698，再收「最后部署」并压名称 250→240（760→640）。
  const isNarrowTable = useListTableNarrow();
  const filtered = useMemo(() => {
    return apps.filter((a) => {
      const matchSearch = !searchText ||
        a.name.toLowerCase().includes(searchText.toLowerCase()) ||
        (a.description?.toLowerCase().includes(searchText.toLowerCase()) ?? false);
      const matchStatus = !statusFilter || a.status === statusFilter;
      const matchRuntime = !runtimeFilter || a.runtime === runtimeFilter;
      return matchSearch && matchStatus && matchRuntime;
    });
  }, [apps, searchText, statusFilter, runtimeFilter]);

  // MOBILE-CARD-01：移动端卡片列表分页（与桌面 Table 默认 pageSize=10 同容量）
  const MOBILE_PAGE_SIZE = 10;
  const [mobilePage, setMobilePage] = useState(1);
  useEffect(() => {
    // 筛选收缩后页码越界 → 收回到最后一页（避免筛选后卡片列表空页）
    const maxPage = Math.max(1, Math.ceil(filtered.length / MOBILE_PAGE_SIZE));
    if (mobilePage > maxPage) setMobilePage(maxPage);
  }, [filtered.length, mobilePage]);
  const hasFilters = !!(searchText || statusFilter || runtimeFilter);

  const handleCreate = () => {
    setEditingApp(null);
    setModalOpen(true);
    fetchMutexGroups();
  };

  const handleEdit = (app: Application) => {
    setEditingApp(app);
    // forceRender 下 Form 已挂载，同步回填不依赖弹窗动画时序
    form.setFieldsValue(app);
    setModalOpen(true);
    fetchMutexGroups();
  };

  // MUTEX-01：内联建组——建组成功后自动选中新组，用户无需再翻下拉。
  // FORM-IDEM：groupSaving 要到 validateFields 之后才置位 ⇒ 校验在途连点会各建一个
  // 互斥组（真机即重复组 + 唯一名冲突）。同步 ref 在入口判定（state 批处理挡不住
  // 同帧连点），复用既有 finally 释放；loading 语义与错误提示不变。
  const groupSubmitLockRef = useRef(false);
  const handleGroupSave = async () => {
    if (groupSubmitLockRef.current) return;
    groupSubmitLockRef.current = true;
    try {
      const values = await groupForm.validateFields();
      setGroupSaving(true);
      const created = await mutexGroupsApi.create({
        name: values.name,
        maxConcurrentPerDevice: values.maxConcurrentPerDevice ?? 1,
        // N-15：作用域（单点/全局互斥），默认 device
        scope: values.scope ?? 'device',
        description: values.description,
      });
      setGroupModalOpen(false);
      groupForm.resetFields();
      setMutexGroups((prev) => [...prev, created]);
      form.setFieldsValue({ mutexGroupId: created.id });
      message.success(t('appList.mutexGroup.created'));
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('appList.mutexGroup.saveFail'));
    } finally {
      setGroupSaving(false);
      groupSubmitLockRef.current = false;
    }
  };

  const handleDelete = async (id: string) => {
    if (deleteLockRef.current) return;
    deleteLockRef.current = true;
    setDeletingId(id);
    try {
      await applicationsApi.delete(id);
      message.success(t('appList.deleted'));
      refreshAfterMutation();
    } catch (err: unknown) {
      showApiError(err, t('appList.deleteFail'));
    } finally {
      deleteLockRef.current = false;
      setDeletingId(null);
    }
  };

  /**
   * P0-3（UX-AUDIT-2026-09-21）：删除前先取影响面，用 Modal 如实列出后果。
   *
   * 原实现是裸 Popconfirm（"确认删除此应用？/ 删除后无法恢复"），而真实后果有三条，
   * 其中**最危险的一条用户完全不知道**：引用它的任务不会消失，只是 applicationId
   * 被 `onDelete: "SET NULL"` 置空——任务照旧按 cron 调度，但代码来源已断，此后
   * 每次执行都失败，而排查入口（应用详情页）已经不存在了。
   *
   * 影响面拉取失败**不阻断删除**（预览是增强，不是闸门）：降级为原有的通用确认，
   * 并在文案里提示"影响面未能获取"。否则一次接口抖动会让管理员彻底删不掉东西。
   */
  const handleDeleteClick = async (app: Application) => {
    if (deleteLockRef.current) return;
    deleteLockRef.current = true;
    let impact: Awaited<ReturnType<typeof applicationsApi.removalImpact>> | null = null;
    try {
      impact = await applicationsApi.removalImpact(app.id);
    } catch {
      // 影响面拉取失败不阻断删除：impact 保持 null，降级为通用确认文案。
    }
    const lines: string[] = [];
    if (impact) {
      if (impact.tasksLosingSource > 0) {
        lines.push(t('appList.deleteImpact.tasks', { count: impact.tasksLosingSource }));
      }
      if (impact.deploymentCount > 0) {
        lines.push(t('appList.deleteImpact.deployments', { count: impact.deploymentCount }));
      }
      if (impact.packageFileWillBeDeleted) {
        lines.push(t('appList.deleteImpact.package'));
      }
      if (lines.length === 0) lines.push(t('appList.deleteImpact.none'));
    } else {
      lines.push(t('appList.deleteImpact.unavailable'));
    }
    confirmModal.confirm({
      title: t('appList.deleteConfirm'),
      content: (
        <div>
          <p style={{ marginBottom: 8 }}>{t('appList.deleteConfirmDesc')}</p>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      ),
      okText: t('appList.deleteOk'),
      okButtonProps: { danger: true, loading: deletingId === app.id },
      cancelText: t('appList.deploy.cancel'),
      onOk: () => handleDelete(app.id),
      onCancel: () => {
        // 放弃删除：释放锁，允许对该行再次发起删除
        deleteLockRef.current = false;
      },
    });
  };

  // FORM-IDEM：saving 要到 validateFields 之后才置位 ⇒ 校验在途连点会各建一个应用
  // （真机即重复行）。同步 ref 在入口判定（state 批处理挡不住同帧连点），
  // 复用既有 finally 释放；loading 语义与错误提示不变。
  const submitLockRef = useRef(false);
  const handleSubmit = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    try {
      const values = await form.validateFields();
      setSaving(true);
      if (editingApp) {
        // name 为不可变标识：UpdateApplicationDto 未声明 name 字段，
        // 带上会被全局 ValidationPipe（forbidNonWhitelisted）以 400 拒绝
        delete (values as { name?: string }).name;
        await applicationsApi.update(editingApp.id, values);
        message.success(t('appList.updated'));
      } else {
        await applicationsApi.create(values);
        message.success(t('appList.created'));
      }
      setModalOpen(false);
      refreshAfterMutation();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('appList.saveFail'));
    } finally {
      setSaving(false);
      submitLockRef.current = false;
    }
  };

  // FORM-IDEM：uploading 要到 validateFields 之后才置位 ⇒ 校验在途连点会各传一次包
  // （真机上就是重复版本/重复 application_versions 快照）。同步 ref 在入口判定，
  // React state 批处理挡不住同一帧连点；复用既有 finally 释放，loading 语义不变。
  const uploadSubmitLockRef = useRef(false);
  const handleUpload = async () => {
    if (uploadSubmitLockRef.current) return;
    uploadSubmitLockRef.current = true;
    try {
      const values = await uploadForm.validateFields();
      const formData = new FormData();
      formData.append('name', values.name);
      formData.append('runtime', values.runtime || 'node');
      // 上传即产生版本：随包提交版本号，后端据此抬 application.version 并落 application_versions 快照。
      if (values.version) {
        formData.append('version', String(values.version).trim());
      }
      const file = values.file as { originFileObj?: File }[] | undefined;
      if (file?.[0]?.originFileObj) {
        formData.append('file', file[0].originFileObj);
      }
      setUploading(true);
      await applicationsApi.upload(formData);
      message.success(t('appList.uploaded'));
      setUploadModalOpen(false);
      uploadForm.resetFields();
      refreshAfterMutation();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('appList.uploadFail'));
    } finally {
      setUploading(false);
      uploadSubmitLockRef.current = false;
    }
  };

  // F-2：beforeUpload 仍返回 false（手动经 FormData 提交），但先做体积拦截；
  // 超限文件直接从选择列表剔除并提示，不进入表单 fileList。
  const beforeZipUpload = (file: File) => {
    if (file.size > MAX_ZIP_UPLOAD_BYTES) {
      message.error(t('appList.upload.tooLarge', { size: MAX_ZIP_UPLOAD_LABEL }));
      return Upload.LIST_IGNORE;
    }
    return false;
  };

  // FEAT-22 配套 UX（生产反馈 2026-09-30）：快速部署默认值按应用形态判断。
  // manifest 声明了 tasks 的应用是「任务型应用」——部署的真实意义是"把设备
  // 绑给后续任务触发"（scheduled：只落盘不启动、部署行保持 running、调度
  // 软偏好持续生效）。此前恒默认 once：once 部署跑完 5 秒即 stopped，用户
  // 以为绑定已生效而实际调度面已与部署无关（本次生产预期差的直接诱因之一）。
  // once 仍可显式选择；非任务型应用（无 manifest.tasks）保持 once 默认不变。
  const defaultRunModeFor = (appId: string): 'once' | 'scheduled' => {
    const app = apps.find((a) => a.id === appId);
    const tasks = app?.manifest?.tasks;
    return Array.isArray(tasks) && tasks.length > 0 ? 'scheduled' : 'once';
  };

  // 执行器下拉数据源拉取（picker 轻读面）：openQuickDeploy 首拉与弹窗内「重试」
  // 共用同一函数——重试即原位重新拉取，无需关闭弹窗重开。
  const fetchQuickDeployExecutors = useCallback(async () => {
    setQuickDeployLoadError(null);
    try {
      // 执行器下拉走 picker 轻读面（GET /executors/picker）：此前吃 list() 的
      // listLimit(500) 静默截断——执行器超限后按名称/地址搜索对第 501+ 台
      // 真实存在的执行器假阴性。picker 上限 2000，超限以 truncated 显式上报。
      const res = await executorsApi.picker();
      setQuickDeployExecutors(res.items.map(e => ({ id: e.id, name: e.appName, address: e.address, status: e.status })) ?? []);
      setQuickDeployTruncated(res.truncated ? { total: res.total, limit: res.limit } : null);
    } catch (err: unknown) {
      setQuickDeployExecutors([]);
      setQuickDeployTruncated(null);
      setQuickDeployLoadError(err);
    }
  }, []);

  const openQuickDeploy = async (appId: string) => {
    setQuickDeployApp(appId);
    quickDeployForm.resetFields();
    quickDeployForm.setFieldsValue({ runMode: defaultRunModeFor(appId) });
    await fetchQuickDeployExecutors();
  };

  // FORM-IDEM（audit-form-validate-race 残留）：quickDeploying 要到 validateFields
  // 之后才置位 ⇒ 校验在途连点会各发一次 deploy。同步 ref 锁在入口判定（React state
  // 批处理挡不住同一帧连点），复用既有 finally 释放；loading 语义与错误提示不变。
  const quickDeployLockRef = useRef(false);

  const handleQuickDeploy = async () => {
    if (!quickDeployApp || quickDeployLockRef.current) return;
    quickDeployLockRef.current = true;
    try {
      const values = await quickDeployForm.validateFields();
      setQuickDeploying(true);
      const created = await deploymentsApi.deploy(quickDeployApp, {
        executorId: values.executorId || undefined,
        runMode: values.runMode,
        startCommand: values.runMode === 'daemon' ? values.startCommand : undefined,
      });
      // P0（UX-AUDIT-2026-09-21 §P0-2）：审批流的应用，后端**只落待审批行、
      // 不派发**（app-deployment.service.ts 的 `if (app.approvalRequired)` 分支
      // 直接 return）。此前这里无条件弹「部署已创建」——在一个更常用的入口上
      // 谎报成功：用户看到绿色提示就关窗走人，实际什么都不会被派发，一行
      // pending_approval 静静等人批准，而用户不会去审批页（界面刚说创建好了）。
      // 判定必须与详情页 AppDeploymentPage.handleDeploy 同源，否则同一接口
      // 两个入口给出两种结论。
      if (created?.approvalStatus === 'pending_approval') {
        message.info(t('appDeploy.msg.deployPendingApproval'));
      } else {
        message.success(t('appDeploy.msg.deployStarted'));
      }
      setQuickDeployApp(null);
      refreshAfterMutation();
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('appList.deployFail'));
    } finally {
      setQuickDeploying(false);
      quickDeployLockRef.current = false;
    }
  };

  // 页级状态网格的计数：只统计**当前项目口径**下的 apps（未过滤），
  // 与下方面板的「共 N 个」用 filtered 不同——网格说的是机队构成，
  // 面板说的是当前视图。两者口径差异必须可见，故分开计算。
  const runningTotal = apps.filter((a) => a.status === 'running' || a.status === 'active').length;
  const failedTotal = apps.filter((a) => a.status === 'failed').length;
  // P2-2：主列表加载失败时 rawApps 恒为空，计数不是「真实 0」而是「未知」。
  // 统计卡必须以「—」+「数量未知」呈现，绝不能把失败伪装成机队真的没有应用。
  const statsUnknown = loadError !== null;

  const columns = [
    {
      title: t('appList.col.name'),
      dataIndex: 'name',
      key: 'name',
      // COLWIDTH-01（生产反馈「名称列宽度太宽」）：弹性列**必须**给 width。
      //
      // 机理（@rc-component/table 的 useWidthColumns）：`scroll.x` 有值时它先
      // 统计「已给 width 的列」之和，把 `maxFitWidth - 已用` **全部**平摊给
      // 「没给 width 的列」。此前名称列是**唯一**没给 width 的列，于是它独占
      // 了所有剩余空间——实测真实 Chromium：1280px 视口 262px、1440 → 422px、
      // 1920 → 902px、2560 → 1542px（同一份数据，列宽随视口线性膨胀）。
      //
      // 给 260 之后它按比例参与分配，不再吞掉全部余量（口径对齐
      // UserManagementPage：每列都有 width，scroll.x = 各列之和）。
      width: isNarrowTable ? 240 : isCompactTable ? 250 : 260,
      sorter: (a: AppWithStats, b: AppWithStats) => a.name.localeCompare(b.name),
      render: (name: string, record: AppWithStats) => (
        // UI 打磨：名称单行 ellipsis——弹性列内 minWidth:0 + display:block 让省略号生效
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {record.gitRepo && <GithubOutlined style={{ flex: 'none' }} />}
            {/* F-33（DEEP_REVIEW 0ef3bbe）：原 <a onClick> 无 href，改 <Link>（键盘可达 + 真实 href） */}
            <Link to={`/applications/${record.id}`} style={{ minWidth: 0 }}>
              <Text strong style={{ display: 'block' }} ellipsis={{ tooltip: name }}>
                {name}
              </Text>
            </Link>
          </div>
          {record.gitBranch && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('appList.branch', { branch: record.gitBranch })}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: t('appList.col.version'),
      dataIndex: 'version',
      key: 'version',
      width: 90,
      render: (v: string) => <Tag>{v}</Tag>,
    },
    {
      title: t('appList.col.runtime'),
      dataIndex: 'runtime',
      key: 'runtime',
      width: 90,
      render: (v: string) => <Tag color="blue">{runtimeLabel(v, t)}</Tag>,
    },
    {
      title: t('appList.col.status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (s: string) => <Tag color={statusColors[s] || 'default'}>{statusLabels(t)[s] || s}</Tag>,
    },
    {
      title: t('appList.col.instances'),
      key: 'deployStats',
      // LAYOUT-01：150px——「1 / 1 台运行中」+ Badge 在 130px 内折行成两行
      width: 150,
      render: (_: unknown, record: AppWithStats) => {
        // P1-8：统计未取到 → 列内显示「暂不可用」，绝不用 0/暂无部署伪装成功。
        if (!record.statsAvailable) {
          return <Text type="secondary">{t('appList.statsUnavailable.column')}</Text>;
        }
        if (record.totalDeployments === 0) return <Text type="secondary">{t('appList.noDeploy')}</Text>;
        // P1-13：旧实现无条件显示绿色"运行中 X/Y"——部署全部失败后仍显示绿色，
        // 用户以为服务正常。runningCount===0 且有部署时：
        //   · 有失败行 → 红色 Badge + 失败数；
        //   · 无失败（如全部 stopped）→ 中性 Badge，不再冒充运行中。
        if (record.runningCount === 0) {
          const status: 'error' | 'default' = record.failedCount > 0 ? 'error' : 'default';
          const text = record.failedCount > 0
            ? t('appList.deployFailed', { failed: record.failedCount, total: record.totalDeployments })
            : t('appList.deployNotRunning', { total: record.totalDeployments });
          return (
            <Space>
              <Badge status={status} />
              <Text type={record.failedCount > 0 ? 'danger' : 'secondary'} style={{ whiteSpace: 'nowrap' }}>{text}</Text>
            </Space>
          );
        }
        return (
          <Space>
            <Badge status="processing" />
            <Text style={{ whiteSpace: 'nowrap' }}>{t('appList.runningInstances', { running: record.runningCount, total: record.totalDeployments })}</Text>
          </Space>
        );
      },
    },
    {
      title: t('appList.col.lastDeploy'),
      key: 'lastDeployedAt',
      width: 110,
      render: (_: unknown, record: AppWithStats) => {
        if (!record.statsAvailable) {
          return <Text type="secondary">{t('appList.statsUnavailable.column')}</Text>;
        }
        return (
          <Tooltip title={record.lastDeployedAt ? formatDateTime(record.lastDeployedAt) : t('appList.notDeployed')}>
            <Text type={record.lastDeployedAt ? undefined : 'secondary'}>
              {formatRelativeTime(record.lastDeployedAt, t)}
            </Text>
          </Tooltip>
        );
      },
    },
    {
      title: t('appList.col.actions'),
      key: 'actions',
      // FIXEDCOL-01（生产反馈「操作区域没有固定在右侧，编辑只显示到『编』字」）：
      // 根因是**列宽不足导致内容溢出单元格**，不是 fixed 没写。
      //
      // 真实 Chromium 实测（1280px 视口）：操作列 td 宽 210px，而列内
      // 「详情 / 新建部署 / 编辑 / 删除」四个带文字按钮的 .ant-space 实际需要
      // 272px —— 溢出 62px。溢出部分被横向滚动容器裁掉，于是**未滚动时**
      // 右侧正好切在「编辑」的「编」字之后（与用户描述逐字吻合）。
      //
      // 为什么这会让 fixed 看起来失效：`position: sticky` 约束的是 td 自身盒子，
      // 溢出到盒外的内容不参与 sticky，滚动时它跟着内容一起走 —— 用户看到的就是
      // 「操作列没固定住，要拖横向滚动条才能看到」。把列宽给足（> 内容宽）后
      // 溢消失，sticky 立刻恢复正常（已用真实 Chromium 在 scrollLeft 两端验证）。
      //
      // 300px 可容纳中文。更长的翻译允许换行，避免固定列右边缘裁掉删除操作。
      width: 300,
      fixed: 'right' as const,
      render: (_: unknown, record: AppWithStats) => (
        <Space wrap size={[4, 2]} className="cx-res-app-actions">
          <Button
            type="link"
            size="small"
            icon={!isCompactTable && <EyeOutlined />}
            onClick={() => nav(`/applications/${record.id}`)}
          >
            {t('appList.action.detail')}
          </Button>
          <Tooltip title={canDeploy ? t('appList.deployHint') : t('appList.deployDisableHint')}>
            <span>
              <Button
                type="link"
                size="small"
                icon={!isCompactTable && <RocketOutlined />}
                onClick={() => openQuickDeploy(record.id)}
                disabled={!canDeploy}
              >
                {t('appList.action.deploy')}
              </Button>
            </span>
          </Tooltip>
          <Tooltip title={isAdmin ? t('appList.editHint') : t('appList.editDisableHint')}>
            <Button type="link" size="small" onClick={() => handleEdit(record)} disabled={!isAdmin}>{t('appList.action.edit')}</Button>
          </Tooltip>
          {canShareApp(record, isAdmin, me?.id) && <ApplicationShareButton hideIcon={isCompactTable} onClick={() => setShareApp(record)} />}
          <Tooltip title={isAdmin ? t('appList.deleteHint') : t('appList.deleteDisableHint')}>
            {/* P0-3：改为先取影响面再弹 Modal（Popconfirm 装不下逐条后果） */}
            <Button
              type="link"
              size="small"
              danger
              disabled={!isAdmin || deletingId === record.id}
              loading={deletingId === record.id}
              onClick={() => void handleDeleteClick(record)}
            >
              {t('appList.action.delete')}
            </Button>
          </Tooltip>
        </Space>
      ),
    },
  ];

  // S3（R8）：紧凑模式过滤版本/运行时/实例三个低优先列。
  // 列定义本身与 scroll.x 在 ≥1440 保持修复前口径（1100）。
  const compactHiddenKeys = new Set([
    'version', 'runtime', 'deployStats',
    ...(isNarrowTable ? LIST_TABLE_NARROW_HIDDEN_KEYS.applications : []),
  ]);
  const tableColumns = isCompactTable
    ? columns.filter((c) => !compactHiddenKeys.has(String(c.key)))
    : columns;

  return (
    <div className="cx-page cx-list-page cx-res-page">
      {/* UI-03/UI-08：页头标准化（原 Typography.Title+操作区迁入 PageHeader） */}
      <PageHeader
        title={t('appList.title')}
        extra={
          <>
            <Button icon={<ReloadOutlined />} onClick={refreshAfterMutation} loading={loading}>{t('appList.refresh')}</Button>
            <Tooltip title={isAdmin ? undefined : t('appList.uploadDisableHint')}>
              <Button icon={<UploadOutlined />} onClick={() => setUploadModalOpen(true)} disabled={!isAdmin}>
                {t('appList.uploadZip')}
              </Button>
            </Tooltip>
            <Tooltip title={isAdmin ? undefined : t('appList.createDisableHint')}>
              <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate} disabled={!isAdmin}>
                {t('appList.create')}
              </Button>
            </Tooltip>
          </>
        }
      />

      {/* UI-08：首屏错误态（重试+复制错误信息） */}
      {loadError !== null && !loading && (
        <StateError error={loadError} onRetry={() => fetchApps(backendProjectId)} />
      )}

      {/* R1-2：列表截断提示——只在后端回了 X-Result-Truncated: 1 时出现。
          文案带上服务端给的 limit（不硬编码 500），后端调上限后不会撒谎。 */}
      {listTruncation !== null && (
        <Alert
          type="warning"
          showIcon
          title={t('appList.truncated.hint', { limit: listTruncation.limit })}
        />
      )}

      {/* P1-8 / P3-06：辅助统计失败的原位 Warning——主列表照常渲染。
          主文案是用户可读摘要；原始 URL/状态码/技术串收进可展开的技术详情；
          重试只重拉 stats，不带动主列表整页 loading。 */}
      {statsError !== null && (
        <Alert
          type="warning"
          showIcon
          title={t('appList.statsUnavailable.title')}
          description={
            <div>
              <Space wrap size={8}>
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={statsLoading}
                  onClick={() => void fetchStats()}
                >
                  {t('appList.statsUnavailable.retry')}
                </Button>
                <Button
                  size="small"
                  onClick={() => setStatsDetailOpen((v) => !v)}
                >
                  {statsDetailOpen
                    ? t('appList.statsUnavailable.detailCollapse')
                    : t('appList.statsUnavailable.detailToggle')}
                </Button>
                {statsDetailOpen && (
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() => void handleCopyStatsError()}
                  >
                    {t('appList.statsUnavailable.copy')}
                  </Button>
                )}
              </Space>
              {statsDetailOpen && (
                <Typography.Text
                  type="secondary"
                  style={{ display: 'block', fontSize: 12, wordBreak: 'break-all', marginTop: 8 }}
                >
                  {describeStatsError(statsError) || t('stateError.requestFailed')}
                </Typography.Text>
              )}
            </div>
          }
        />
      )}

      {/* 资源域 V5：页级状态网格 + 「筛选与清单同卡」。此前筛选栏是一条裸
          <Space>，与下方表格之间没有归属关系，页头与表体之间空出两段留白。 */}
      <div className="cx-stat-grid cx-stat-grid--apps">
        <div className="cx-stat">
          <span className="cx-stat-label">{t('resPg.appList.totalLabel')}</span>
          <span className="cx-stat-value" data-testid="app-stat-total">{statsUnknown ? '—' : apps.length}</span>
          {/* 脚注写口径，不重复面板副标题（V5：一个数字只出现一次） */}
          <span className="cx-stat-foot">{t('resPg.appList.scope')}</span>
        </div>
        <div className="cx-stat">
          <span className="cx-stat-label">{t('resPg.appList.runningLabel')}</span>
          <span className="cx-stat-value" data-testid="app-stat-running">{statsUnknown ? '—' : runningTotal}</span>
          <span className="cx-stat-foot">{statsUnknown ? t('appList.statsUnknown') : t('resPg.appList.running', { count: runningTotal })}</span>
        </div>
        <div className="cx-stat">
          <span className="cx-stat-label">{t('resPg.appList.failedLabel')}</span>
          <span className={`cx-stat-value${!statsUnknown && failedTotal > 0 ? ' cx-stat-value--danger' : ''}`} data-testid="app-stat-failed">{statsUnknown ? '—' : failedTotal}</span>
          <span className="cx-stat-foot">{statsUnknown ? t('appList.statsUnknown') : t('resPg.appList.failed', { count: failedTotal })}</span>
        </div>
      </div>

      <section className="cx-card cx-res-panel">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('resPg.appList.panelTitle')}</h2>
            <p className="cx-card-sub">{t('resPg.appList.panelSub')}</p>
          </div>
          <div className="cx-card-tools">
            {/* P2-2 同源：主列表失败时面板计数同样未知，不能落「共 0 个应用」。 */}
            <span className="cx-res-count">{statsUnknown ? t('appList.statsUnknown') : t('appList.total', { count: filtered.length })}</span>
          </div>
        </div>

        <div className="cx-toolbar">
          <div className="cx-toolbar-row cx-res-filters">
        <Input
          placeholder={t('appList.searchPlaceholder')}
          aria-label={t('appList.searchPlaceholder')}
          prefix={<SearchOutlined />}
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          allowClear
          style={{ width: 220 }}
        />
        <Select
          placeholder={t('appList.statusFilter')}
          aria-label={t('appList.statusFilter')}
          allowClear
          style={{ width: 160 }}
          value={statusFilter}
          onChange={setStatusFilter}
          suffix={<FilterOutlined />}
          options={[
            { value: 'active', label: t('appList.status.active') },
            { value: 'running', label: t('apps.status.running') },
            { value: 'stopped', label: t('apps.status.stopped') },
            { value: 'deploying', label: t('appList.status.deploying') },
            { value: 'failed', label: t('appList.status.failed') },
          ]}
        />
        <Select
          placeholder={t('appList.runtimeFilter')}
          aria-label={t('appList.runtimeFilter')}
          allowClear
          style={{ width: 150 }}
          value={runtimeFilter}
          onChange={setRuntimeFilter}
          options={runtimeOptions}
        />
        {hasFilters && (
          <Button
            size="small"
            onClick={() => { setSearchText(''); setStatusFilter(undefined); setRuntimeFilter(undefined); }}
          >
            {t('appList.clearFilters')}
          </Button>
        )}
        {hasFilters && (
          <span className="cx-res-count">
            {t('appList.count', { filtered: filtered.length, total: apps.length })}
          </span>
        )}
          </div>
        </div>

        <div className="cx-card-body cx-card-body--table">
      {isMobile ? (
        /* MOBILE-CARD-01：≤768px 卡片列表——此前 7 列表格在 375px 需横向滚动且
           操作列被截断。卡片按首查信息组织：名称+状态 / 版本·运行时 / 运行实例
           （P1-13 语义） / 最后部署 / 操作（详情·部署·编辑·删除）。 */
        <div data-testid="application-mobile-list" className="cx-res-mobile-stack">
          {filtered.length === 0 ? (
            /* 空态区分（与桌面同口径）：筛选无匹配 vs 真空态给创建引导。
               P2-2：主列表失败时统一错误块已在页面上方呈现，这里必须门控掉空态——
               否则「读取失败」被伪装成「真的 0 个应用 + 创建引导」，诱导重复创建。 */
            loadError !== null ? null : shouldShowSkeleton(loading, loadError, apps.length) ? (
              <PageSkeleton variant="cards" />
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={hasFilters ? t('appList.empty.noMatch') : t('appList.empty.none')}>
                {!hasFilters && isAdmin && (
                  <Button type="primary" onClick={handleCreate}>{t('appList.empty.createFirst')}</Button>
                )}
              </Empty>
            )
          ) : (
            filtered.slice((mobilePage - 1) * MOBILE_PAGE_SIZE, mobilePage * MOBILE_PAGE_SIZE).map((record) => (
              <article key={record.id} className="cx-card cx-res-mobile-card">
                <div className="cx-res-mobile-card-head">
                  <Link to={`/applications/${record.id}`} className="cx-res-app-link">
                    {record.name}
                  </Link>
                  <Tag color={statusColors[record.status] || 'default'} style={{ marginInlineEnd: 0 }}>
                    {statusLabels(t)[record.status] || record.status}
                  </Tag>
                </div>
                <div className="cx-res-tag-list">
                  {record.version && <span className="cx-res-tag">{record.version}</span>}
                  <span className="cx-res-group-chip">{runtimeLabel(record.runtime, t)}</span>
                </div>
                <div className="cx-res-mobile-card-meta">
                  {!record.statsAvailable
                    ? t('appList.statsUnavailable.column')
                    : record.totalDeployments === 0
                      ? t('appList.noDeploy')
                      : record.runningCount > 0
                        ? t('appList.runningInstances', { running: record.runningCount, total: record.totalDeployments })
                        : record.failedCount > 0
                          ? t('appList.deployFailed', { failed: record.failedCount, total: record.totalDeployments })
                          : t('appList.deployNotRunning', { total: record.totalDeployments })}
                  {' · '}
                  {t('appList.col.lastDeploy_colon')}
                  {!record.statsAvailable
                    ? t('appList.statsUnavailable.column')
                    : record.lastDeployedAt
                      ? formatRelativeTime(record.lastDeployedAt, t)
                      : t('appList.notDeployed')}
                </div>
                <div className="cx-res-mobile-card-actions">
                  <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => nav(`/applications/${record.id}`)}>
                    {t('appList.action.detail')}
                  </Button>
                  <Tooltip title={canDeploy ? t('appList.deployHint') : t('appList.deployDisableHint')}>
                    <span>
                      <Button type="link" size="small" icon={<RocketOutlined />} onClick={() => openQuickDeploy(record.id)} disabled={!canDeploy}>
                        {t('appList.action.deploy')}
                      </Button>
                    </span>
                  </Tooltip>
                  <Tooltip title={isAdmin ? t('appList.editHint') : t('appList.editDisableHint')}>
                    <Button type="link" size="small" onClick={() => handleEdit(record)} disabled={!isAdmin}>{t('appList.action.edit')}</Button>
                  </Tooltip>
                  {canShareApp(record, isAdmin, me?.id) && <ApplicationShareButton onClick={() => setShareApp(record)} />}
                  <Tooltip title={isAdmin ? t('appList.deleteHint') : t('appList.deleteDisableHint')}>
                    <Button type="link" size="small" danger disabled={!isAdmin || deletingId === record.id} loading={deletingId === record.id} onClick={() => void handleDeleteClick(record)}>
                      {t('appList.action.delete')}
                    </Button>
                  </Tooltip>
                </div>
              </article>
            ))
          )}
          {filtered.length > MOBILE_PAGE_SIZE && (
            <Pagination
              size="small"
              current={mobilePage}
              pageSize={MOBILE_PAGE_SIZE}
              total={filtered.length}
              onChange={setMobilePage}
              style={{ alignSelf: 'flex-end' }}
            />
          )}
        </div>
      ) : (
      <Table
        rootClassName="cx-table-scroll"
        columns={tableColumns}
        dataSource={filtered}
        rowKey="id"
        loading={loading}
        // COLWIDTH-01 / FIXEDCOL-01：scroll.x **恰好等于**各列 width 之和
        // （260 + 90 + 90 + 100 + 150 + 110 + 300 = 1100），口径对齐
        // UserManagementPage（其 scroll.x=1010 也正是各列之和）。
        //
        // 两条边界都实测过：
        //  · 小于列宽之和 → rc-table 的 useWidthColumns 反向压缩弹性列（名称列
        //    被压到 262px），且表格宽度可能 ≤ 容器宽 → 横向滚动量为 0，fixed 列
        //    失去参照系、在容器内跟着内容滚（用户看到的「没固定住」）；
        //  · 大于列宽之和 → 多出一截纯空白滚动区，稍窄的视口下会有一整列被固定
        //    列完全盖住（实测 1140 时 1280px 视口的「最后部署」列被遮挡）。
        // 恰好等于之和时：宽屏按比例放大铺满（无横向滚动），窄屏才出现最小必要的
        // 横向滚动量。改任一列 width 必须同步本值（守卫见
        // __tests__/application-list-column-layout.test.tsx）。
        // S3（R8）：紧凑四列（名称 250 + 状态 100 + 最后部署 110 + 操作 300 = 760）
        // 在 1024 的 762 内容宽内，无内部横滚；≥1440 仍为 1100。
        scroll={{ x: isNarrowTable ? 640 : isCompactTable ? 760 : 1100 }}
        // D-P2-10（设计审计）：主表此前无 pagination prop，antd 默认分页不带
        // 总数——用户看不到一共多少应用。补 showTotal（客户端筛选后的总数）。
        pagination={{
          showSizeChanger: true,
          showTotal: (n) => t('appList.total', { count: n }),
        }}
        locale={{
          emptyText: shouldShowSkeleton(loading, loadError, apps.length)
            ? <PageSkeleton variant="table" />
            : (loadError
              /* P2-2：undefined 会落回 antd 默认「暂无数据」空态；这里必须显式 null，
                 让失败态只保留页面上方统一错误块（桌面端同样不得出现空态）。 */
              ? null
              : (hasFilters
                ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('appList.empty.noMatch')} />
                : (
                  /* 真空态给「下一步动作」引导（对齐 TaskListPage empty.none CTA 口径）：
                     机群上一个应用都没有时，创建/上传是唯一有意义的下一步 */
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('appList.empty.none')}>
                    {isAdmin && <Button type="primary" onClick={handleCreate}>{t('appList.empty.createFirst')}</Button>}
                  </Empty>
                ))),
        }}
      />
      )}
        </div>
      </section>

      {/* Create/Edit Modal */}
      <ApplicationFormModal
        open={modalOpen}
        editingApp={editingApp}
        form={form}
        saving={saving}
        mutexGroups={mutexGroups}
        mutexGroupsLoadError={mutexGroupsLoadError}
        canCreateGroup={isAdmin}
        canEditProject={isAdmin}
        onOk={handleSubmit}
        onCancel={() => setModalOpen(false)}
        onRetryMutexGroups={() => void fetchMutexGroups()}
        onCreateMutexGroup={() => setGroupModalOpen(true)}
      />

      {/* MUTEX-01: 内联新建互斥组——建完自动选中，不打断应用编辑流 */}
      <Modal
        title={t('appList.mutexGroup.title')}
        open={groupModalOpen}
        onOk={handleGroupSave}
        onCancel={() => setGroupModalOpen(false)}
        confirmLoading={groupSaving}
        destroyOnHidden
        width={440}
      >
        <Form form={groupForm} layout="vertical">
          <Form.Item
            name="name"
            label={t('appList.mutexGroup.name')}
            rules={[
              { required: true, message: t('appList.mutexGroup.nameRequired') },
            ]}
            tooltip={{
              title: t('appList.mutexGroup.nameTooltip'),
              icon: <InfoCircleOutlined />,
            }}
          >
            <Input placeholder="ziniao-browser" maxLength={64} />
          </Form.Item>
          <Form.Item
            name="maxConcurrentPerDevice"
            label={t('appList.mutexGroup.maxConcurrent')}
            initialValue={1}
            tooltip={{
              title: t('appList.mutexGroup.maxConcurrentTooltip'),
              icon: <InfoCircleOutlined />,
            }}
          >
            <InputNumber min={1} max={100} precision={0} style={{ width: 140 }} />
          </Form.Item>
          {/* N-15：组作用域——单点互斥（设备维度，存量）/ 全局互斥（跨设备串行） */}
          <Form.Item
            name="scope"
            label={t('appList.mutexGroup.scope')}
            initialValue="device"
            tooltip={{
              title: t('appList.mutexGroup.scopeTooltip'),
              icon: <InfoCircleOutlined />,
            }}
          >
            <Select style={{ width: 240 }}>
              <Select.Option value="device">
                {t('appList.mutexGroup.scopeDevice')}
              </Select.Option>
              <Select.Option value="global">
                {t('appList.mutexGroup.scopeGlobal')}
              </Select.Option>
            </Select>
          </Form.Item>
          <Form.Item
            name="description"
            label={t('appList.mutexGroup.description')}
          >
            <Input.TextArea rows={2} placeholder={t('appList.mutexGroup.descriptionPlaceholder')} />
          </Form.Item>
        </Form>
      </Modal>

      {/* Upload Modal */}
      <Modal
        title={t('appList.upload.title')}
        open={uploadModalOpen}
        onOk={handleUpload}
        onCancel={() => setUploadModalOpen(false)}
        confirmLoading={uploading}
        afterOpenChange={(open) => { if (open) uploadForm.resetFields(); }}
        destroyOnHidden
      >
        <Form form={uploadForm} layout="vertical">
          <Form.Item
            name="name"
            label={t('appList.field.name')}
            rules={[{ required: true, message: t('appList.field.nameRequired') }]}
            tooltip={{
              title: t('appList.upload.nameTooltip'),
              icon: <InfoCircleOutlined />,
            }}
          >
            <Input placeholder="my-app" />
          </Form.Item>
          <Form.Item
            name="runtime"
            label={t('appList.field.runtime')}
            initialValue="node"
            tooltip={{
              title: t('appList.upload.runtimeTooltip'),
              icon: <InfoCircleOutlined />,
            }}
          >
            <Select options={runtimeOptions} />
          </Form.Item>
          <Form.Item
            name="version"
            label={t('appList.field.version')}
            tooltip={{
              title: t('appList.upload.versionTooltip'),
              icon: <InfoCircleOutlined />,
            }}
          >
            <Input placeholder="1.0.1" />
          </Form.Item>
          <Form.Item
            name="file"
            label={t('appList.upload.zip')}
            rules={[{ required: true, message: t('appList.upload.zipRequired') }]}
            valuePropName="fileList"
            getValueFromEvent={normFileList}
            tooltip={{
              title: t('appList.upload.zipTooltip'),
              icon: <InfoCircleOutlined />,
            }}
          >
            <Upload maxCount={1} beforeUpload={beforeZipUpload} accept=".zip">
              <Button icon={<UploadOutlined />}>{t('appList.upload.choose')}</Button>
            </Upload>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('appList.deploy.title')}
        open={quickDeployApp !== null}
        onOk={handleQuickDeploy}
        onCancel={() => setQuickDeployApp(null)}
        confirmLoading={quickDeploying}
        okText={t('appList.deploy.ok')}
        cancelText={t('appList.deploy.cancel')}
        destroyOnHidden
      >
        <Form form={quickDeployForm} layout="vertical">
          {/* picker 拉取失败的原位错误态（UI-16 口径）：标题复用既有
              appList.executorListFail 文案，StateError 自带「重试 + 复制」双动作
              ——重试走 fetchQuickDeployExecutors 原位重新拉取，不必关窗重开。 */}
          {quickDeployLoadError ? (
            <StateError
              error={quickDeployLoadError}
              title={t('appList.executorListFail')}
              onRetry={() => void fetchQuickDeployExecutors()}
              style={{ padding: 12, marginBottom: 16 }}
            />
          ) : null}
          <Form.Item
            name="executorId"
            label={t('appList.deploy.executor')}
          >
            <Select
              placeholder={t('appList.deploy.executorPlaceholder')}
              allowClear
              showSearch
              // 执行器随接入增长，按名称/地址键入过滤（label 已含 "name (address)"）
              optionFilterProp="label"
              options={quickDeployExecutors.map(e => ({ value: e.id, label: `${e.name} (${e.address})`, disabled: e.status !== 'online' }))}
              // 失败时下拉空态不得谎报「无可用执行器」（执行器可能有，只是没拉到）
              notFoundContent={quickDeployLoadError ? t('appList.executorListFail') : t('appList.deploy.executorEmpty')}
            />
          </Form.Item>
          {/* picker 超限的显式告警：候选只有前 limit 台，用户必须知情
              （named Form.Item 只能单子节点，告警放 Form.Item 兄弟位） */}
          {quickDeployTruncated && (
            <Text type="warning" style={{ fontSize: 12, display: 'block', marginTop: -12, marginBottom: 16 }}>
              {t('execList.truncated', { total: quickDeployTruncated.total, limit: quickDeployTruncated.limit })}
            </Text>
          )}
          {/* P1-15：runMode 字段 + 模式说明复用共享组件（旧实现此处无任何模式说明）。 */}
          <DeployModeFields buttonStyle="outline" />
        </Form>
      </Modal>
      <ApplicationShareModal open={shareApp !== null} applicationId={shareApp?.id ?? ''} applicationName={shareApp?.name ?? ''} onClose={() => setShareApp(null)} />
    </div>
  );
}
