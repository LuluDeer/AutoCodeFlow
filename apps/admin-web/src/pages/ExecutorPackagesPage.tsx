import { useState, useEffect, useCallback, useRef } from 'react';
import { Table,
  Button,
  Input,
  Select,
  Space,
  Tag,
  Tooltip,
  Modal,
  Checkbox,
  Alert,
  Typography,
  Badge,
  Card,
  theme } from 'antd';
import { message } from '../utils/toast';
// MODAL-01：命令式 Modal.* 从 utils/modal 取（吃暗色主题 + i18n locale）；<Modal> JSX 仍用 antd。
import { Modal as confirmModal } from '../utils/modal';
import type { ColumnsType } from 'antd/es/table';
import {
  CloudDownloadOutlined, SendOutlined, DeleteOutlined,
  ReloadOutlined, PlusOutlined, StopOutlined, CheckCircleOutlined,
  LeftOutlined, RightOutlined,
} from '@ant-design/icons';
import {
  listPackages, deletePackage, pushPackage,
  deprecatePackage, activatePackage, downloadPackage,
} from '../api/executor-packages';
import type { ExecutorPackage } from '../api/executor-packages';
import { executorsApi } from '../api/executors';
import { getErrMsg, showApiError } from '../utils/error';
import { withFailureAction } from '../utils/failure-action';
// UI 打磨：时间列统一走 timeFormat 工具（对齐 ProjectsPage/ApplicationListPage 用法）
import { formatDateTime } from '../utils/timeFormat';
// D-P2-02b（设计审计 2026-09-22）：包类型读面走唯一事实源 runtimeLabel
// （node/python 映射成展示名；universal 不在映射表，按设计回退原始 token）。
import { runtimeLabel } from '../utils/runtime-label';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
import PageSkeleton from '../components/PageSkeleton';
import StateError from '../components/StateError';
import { StablePagingSwitch } from '../components/StablePagingSwitch';
import { Empty as AntEmpty } from 'antd';
// B-4：包名搜索防抖——复用既有 useDebounce hook（CommandPalette 同源）
import { useDebounce } from '../hooks/useDebounce';
import { useIsMobile } from '../hooks/useIsMobile';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../i18n';
import '../styles/resource-pages-v5.css';

const { Text } = Typography;

interface Executor { id: string; name: string; address: string; status: string; executorVersion?: string; }
interface PushResult { executorId: string; address: string; success: boolean; error?: string; queued?: boolean; commandId?: string; status?: 'queued' | 'success' | 'error'; }

// R139：扩展名 / 大小上限与上传弹窗一起外提到 pages/executor-packages/
// （本文件体量在 source-size-baseline 顶格，新增逻辑不再往里加行）。
import UploadPackageModal from './executor-packages/UploadPackageModal';
import ExecutorPackagesMobileList from './executor-packages/ExecutorPackagesMobileList';
import { packageTypeOptions } from './executor-packages/package-meta';

/** 服务端分页固定每页 20 条（桌面 Table 与移动卡片共用）。 */
const PAGE_SIZE = 20;

// B-9：补后端真实枚举 uploading（executor-package.entity.ts:19）——此前缺失，
// 上传中的包被渲染成裸 token，状态筛选也筛不出「上传中」。
const STATUS_TAG = (t: (k: string) => string): Record<string, { color: string; label: string }> => ({
  active: { color: 'green', label: t('execPkg.status.active') },
  deprecated: { color: 'orange', label: t('execPkg.status.deprecated') },
  uploading: { color: 'blue', label: t('execPkg.status.uploading') },
  deleted: { color: 'red', label: t('execPkg.status.deleted') },
});

function fmtBytes(b?: number) {
  if (!b) return '—';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 「上传者」列的可读化（导出供测试）。
 *
 * 该字段有两个来源，长度差一个数量级：
 *   · 真人上传 → `admin`（用户名，短）；
 *   · 执行器 Agent 自动产包 → `agent:sop:<executorUuid>`（46 字符）。
 * 后者在 100px 列里会被折成 4 行，把行高撑开。这里保留**可辨认的前缀**
 * （`agent:sop:` + uuid 前 8 位），完整值由调用方放进 tooltip。
 */
export function shortUploader(v: string): string {
  const m = /^agent:sop:([0-9a-f-]{8})/i.exec(v);
  if (m) return `agent:sop:${m[1]}`;
  return v;
}

/**
 * §2.1 keyset 分页的前端状态：游标**栈** + 当前索引。
 *
 * 照抄 ExecutionsPage 的同一套范式（那边已被 14 条用例钉死，不另造一套）：
 * 游标分页没有「跳到第 N 页」——后端只给「下一页」令牌（`nextCursor`），
 * **没有**「上一页」令牌，要支持「上一页」客户端必须自己记住走过的路径。
 *
 * 约定：`stack[0]` 恒为第 1 页的起点，`stack[i]` 是「要显示第 i+1 页时要发给
 * 后端的 cursor」。栈里存的是**不透明**令牌，前端一律原样回传，绝不解析拼接。
 */
type CursorStack = {
  /** stack[0] 恒为 null（= 不带 cursor 参数）；stack[i] 为第 i+1 页的游标。 */
  stack: (string | null)[];
  /** 当前页在栈中的下标（0-based）。 */
  index: number;
};

/**
 * 栈的初始形态。
 *
 * `firstPageCursor === undefined` → `stack = [null]`：第 1 页**不带** cursor 参数，
 * 后端走原 OFFSET 路径（关闭开关时的现有行为，逐字节不变）。
 * `firstPageCursor === ''` → `stack = ['']`：第 1 页带 `cursor=`（空串），
 * 后端走 keyset 分支的起点。
 *
 * 这两种形态必须在**状态层**就分开，而不是在渲染期用 `??` 归一——一旦糊成
 * 「空串也当没传」，keyset 起点就永远进不去（axios 会把 undefined 的键整个丢掉，
 * 把空串序列化成 `cursor=`，两者在网络层是可区分的，别在本地先毁掉这个区分）。
 */
const initialCursorStack = (
  firstPageCursor: string | undefined,
): CursorStack => ({ stack: [firstPageCursor ?? null], index: 0 });

/** 包列表空态：筛选无匹配 ≠ 从未上传，后者才引导上传，前者只提供清除筛选。 */
function PackageListEmpty({ hasFilters, onClear }: { hasFilters: boolean; onClear: () => void }) {
  const { t } = useTranslation();
  if (!hasFilters) {
    return <AntEmpty image={AntEmpty.PRESENTED_IMAGE_SIMPLE} description={t('execPkg.empty')} />;
  }
  return (
    <AntEmpty image={AntEmpty.PRESENTED_IMAGE_SIMPLE} description={t('execPkg.empty.noMatch')}>
      <Button type="link" size="small" onClick={onClear}>{t('execPkg.clearFilters')}</Button>
    </AntEmpty>
  );
}

type PackagesTableProps = {
  columns: ColumnsType<ExecutorPackage>; rows: ExecutorPackage[]; loading: boolean; loadError: unknown;
  selectedIds: string[]; onSelectionChange: (ids: string[]) => void; page: number; total: number;
  stablePaging: boolean; onPageChange: (page: number) => void; hasFilters: boolean; onClearFilters: () => void;
};

/**
 * 桌面 Table（原 JSX 原样外提）。
 *
 * 本页主函数体在 size-cap 基线顶格（functionLines=929），移动卡片分支必须
 * 独占预算，故把桌面表格整体外提。输出与迁移前一致：列、选择、scroll、
 * 页码（keyset 模式整体隐藏）、空态骨架与筛选空态的语义全部保留。
 */
function PackagesTable({
  columns, rows, loading, loadError, selectedIds, onSelectionChange,
  page, total, stablePaging, onPageChange, hasFilters, onClearFilters,
}: PackagesTableProps) {
  const { t } = useTranslation();
  return (
    <Table<ExecutorPackage>
      rowKey="id" columns={columns} dataSource={rows} size="small"
      rowSelection={{ selectedRowKeys: selectedIds, onChange: (keys) => onSelectionChange(keys as string[]) }}
      loading={loading}
      scroll={{ x: 1090 }}
      pagination={stablePaging ? false : {
        current: page, pageSize: PAGE_SIZE, total, onChange: onPageChange,
        showTotal: (totalCount) => t('execPkg.countRows', { count: totalCount }),
      }}
      locale={{
        emptyText: loading && rows.length === 0 ? <PageSkeleton variant="table" rows={4} />
          : loadError ? null : <PackageListEmpty hasFilters={hasFilters} onClear={onClearFilters} />,
      }}
    />
  );
}

/**
 * R5 缺陷（D 组 P2-4）：读失败 ≠ 0 个包——错误块在场时卡头计数改报「数量未知」，
 * 不再用「共 0 个包」把失败伪装成空库（真·空库仍显示「共 0 个包」）。
 */
export default function ExecutorPackagesPage() {
  const { t } = useTranslation();
  // F-15（DEEP_REVIEW 0ef3bbe）：浅填充走 antd token，暗色主题自适应。
  const { token } = theme.useToken();
  const statusTags = STATUS_TAG(t);
  // 包类型选项的展示名走 i18n（复用 install.type.* 既有词条；筛选与上传弹窗共用）。
  const typeOptions = packageTypeOptions(t);
  const [rows, setRows] = useState<ExecutorPackage[]>([]);
  const [total, setTotal] = useState(0);
  /**
   * keyset 分支专有的「下一页」令牌。`null` = 末页；关掉开关时恒为 `null`
   * （OFFSET 响应里连这个键都没有，见 `ExecutorPackageListResult#nextCursor`）。
   */
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  // B-4：search 直接进 load 的 useCallback 依赖 + useEffect [load]，此前每个
  // 键入字符都触发一次全量请求。输入框仍绑定原始 search（即时回显），列表
  // 查询读 300ms 防抖后的值（CommandPalette 同款纪律）。
  const debouncedSearch = useDebounce(search, 300);
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const isMobile = useIsMobile();

  /**
   * §2.1「稳定翻页」开关——默认**关闭**。
   *
   * 关闭 = 完全走既有的 OFFSET 分页：请求里**不带** `cursor` 参数，后端走原
   * 路径、响应逐字节不变（连 `nextCursor` 这个键都不出现），页面行为与本轮改动
   * 之前完全一致。这是刻意保留的零风险默认值：keyset 是加性能力，不是默认切换。
   *
   * 打开 = 走 keyset 分页：列表底部换自绘的「上一页 / 下一页」+ 游标栈，
   * **不再提供页码跳转**（游标分页没有"第 N 页"这个概念）。
   */
  const [stablePaging, setStablePaging] = useState(false);
  /**
   * 游标栈（仅 keyset 模式有意义）。`stack[0]` 在关闭开关时是 `null`（第 1 页
   * **不带** cursor 参数）；开关打开时由 `toggleStablePaging` 重置成 `''`
   * （空串 = keyset 起点）。两种形态在状态里就是不同的值，不在渲染期糊成同一个。
   */
  const [cursorState, setCursorState] = useState<CursorStack>(() => initialCursorStack(undefined));

  /**
   * 重置游标栈（回到第 1 页）。
   *
   * **所有会改变结果集的入口都必须调用它**：带着旧筛选的游标继续翻，游标里的
   * (createdAt, id) 与新的过滤条件毫无关系，后端的游标条件与过滤器取交集后会
   * 返回"从某条不相干的行往后"的错乱结果——不报错、不空白，只是内容错了。
   *
   * `keysetStart` 决定重置到哪条路径的首页：
   *   · `false` → `stack = [null]`（第 1 页不带 cursor 参数，OFFSET 路径）；
   *   · `true`  → `stack = ['']`（第 1 页带 `cursor=`，keyset 起点）。
   */
  const resetCursorStack = (keysetStart: boolean) => {
    setCursorState(initialCursorStack(keysetStart ? '' : undefined));
  };

  /**
   * 当前请求应携带的游标。
   *
   * `undefined` = 不带该参数（axios 把键整个丢掉）→ 后端 OFFSET 分支；
   * `''`        = `?cursor=` → 后端 keyset 起点；
   * 非空串      = keyset 中途页。
   *
   * 关闭开关时恒为 `undefined`（外加把栈重置回 `[null]` 双保险）：默认路径的
   * 请求参数里**不可能**出现 cursor——这是"旧路径没被碰到"的可执行保证。
   */
  const activeCursor = stablePaging ? cursorState.stack[cursorState.index] ?? '' : undefined;

  // UI-16 竞态守卫：筛选、分页、刷新或重试快速重入时，仅最新请求允许更新列表状态。
  const loadSeq = useRef(0);

  // 2026-10-23：多选批量删除。此前只有逐行删除，6 个 agent 产出的
  // `sop-candidate` 包要清 6 次；批量卸载/清理历史包是常态操作。
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);

  const [pushTarget, setPushTarget] = useState<ExecutorPackage | null>(null);
  const [executors, setExecutors] = useState<Executor[]>([]);
  // P3-12（executor lifecycle audit）：执行器列表拉取失败必须与「机群为空」
  // 区分——旧实现 catch 里直接 setExecutors([])，弹窗断言「暂无在线调度机」，
  // 把一次网络失败渲染成了从未观测过的机群状态。
  const [executorsLoadError, setExecutorsLoadError] = useState(false);
  // P1-TRUNC：executorsApi.list() 有 500 行硬上限。候选只是前 N 台时
  // 「推送全部在线」不能冒充「全部」——显式标记并禁用该模式。
  const [pushTruncation, setPushTruncation] = useState<{ limit: number; total: number } | null>(null);
  const [pushAll, setPushAll] = useState(true);
  const [selectedExecutors, setSelectedExecutors] = useState<string[]>([]);
  const [pushing, setPushing] = useState(false);
  const [pushResults, setPushResults] = useState<PushResult[] | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  // B-3：弃用/激活行级 pending——此前快速双击连发两个请求（第二次对已翻转
  // 的状态再翻转，后端 400/状态抖动）。与 downloadingId/pushing 同纪律。
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // P2-8：「推送全部」的唯一目标集合——推送范围/按钮禁用/计数文案三处共用。
  const onlineExecutors = executors.filter(e => e.status === 'online');

  // 补充 P2：机队执行器版本分布——包表与机队 executorVersion 关联，让管理员一眼
  // 看到执行器是否处在混合版本（漂移）状态。旧实现整页无任何机队版本信息，
  // 推送了新包也不知道哪些执行器还跑旧版。
  const [fleetVersions, setFleetVersions] = useState<Record<string, number>>({});
  // R189（P3-5）：读**失败**必须能与「机队确实没有版本漂移」区分开。
  // 旧实现 `catch {}` 空吞 + 渲染处 `fleetVersionKeys.length > 0 &&` 门控
  // ⇒ 失败时**整行摘要消失** ⇒ 管理员得出「**机队没有版本漂移**」的相反结论
  // ⇒ **恰好在最需要它的时候不去看它**（本摘要的用途正是「推送新包后知道谁还跑旧版」）。
  // ⚠️ 同页推送弹窗早已用正确口径（`execPkg.push.executorsLoadError`，明写
  // 「这并不代表没有在线调度机」）⇒ 同一页两套口径，这里对齐。
  const [fleetVersionsLoadError, setFleetVersionsLoadError] = useState<unknown>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await executorsApi.list();
        if (cancelled) return;
        const dist: Record<string, number> = {};
        for (const e of list ?? []) {
          const v = e.executorVersion || 'unknown';
          dist[v] = (dist[v] ?? 0) + 1;
        }
        setFleetVersions(dist);
        setFleetVersionsLoadError(null);
      } catch (err: unknown) {
        if (cancelled) return;
        // 不再静默：**没读到 ≠ 没有漂移**。
        setFleetVersionsLoadError(err);
      }
    })();
    return () => { cancelled = true; };
  }, []);
  const fleetVersionKeys = Object.keys(fleetVersions);
  const fleetDriftCount = fleetVersionKeys.length;

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    const seq = ++loadSeq.current;
    // silent = 后台轮询（30s 自动刷新）：不动 loading / 页内错误态。
    // 非 silent 会把整张表切成加载态——用户正在读行、选行时每 30s 闪一次，
    // 而且失败会弹 toast 打断（连续失败就是持续噪音）。与 AgentSessionsPage /
    // SopsPage 的 B-14 同款口径。
    if (!opts?.silent) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const res = await listPackages({
        page, pageSize: PAGE_SIZE,
        name: debouncedSearch || undefined,
        type: typeFilter || undefined,
        status: statusFilter || undefined,
        // keyset 三态的**唯一**出口，落在下面这个三元里：
        //   · 关闭开关 → 整个 `cursor` 键都不出现（`{}`），请求与改动前完全一致；
        //   · 打开开关 → 空串（`?cursor=`，keyset 起点）或上一页返回的不透明游标。
        //
        // 为什么不是恒传 `cursor: activeCursor` 让 axios 丢弃 undefined：键要
        // 不要在**我们**这一层就必须确定——"旧路径逐字节不变"是硬要求，把它押在
        // axios 的序列化细节上等于把风险外包给库版本。
        ...(activeCursor === undefined ? {} : { cursor: activeCursor }),
      });
      if (seq !== loadSeq.current) return;
      // 后端响应里本就带 `status`（executor_packages.status 列）。此前这里用
      // `pkg.isLatest ? 'active' : 'deprecated'` 覆盖它，而 `isLatest` 在后端
      // **不存在**（恒 undefined）——后果不是"少显示一个字段"：每个包都被渲染成
      // 已弃用，且推送按钮的 `disabled={row.status !== 'active'}` 使**推送功能
      // 对全部包不可达**。如实使用响应里的值即可。
      setRows(res.items);
      setTotal(res.total);
      // `nextCursor` 只在 keyset 分支出现（OFFSET 分支连键都没有），如实落库；
      // 关闭开关时强制清空，避免切回 OFFSET 后残留上一模式的末页标记。
      setNextCursor(stablePaging ? res.nextCursor ?? null : null);
      setLoadError(null);
    } catch (err: unknown) {
      if (seq !== loadSeq.current) return;
      // 后台轮询失败：保留旧数据、不弹 toast（与 AgentSessionsPage B-14 同款）。
      // 手动刷新/首屏失败仍走页内错误态 + 提示。
      if (!opts?.silent) {
        setLoadError(err);
        showApiError(err, t('execPkg.loadFail'));
      }
    } finally {
      if (seq === loadSeq.current && !opts?.silent) setLoading(false);
    }
  }, [page, debouncedSearch, typeFilter, statusFilter, activeCursor, stablePaging, t]);

  useEffect(() => {
    load();
    // 与 AppDeploymentPage 对齐：依赖变化/卸载时作废本 effect 发起的旧请求。
    return () => { loadSeq.current += 1; };
  }, [load]);

  /**
   * R139 / P2-2：**结果集一变就清空选中**。
   *
   * 翻页 / 搜索 / 两个筛选 / 游标任一变化，上一页勾选的行就"看不见了"，而
   * `selectedIds` 此前没有任何清空路径 ⇒ 批量条挂着上一页的数量，批量删除
   * 对空目标集直接 `return`（按钮可点但无反馈）；跨页混选时更糟——确认框只
   * 说本页条数，批量条却报更大的数字（**破坏性操作的作用域与提示不符**）。
   *
   * 这条纪律照抄 `ExecutionsPage`（「翻页/筛选变化后跨页选中行不再可见——
   * 清空选中防误比」）。批量删除是**破坏性**操作，比对比选择更该守。
   * `cursorState` 是对象、只在翻页/重置时换引用，按引用比较即正确。
   */
  useEffect(() => {
    setSelectedIds([]);
  }, [page, debouncedSearch, typeFilter, statusFilter, cursorState]);

  /**
   * keyset 模式下本页是否还有下一页。
   *
   * 严谨区分三种来源（**不能**用 `!!nextCursor` 一句糊过去）：
   *   · 关闭开关 → 根本不是 keyset 模式，`nextCursor` 键不存在 → 这里恒为 null；
   *   · keyset 且 `nextCursor === null` → 后端明确说「已到末页」→ 禁用下一页；
   *   · keyset 且拿到了字符串 → 还有下一页。
   *
   * 关闭开关时即使 state 里残留了值也不认（`stablePaging &&`）——那只会让
   * 页码分页的底部凭空多出一个禁用的自绘分页器。
   */
  const canNext = stablePaging && nextCursor !== null;

  /**
   * 下一页：把刚拿到的游标压栈并前进一格（无游标或到末页时不动）。
   *
   * 连点安全：第二次点击时 `nextCursor` 可能仍是同一个令牌（state 尚未被新响应
   * 覆盖），下面「同一游标不重复压栈」的判据会把第二下变成空操作，不会在栈里
   * 堆出重复条目、也不会跳过一页。
   */
  const goNext = () => {
    if (!canNext || nextCursor === null) return;
    setCursorState((s) => {
      const stack = s.stack.slice(0, s.index + 1);
      if (stack[stack.length - 1] === nextCursor) return s;
      stack.push(nextCursor);
      return { stack, index: stack.length - 1 };
    });
  };

  /** 上一页：在栈内回退一格（栈首禁用）。 */
  const goPrev = () => {
    setCursorState((s) => (s.index > 0 ? { ...s, index: s.index - 1 } : s));
  };

  /** 开关切换：两条路径的首页语义不同，必须重置栈，否则会带着上一模式的游标越界。 */
  const toggleStablePaging = (next: boolean) => {
    setStablePaging(next);
    resetCursorStack(next);
    // keyset 没有"第 N 页"的坐标系，切模式后页码回 1（关闭时也回 1，避免
    // 「页码 5 + 无游标」的自相矛盾组合）。
    setPage(1);
  };

  // 补充 P2：自动刷新——包表/推送结果会异步变化（入队任务完成、状态翻转），
  // 旧实现必须手动点刷新。30s 轮询一次；弹窗打开或正在加载时跳过，避免打断交互。
  // F-16（UIAUDIT P3-9）：跳过判据改走 ref 镜像——旧实现把 loading/uploadOpen/
  // pushTarget 放进依赖数组，每次 load 完成 loading 翻转都会拆掉重建 interval
  // （30s 节拍从上次完成时刻重启，持续漂移）。守卫读 ref 后依赖只剩 load，
  // 节拍稳定（load 本身仅随筛选/分页参数变化而重建，属语义性重建）。
  const pollGateRef = useRef({ loading, uploadOpen, pushTarget });
  pollGateRef.current = { loading, uploadOpen, pushTarget };
  useEffect(() => {
    const timer = setInterval(() => {
      // 失焦暂停：后台标签页不刷新（对齐 AgentSessionsPage/ExecutionsPage 先例），
      // 回前台下一拍自然恢复。
      if (document.visibilityState !== 'visible') return;
      const gate = pollGateRef.current;
      if (gate.loading || gate.uploadOpen || !!gate.pushTarget) return;
      // silent：轮询不得把表格切成加载态/弹错（用户可能在读行、勾选）。
      void load({ silent: true });
    }, 30000);
    return () => clearInterval(timer);
  }, [load]);

  const loadPushExecutors = async () => {
    setExecutorsLoadError(false);
    try {
      const list = await executorsApi.list();
      setExecutors(list.map(e => ({ id: e.id, name: e.appName, address: e.address, status: e.status })));
      // P1-TRUNC：list() 静默截到 listLimit 行。用 runtime-config 的全量数
      // 与上限判截断；轻量 mock / 旧后端没有该端点时，按「读满一页」保守推断，
      // 宁可多提示一次，也不让「全部在线」无感知只推前 500 台。
      let limit = 500;
      let total: number | undefined;
      try {
        const cfg = await executorsApi.getRuntimeConfig?.();
        if (cfg) {
          limit = cfg.listLimit || 500;
          total = cfg.executorTotal;
        }
      } catch { /* 读不到就退回已拿到的一页，按 list.length 判据兜底 */ }
      const truncated = (typeof total === 'number' && total > limit) || list.length >= limit; // mutation-residue-ok: total>limit 判全量超限、length>=limit 判已取满一页，两侧语义不同缺一漏报截断
      setPushTruncation(truncated
        ? { limit, total: typeof total === 'number' ? total : list.length }
        : null);
    } catch {
      // P3-12：失败不再伪装成「空机群」——保留旧列表（若有）并显式报错，
      // 由弹窗给出重试入口。
      setExecutorsLoadError(true);
    }
  };

  const handleOpenPush = async (pkg: ExecutorPackage) => {
    setPushTarget(pkg);
    setPushResults(null);
    setPushAll(true);
    setSelectedExecutors([]);
    setExecutors([]);
    setPushTruncation(null);
    await loadPushExecutors();
  };

  const handlePush = async () => {
    if (!pushTarget) return;
    setPushing(true);
    try {
      // P2-8（executor lifecycle audit）：按钮文案是「推送到全部在线调度机」，
      // 后端空名单语义也已对齐为「仅在线行」——但为了让请求本身就兑现承诺
      // （并兼容旧版后端：空名单曾推给全部行含离线机），勾选「全部」时显式
      // 发送当前在线 id 列表；0 台在线时按钮禁用，不会对离线机群发起推送。
      const ids = pushAll ? onlineExecutors.map(e => e.id) : selectedExecutors;
      const results = await pushPackage(pushTarget.id, ids);
      setPushResults(results);
    } catch (e: unknown) {
      // D-P2-12：裸 `(e as Error).message` 是 "Request failed with 500" 之类壳，
      // 走 getErrMsg 统一解析后端错误体/校验错误/网络错误。
      // Round14-C：兜底补「下一步」（可重试 / 需先处理根因）——真实失败形态与
      // 判据见 utils/failure-action.ts 头注（本接口只抛 503 与网络层失败）。
      setPushResults([{
        executorId: '',
        address: '',
        success: false,
        error: withFailureAction(e, getErrMsg(e, t('execPkg.pushFail'))),
      }]);
    } finally { setPushing(false); }
  };

  /**
   * R139 / P3-2：删除成功后的取数策略——**末页删空则钳回上一页**。
   *
   * 旧实现无条件 `load()`：第 2 页只有 1 个包时，删完仍按 page=2 重取，
   * 后端返回 `items: []` + `total: 20`，表格于是渲染「暂无包，点击「上传新包」
   * 添加第一个」——而第 1 页还有 20 个包。空态文案是**事实性错误**，会把管理员
   * 引向重复上传。antd 只钳分页器显示，表格主体仍是空页，所以必须自己回退。
   * 判据与 `UserManagementPage` / `TaskListPage` / `ProjectsPage` 同纪律。
   */
  const afterRemoved = (removed: number) => {
    if (page > 1 && rows.length - removed <= 0) {
      // setPage 会让 load 的 useCallback 换引用 ⇒ effect 重取上一页，别重复调 load
      setPage(page - 1);
      return;
    }
    void load();
  };

  const handleDelete = (id: string) => {
    confirmModal.confirm({
      title: t('execPkg.deleteConfirm'),
      content: t('execPkg.deleteConfirmDesc'),
      okText: t('execPkg.delete'), okType: 'danger', cancelText: t('execPkg.cancel'),
      // B-2：此前 onOk 仅 await deletePackage(id); load() 无 catch——失败零
      // 反馈（对照 handleStatusToggle 的 showApiError）。失败时 rethrow 让
      // antd 保持确认框打开（可重试/取消），错误经 showApiError 归一提示。
      onOk: async () => {
        try {
          await deletePackage(id);
          afterRemoved(1);
        } catch (err: unknown) {
          showApiError(err, t('execPkg.deleteFail'));
          throw err;
        }
      },
    });
  };

  /**
   * 批量删除（2026-10-23）：逐台异步 + 逐条结果汇总。
   *
   * 与单条删除的差别只在**确认文案**：批量不可撤销、列出数量，且部分失败时
   * 必须逐条报错（只报"失败 2 条"等于让用户自己翻是哪个）。
   * 失败台**保留在选中集合里**，方便直接重试；成功台清掉。
   */
  const handleBatchDelete = () => {
    const targets = rows.filter((r) => selectedIds.includes(r.id));
    /**
     * R139 / P2-2：**破坏性操作的作用域 = 提示数量**，只对当前页可见行下刀。
     *
     * 选中集合里若混着已不在本页的 id（翻页/**静默轮询换过数据**后仍残留），
     * 旧实现 `if (targets.length === 0) return;` 是「按钮可点但零反馈」的死操作；
     * 更糟的是部分残留时确认框只说本页条数、批量条却报更大数字（作用域与提示
     * 不一致）。这里两种情况都显式处置：一条不剩就清空并提示，部分残留就先按
     * 可见行收窄、再如实告知，绝不静默。
     */
    if (targets.length === 0) {
      setSelectedIds([]);
      message.warning(t('execPkg.batchStale'));
      return;
    }
    if (targets.length < selectedIds.length) {
      setSelectedIds(targets.map((r) => r.id));
      message.warning(
        t('execPkg.batchNarrowed', { selected: selectedIds.length, visible: targets.length }),
      );
    }
    confirmModal.confirm({
      title: t('execPkg.batchDeleteConfirm', { count: targets.length }),
      content: t('execPkg.batchDeleteConfirmDesc'),
      okText: t('execPkg.delete'), okType: 'danger', cancelText: t('execPkg.cancel'),
      onOk: async () => {
        setBatchDeleting(true);
        const failed: string[] = [];
        for (const pkg of targets) {
          try {
            await deletePackage(pkg.id);
          } catch (err: unknown) {
            failed.push(pkg.id);
            // 逐条报错（成功台不打扰）——批量里"静默跳过"比单条失败更危险
            showApiError(err, t('execPkg.deleteFailItem', { name: `${pkg.name}@${pkg.version}` }));
          }
        }
        setBatchDeleting(false);
        setSelectedIds(failed);
        const okCount = targets.length - failed.length;
        if (failed.length === 0) {
          message.success(t('execPkg.batchDeleteOk', { count: okCount }));
        } else if (okCount > 0) {
          message.warning(t('execPkg.batchDeletePartial', { ok: okCount, fail: failed.length }));
        }
        // 失败台留在选中集合里（重试入口 = 再点一次批量删除），成功台已不在列表。
        // 刻意**不 rethrow**：单条删除 rethrow 是为了让确认框保持打开可直接重试，
        // 而批量场景的重试入口是「保留的选中集合 + 批量条」，再弹一个未处理
        // rejection 只会污染控制台（测试里实测为 unhandled rejection）。
        // P3-2：本页被清空时同样要钳回上一页（只按**成功删除**的条数算，
        // 失败台还在本页上，不能据此回退）。
        afterRemoved(okCount);
      },
    });
  };

  // P2-4（UI 审计）：弃用/激活补二次确认——弃用会立刻把包从安装向导候选集移除
  // （findLatest 只取 ACTIVE），单击误触的后果不显性；激活同理（重新进入候选集）。
  // 两个动作都可逆，确认文案如实注明。对照同文件 handleDelete 的 confirm 形态
  // （onOk rethrow 保持确认框打开可重试，失败经 showApiError 归一提示）。
  const handleStatusToggle = (pkg: ExecutorPackage) => {
    // B-3：行级 pending 防双击——确认框打开期间即占位，重复点击不再连开确认框
    if (togglingId) return;
    setTogglingId(pkg.id);
    const deprecating = pkg.status === 'active';
    confirmModal.confirm({
      // 三元在 t() 外做分支——t() 入参保持字面量，i18n 动态键守卫静态可判
      title: deprecating ? t('execPkg.action.deprecateConfirm') : t('execPkg.action.activateConfirm'),
      content: deprecating
        ? t('execPkg.action.deprecateConfirmDesc')
        : t('execPkg.action.activateConfirmDesc'),
      okText: deprecating ? t('execPkg.action.deprecate') : t('execPkg.action.activate'),
      cancelText: t('execPkg.cancel'),
      onOk: async () => {
        try {
          if (deprecating) await deprecatePackage(pkg.id);
          else await activatePackage(pkg.id);
          load();
        } catch (err: unknown) {
          showApiError(err, t('execPkg.operateFail'));
          // 与 handleDelete 同款：rethrow 让 antd 保持确认框打开（可重试/取消）。
          throw err;
        } finally {
          setTogglingId(null);
        }
      },
      onCancel: () => setTogglingId(null),
    });
  };

  // download 路由在 JwtAuthGuard 后，<a href> 无法携带 Authorization（会 401），
  // 改为带 JWT 的 axios blob 请求下载
  const handleDownload = async (pkg: ExecutorPackage) => {
    setDownloadingId(pkg.id);
    try {
      await downloadPackage(pkg.id, pkg.originalFilename ?? `${pkg.name}-${pkg.version}`);
    } catch (err: unknown) {
      showApiError(err, t('execPkg.downloadFail'));
    } finally {
      setDownloadingId(null);
    }
  };

  const changePage = (p: number) => { setPage(p); resetCursorStack(stablePaging); };
  const clearFilters = () => { setSearch(''); setTypeFilter(''); setStatusFilter(''); setPage(1); resetCursorStack(stablePaging); };

  const columns: ColumnsType<ExecutorPackage> = [
    {
      title: t('execPkg.col.name'), dataIndex: 'name',
      render: (n: string, r: ExecutorPackage) => (
        // UI 打磨：名称/原始文件名单行 ellipsis——弹性列内 minWidth:0 + display:block 让省略号生效
        <div style={{ minWidth: 0 }}>
          <Text strong style={{ display: 'block' }} ellipsis={{ tooltip: n }}>{n}</Text>
          {r.originalFilename && (
            <Text type="secondary" style={{ fontSize: 12, display: 'block' }} ellipsis={{ tooltip: r.originalFilename }}>
              {r.originalFilename}
            </Text>
          )}
        </div>
      ),
    },
    { title: t('execPkg.col.version'), dataIndex: 'version', width: 100, render: (v: string) => <Tag color="blue">{v}</Tag> },
    { title: t('execPkg.col.type'), dataIndex: 'type', width: 90, render: (v: string) => <Tag>{v === 'universal' ? t('packages.type.universal') : runtimeLabel(v, t)}</Tag> },
    // UI-09 第三轮：平台/大小/上传者是次要列——窄屏（≤768px）由媒体查询隐藏
    // （onHeaderCell/onCell 双端挂类，对齐 mobile-ui09 既有模式），
    // 值班关键列（包名/版本/类型/状态/上传时间）+ 操作列 fixed right 保留。
    {
      title: t('execPkg.col.platform'), dataIndex: 'platform', width: 90,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v?: string) => (v === 'universal' ? t('packages.type.universal') : v) ?? '—',
    },
    {
      title: t('execPkg.col.size'), dataIndex: 'fileSize', width: 90,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v?: number) => fmtBytes(v),
    },
    {
      title: t('execPkg.col.status'), dataIndex: 'status', width: 100,
      render: (v: string) => {
        const s = statusTags[v] ?? { color: 'default', label: v };
        return <Tag color={s.color}>{s.label}</Tag>;
      },
    },
    {
      title: t('execPkg.col.createdAt'), dataIndex: 'createdAt', width: 170,
      render: (v: string) => formatDateTime(v),
    },
    {
      // 2026-10-23 实测修正：`uploadedBy` 不是用户名——agent 自动产包写的是
      // `agent:sop:<executorUuid>`（46 字符），而这一列只有 100px 且**没有
      // ellipsis**，于是整行被折成 4 行、把行高撑成别人的三倍（截图实证）。
      // 现在：主显可读前缀（`agent:sop:98c5a61a`），完整值进 tooltip；
      // 用户上传的普通用户名（短）原样显示。
      title: t('execPkg.col.uploadedBy'), dataIndex: 'uploadedBy', width: 130, ellipsis: true,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v?: string) => {
        if (!v) return '—';
        const short = shortUploader(v);
        return short === v ? (
          <Text style={{ fontSize: 12 }}>{v}</Text>
        ) : (
          <Tooltip title={v}>
            <Text style={{ fontSize: 12 }}>{short}</Text>
          </Tooltip>
        );
      },
    },
    {
      title: t('execPkg.col.actions'), key: 'actions', width: 160, align: 'center' as const, fixed: 'right' as const,
      render: (_: unknown, row: ExecutorPackage) => (
        // A11Y-ICON-01（对齐 TaskListPage 既有惯例）：纯图标按钮必须补
        // aria-label——antd Tooltip 不自动注入 aria-label，读屏此前只能念出
        // 图标自带的英文 aria-label（cloud-download/send/…）。
        <Space size="small">
          <Tooltip title={t('execPkg.action.download')}>
            <Button size="small" icon={<CloudDownloadOutlined />} aria-label={t('execPkg.action.download')}
              loading={downloadingId === row.id} onClick={() => handleDownload(row)} />
          </Tooltip>
          <Tooltip title={t('execPkg.action.push')}>
            <Button size="small" icon={<SendOutlined />} type="primary" aria-label={t('execPkg.action.push')}
              disabled={row.status !== 'active'} onClick={() => handleOpenPush(row)} />
          </Tooltip>
          {/* B-9：uploading 包的弃用/激活禁用（后端对非 active/deprecated 翻转会 400）；
              B-3：行级 loading 防双击连发 */}
          <Tooltip title={
            row.status === 'uploading'
              ? t('execPkg.action.uploadingLockedTip')
              : row.status === 'active' ? t('execPkg.action.deprecate') : t('execPkg.action.activate')
          }>
            <Button size="small"
              icon={row.status === 'active' ? <StopOutlined /> : <CheckCircleOutlined />}
              aria-label={row.status === 'active' ? t('execPkg.action.deprecate') : t('execPkg.action.activate')}
              disabled={row.status === 'uploading'}
              loading={togglingId === row.id}
              onClick={() => handleStatusToggle(row)} />
          </Tooltip>
          <Tooltip title={t('execPkg.delete')}>
            <Button size="small" danger icon={<DeleteOutlined />} aria-label={t('execPkg.delete')} onClick={() => handleDelete(row.id)} />
          </Tooltip>
        </Space>
      ),
    },
  ];

  // 移动卡片列表的 props 聚合：主函数体在 size-cap 基线顶格，集中为一个小对象
  // 让 render 分支保持最小行数；回调仍是桌面表格同一组 handler，行为零分叉。
  const mobileListProps = {
    packages: rows, loading, loadError: loadError === null ? null : getErrMsg(loadError, t('execPkg.loadFail')),
    downloadingId, togglingId, onDownload: handleDownload, onPush: handleOpenPush,
    onToggleStatus: handleStatusToggle, onDelete: handleDelete,
    selectedIds, onSelectionChange: setSelectedIds,
    page, pageSize: PAGE_SIZE, total, onPageChange: changePage,
    stablePaging, canPrev: cursorState.index > 0, canNext, onPrev: goPrev, onNext: goNext,
    hasFilters: Boolean(search || typeFilter || statusFilter), onClearFilters: clearFilters,
  };

  return (
    <div className="cx-page cx-list-page cx-res-page">
      {/* UI-03/UI-08：页头标准化（原 Typography.Title+操作区迁入 PageHeader） */}
      <PageHeader
        title={t('execPkg.title')}
        description={t('execPkg.description')}
        extra={
          <>
            <Button icon={<ReloadOutlined />} onClick={() => void load()}>{t('execPkg.refresh')}</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setUploadOpen(true)}>{t('execPkg.uploadNew')}</Button>
          </>
        }
      />

      {loadError !== null && !loading && (
        <StateError
          error={loadError}
          title={t('execPkg.error.title')}
          onRetry={() => void load()}
          style={{ marginBottom: 16 }}
        />
      )}

      {/* 资源域 V5：筛选 / 机队版本分布 / 批量条全部收进同一张面板的同一条工具条。
          此前它们是三条独立的 <Space>，正文被推低近两屏；页头四个按钮也收敛为
          「刷新 + 上传新包」两个（推送是行级动作，不进页头）。 */}
      <section className="cx-card cx-res-panel">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('resPg.execPkg.panelTitle')}</h2>
            <p className="cx-card-sub">{t('resPg.execPkg.panelSub')}</p>
          </div>
          <div className="cx-card-tools">
            <span className="cx-res-count">{loadError !== null ? t('resPg.execPkg.countUnknown') : t('resPg.execPkg.countOf', { count: total })}</span>
          </div>
        </div>

        <div className="cx-toolbar">
          <div className="cx-toolbar-row">
        <Input.Search
          placeholder={t('execPkg.searchPlaceholder')} value={search} allowClear style={{ width: 200 }}
          // §2.1：筛选变化必须同时重置游标栈（原因见 resetCursorStack 注释）
          onChange={e => { setSearch(e.target.value); setPage(1); resetCursorStack(stablePaging); }}
        />
        <Select
          placeholder={t('execPkg.filter.type')} value={typeFilter || undefined} allowClear style={{ width: 120 }}
          onChange={v => { setTypeFilter(v ?? ''); setPage(1); resetCursorStack(stablePaging); }}
          options={typeOptions}
        />
        <Select
          placeholder={t('execPkg.filter.status')} value={statusFilter || undefined} allowClear style={{ width: 120 }}
          onChange={v => { setStatusFilter(v ?? ''); setPage(1); resetCursorStack(stablePaging); }}
          options={[
            { value: 'active', label: t('execPkg.status.active') },
            { value: 'deprecated', label: t('execPkg.status.deprecated') },
            // B-9：状态筛选与后端枚举同步（uploading 可筛）
            { value: 'uploading', label: t('execPkg.status.uploading') },
          ]}
        />
        <div className="cx-toolbar-spacer" />
        <StablePagingSwitch checked={stablePaging} onChange={toggleStablePaging} label={t('execPkg.stablePaging')} hint={t('execPkg.stablePaging.hint')} ariaLabel={t('execPkg.stablePaging.aria')} />
          </div>

          {/* 机队执行器版本分布：与筛选同一条工具条的第二行，不再自成横带。 */}
          {fleetVersionsLoadError ? (
            <div className="cx-toolbar-row">
              <span className="cx-pill cx-pill--warning">{t('execPkg.fleetVersions.loadFail')}</span>
            </div>
          ) : null}
          {!fleetVersionsLoadError && fleetVersionKeys.length > 0 && (
            <div className="cx-toolbar-row">
              <span className="cx-res-fleet-label">{t('resPg.execPkg.fleet')}</span>
              <div className="cx-res-fleet">
                {fleetVersionKeys.sort().map(v => (
                  <span key={v} className={`cx-pill${fleetDriftCount > 1 ? ' cx-pill--warning' : ''}`}>
                    {v} × {fleetVersions[v]}
                  </span>
                ))}
                {fleetDriftCount > 1 && (
                  <span className="cx-pill cx-pill--warning">{t('resPg.execPkg.fleetDrift')}</span>
                )}
              </div>
            </div>
          )}

      {/* 2026-10-23：批量删除条。只在有选中时出现，避免常驻占位。
          按钮上带数量，点击后二次确认列出条数；部分失败时失败台留在选中集合。 */}
      {selectedIds.length > 0 && (
        <Space
          data-testid="execPkg-batch-bar"
          size={8}
          className="cx-toolbar-row"
          style={{ padding: '8px 18px', borderTop: `1px solid ${token.colorBorderSecondary}` }}
        >
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('execPkg.selected', { count: selectedIds.length })}
          </Text>
          <Button
            size="small"
            danger
            icon={<DeleteOutlined aria-hidden />}
            loading={batchDeleting}
            data-testid="execPkg-batch-delete"
            onClick={handleBatchDelete}
          >
            {t('execPkg.batchDelete', { count: selectedIds.length })}
          </Button>
          <Button size="small" type="text" onClick={() => setSelectedIds([])}>
            {t('execPkg.clearSelection')}
          </Button>
        </Space>
      )}

      {/* 补充 P2：机队执行器版本分布摘要——多版本并存即漂移，橙色 Tag 提示。 */}
      {/* R189（P3-5）：**读失败**要显式说「没读到」，不能说成「没有漂移」——
          本摘要的用途正是「推送新包后知道谁还跑旧版」，失败静默会让管理员
          **恰好在最需要它的时候不去看它**。 */}
        </div>

        <div className="cx-card-body cx-card-body--table">
      {/* MOBILE-CARD-01：≤768px 用卡片列表（桌面 1090px 横向表在 390px 下只剩
          包名/版本/操作可见）；>768px 仍渲染原桌面 Table。 */}
      {isMobile ? (
        <ExecutorPackagesMobileList {...mobileListProps} />
      ) : (
        <PackagesTable
          columns={columns} rows={rows} loading={loading} loadError={loadError}
          selectedIds={selectedIds} onSelectionChange={setSelectedIds} page={page} total={total}
          stablePaging={stablePaging} onPageChange={changePage}
          hasFilters={Boolean(search || typeFilter || statusFilter)} onClearFilters={clearFilters}
        />
      )}

      {/* §2.1：keyset 模式的自绘分页器。
          游标分页只有「下一页」令牌，没有「上一页」令牌——上一页靠游标栈回退，
          故这里**只有两个按钮，没有页码、没有页码跳转**（见上方 pagination 注释）。
          关闭开关时整块不渲染（`stablePaging ?`），旧页面形态零变化。 */}
      {stablePaging && !isMobile ? (
        <div
          style={{
            marginTop: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 12,
          }}
        >
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('execPkg.countRows', { count: total })}
          </Text>
          <Button
            size="small"
            icon={<LeftOutlined />}
            // 栈首禁用：没有上一页可回（此时再点只会重复请求同一游标）
            disabled={cursorState.index === 0}
            onClick={goPrev}
          >
            {t('execPkg.pager.prev')}
          </Button>
          <Button
            size="small"
            // 后端说没有下一页（nextCursor === null，含"游标行被删"的提前结束）
            disabled={!canNext}
            onClick={goNext}
          >
            {t('execPkg.pager.next')}
            <RightOutlined />
          </Button>
        </div>
      ) : null}
        </div>
      </section>

      {/* 上传弹窗（R139 外提：状态/校验/进度都在 pages/executor-packages/UploadPackageModal.tsx） */}
      <UploadPackageModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onUploaded={() => void load()}
        typeOptions={typeOptions}
      />

      {/* 推送弹窗 */}
      <Modal
        title={
          pushTarget
            ? t('execPkg.push.titleWithPkg', { name: pushTarget.name, version: pushTarget.version })
            : t('execPkg.push.title')
        }
        open={!!pushTarget}
        onCancel={() => setPushTarget(null)}
        footer={
          pushResults ? (
            <Space>
              <Button onClick={() => setPushResults(null)}>{t('execPkg.push.retry')}</Button>
              <Button type="primary" onClick={() => setPushTarget(null)}>{t('execPkg.close')}</Button>
            </Space>
          ) : (
            <Space>
              <Button onClick={() => setPushTarget(null)}>{t('execPkg.cancel')}</Button>
              <Button
                type="primary" icon={<SendOutlined />} loading={pushing} onClick={handlePush}
                // P2-8：0 台在线时「全部在线」无目标，禁用——旧实现此时仍会
                // 对整个离线机群发起推送；P3-12：执行器列表加载失败同样禁用，
                // 不能在未知机群状态下推送。
                // P1-TRUNC：截断时禁用「全部在线」，杜绝无感知只推前 N 台；
                // 手动勾选仍是明确作用域，不受此限。
                disabled={executorsLoadError || (pushAll ? (onlineExecutors.length === 0 || pushTruncation !== null) : selectedExecutors.length === 0)}
              >
                {t('execPkg.push.start')}
              </Button>
            </Space>
          )
        }
        destroyOnHidden
      >
        {!pushResults ? (
          <Space orientation="vertical" style={{ width: '100%' }} size="middle">
            <Alert
              title={t('execPkg.push.alert')}
              type="info" showIcon
            />
            {/* P3-12：执行器列表拉取失败 ≠ 机群为空——原位报错并给重试，
                绝不在未知机群状态下渲染「暂无在线调度机」。 */}
            {executorsLoadError ? (
              <Alert
                type="error"
                showIcon
                title={t('execPkg.push.executorsLoadError')}
                action={
                  <Button size="small" onClick={() => void loadPushExecutors()}>
                    {t('execPkg.push.retryLoad')}
                  </Button>
                }
              />
            ) : (
              <>
                <Checkbox checked={pushAll} onChange={e => setPushAll(e.target.checked)}>
                  {t('execPkg.push.pushAll', { count: onlineExecutors.length })}
                </Checkbox>
                {/* P1-TRUNC：候选只覆盖前 N 台时明示范围，「全部在线」按钮同步禁用。 */}
                {pushTruncation && (
                  <Alert
                    type="warning"
                    showIcon
                    title={t('execList.pushTruncated', { covered: pushTruncation.limit, total: pushTruncation.total })}
                  />
                )}
                {/* P2-8：0 台在线时明确提示并禁用推送（旧实现默认勾选且仍可
                    点击，把请求发给整个离线机群）。 */}
                {pushAll && onlineExecutors.length === 0 && (
                  <Alert type="warning" showIcon title={t('execPkg.push.noOnline')} />
                )}
                {!pushAll && (
                  <Card size="small" style={{ background: token.colorFillQuaternary }}>
                    <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
                      {t('execPkg.push.selectTarget')}
                    </Text>
                    {onlineExecutors.length === 0 ? (
                      <Text type="secondary">{t('execPkg.push.noOnline')}</Text>
                    ) : (
                      <Space orientation="vertical" size={4}>
                        {onlineExecutors.map(ex => (
                          <Checkbox
                            key={ex.id}
                            checked={selectedExecutors.includes(ex.id)}
                            onChange={e => setSelectedExecutors(sel =>
                              e.target.checked ? [...sel, ex.id] : sel.filter(id => id !== ex.id)
                            )}
                          >
                            <Space size="small">
                              <Text strong>{ex.name}</Text>
                              <Badge status="success" role="img" aria-label={t('execList.status.online')} />
                              <Text type="secondary" style={{ fontSize: 12 }}>{ex.address}</Text>
                            </Space>
                          </Checkbox>
                        ))}
                      </Space>
                    )}
                  </Card>
                )}
              </>
            )}
          </Space>
        ) : (
          <Space orientation="vertical" style={{ width: '100%' }}>
            <Text strong>{t('execPkg.push.resultTitle')}</Text>
            {pushResults.map((r, i) => {
              // 遗留 P1-10：后端 push 响应补 per-executor 明细（executorId/commandId/
              // status/error）。优先读 status（queued/success/error），向后兼容旧布尔。
              const status: 'queued' | 'success' | 'error' =
                r.status ?? (r.queued ? 'queued' : r.success ? 'success' : 'error');
              return (
                <Alert
                  key={i}
                  // P1-10：queued（执行器忙、安装已入队异步执行）既不是绿色成功也不是
                  // 红色失败——旧实现 success=true 的 queued 行显示成绿色成功，让管理员
                  // 误以为包已装好；失败/入队/成功三态必须区分。
                  type={status === 'queued' ? 'info' : status === 'success' ? 'success' : 'error'}
                  showIcon
                  title={
                    <>
                      <Text strong>{r.address || t('execPkg.push.task')}</Text>
                      {status === 'queued' && <Text type="secondary"> — {t('execPkg.push.queued')}</Text>}
                      {r.commandId && <Text type="secondary"> — {t('execPkg.push.commandId', { id: r.commandId })}</Text>}
                      {r.error && <Text type="danger"> — {r.error}</Text>}
                    </>
                  }
                />
              );
            })}
          </Space>
        )}
      </Modal>
    </div>
  );
}
