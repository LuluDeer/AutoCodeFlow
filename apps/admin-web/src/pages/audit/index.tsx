import { Suspense, lazy, useMemo, useState } from 'react';
import { Alert, Table, Select, Input, Button, Space, Tooltip, Modal, DatePicker } from 'antd';
import type { TablePaginationConfig } from 'antd';
import { SearchOutlined, ReloadOutlined, DownloadOutlined, LeftOutlined, RightOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
// resource 过滤器的完整选项集（外提：本页双顶格 + 守卫可单独 AST 扫描）
import { buildResourceOptions } from './resourceOptions';
import { buildAuditColumns } from './auditColumns';
import { ACTION_LABEL_KEYS, RESULT_LABELS } from './auditMeta';
import AuditMobileList from './AuditMobileList';
import { auditEmptyNode, auditPagerState } from './auditEmptyState';
// A-12: 审计 CSV 导出（GET /audit/export，携带当前筛选，axios blob 下载）
// AUDIT-KEYSET: 列表请求也挪进 api 层——游标三态（undefined / '' / 非空）由
// buildAuditListQuery 一处把关，页面不再手拼 URLSearchParams。
import { listAuditActions, listAuditLogs } from '../../api/audit';
import AuditChainVerifyButton from './AuditChainVerifyButton';
import { exportAuditCsvWithMeta, type AuditCsvExportMeta } from './auditChainApi';
// TOAST-01：走 utils/toast 出口（App 实例优先，暗色主题下 toast 样式正确）
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';

/**
 * R6：把「动作过滤器」拆成两种语义。
 *
 * 审计页的下拉是 tags 模式（可选枚举值、也可敲任意片段），而后端 R6 起
 * `action` 是**等值**（索引快路径）、子串只能走 `actionLike`。判定依据是
 * `ACTION_LABEL_KEYS`——这份表就是后端写入点的枚举全集，选中的值必在其中。
 */
function splitActionFilter(filters: { action?: string }): {
  action?: string;
  actionLike?: string;
} {
  const action = filters.action;
  if (!action) return {};
  return Object.prototype.hasOwnProperty.call(ACTION_LABEL_KEYS, action)
    ? { action }
    : { actionLike: action };
}

// 时间范围换算的唯一事实源（与 ApplicationDetailPage events 筛选同口径，
// 2026-10-24 统一：此前本页直接 toISOString，见 RangePicker onChange 注释）。
import { eventsRangeToSinceUntil } from '../../utils/timeRange';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader';
// UI-16：toast-only 页补齐页内错误态标准块（错误块 + 重试，对齐 UI-08 形态）
import StateError from '../../components/StateError';
import AuditDetailFooter from '../../components/audit/AuditDetailFooter';
import { isAdminUser, useAuthStore } from '../../store/auth';
const ComplianceEvidenceExportModal = lazy(
  () => import('../../components/audit/ComplianceEvidenceExportModal'),
);
import './audit-page.css';
import { StablePagingSwitch } from '../../components/StablePagingSwitch';
// MOBILE-CARD-01：≤768px 表格 → 卡片列表（结构级降级，CSS 做不到）
import { useIsMobile } from '../../hooks/useIsMobile';
import { useListTableCompact } from '../task-list/useListTableCompact';
// UI-10：导入 i18n 实例（模块副作用完成初始化；树内用 useTranslation 读 key）
import '../../i18n';
import '../../styles/console-lists-v5.css';
import '../../styles/system-pages-v5.css';

const { Option } = Select;

/**
 * AUDIT-KEYSET：审计日志页的服务端分页大小。
 *
 * 提到模块级常量是因为它现在有**两个**消费方（请求参数 + antd 页码器配置），
 * 且 keyset 分支下「页大小变了游标就作废」这条纪律需要一个稳定的名义值——
 * 两处各写一个字面量 20，改一处忘另一处就是静默的切片错位。
 */
const AUDIT_PAGE_SIZE = 20;

/**
 * R67-A1：action 下拉的选项形状。
 *
 * `keywords` 不是 antd 的字段，只喂给 `filterOption`——让「中文名」「code」「大小写」
 * 都能搜到同一个动作（只按 value 搜的话，想按界面上的中文去筛的人会搜不到）。
 */
type ActionOption = { value: string; label: string; keywords: string };

/**
 * §2.1 keyset 分页的前端状态：游标**栈** + 当前索引（照 ExecutionsPage 范式）。
 *
 * 为什么是栈而不是单个游标：游标分页没有「跳到第 N 页」——后端只给了
 * 「下一页」令牌（`nextCursor`），**没有**「上一页」令牌。要支持「上一页」，
 * 客户端必须自己记住走过的路径。
 *
 * 约定：`stack[0]` 恒为第 1 页的起点（关闭开关时 `null` = 不带 cursor 参数；
 * 打开时 `''` = keyset 起点），`stack[i]` 是「要显示第 i+1 页时需要发给后端的
 * cursor」。故：
 *   · 第 i 页（0-based）请求 `stack[i]`；`stack[0] === null` → 不带 cursor 参数；
 *   · `index === 0` 时「上一页」禁用；
 *   · 翻到某页拿到 `nextCursor === null` 时「下一页」禁用。
 *
 * 栈里存的是**不透明**令牌，前端一律原样回传，绝不解析、绝不拼接。
 */
type CursorStack = {
  stack: (string | null)[];
  index: number;
};

/**
 * 栈的初始形态（与 ExecutionsPage 逐字同款）。
 *
 * `firstPageCursor === undefined` → `stack = [null]`：第 1 页**不带** cursor 参数，
 * 后端走原 OFFSET 路径（关闭开关时的现有行为，逐字节不变）。
 * `firstPageCursor === ''` → `stack = ['']`：第 1 页带 `cursor=`（空串），
 * 后端走 keyset 分支的起点。
 *
 * 这两种形态必须在**状态层**就分开，而不是在渲染期用 `??` 归一——一旦糊成
 * 「空串也当没传」，keyset 起点就永远进不去。
 */
const initialCursorStack = (firstPageCursor: string | undefined): CursorStack => ({ stack: [firstPageCursor ?? null], index: 0 });

export default function AuditLogPage() {
  const { t, i18n } = useTranslation();
  // MOBILE-CARD-01：≤768px 表格 → 卡片列表
  const isMobile = useIsMobile();
  // AR-389-02：<1440 收掉 ID / 资源类型两列；卡片分支不消费列集合。
  const isCompactTable = useListTableCompact();
  const resultLabels = RESULT_LABELS(t);
  const [page, setPage] = useState(1);
  // ?resource=<token> 深链：从告警/文档点进来时首屏即按该 resource 过滤（filters 与草稿同源，
  // 首屏请求就带上；点「重置」仍清空，深链只在进入时生效）。
  const [searchParams] = useSearchParams();
  const initialResource = searchParams.get('resource') ?? '';
  // AUTH-05: 新增 resourceId 精确筛选（与 resource 组成组合筛选）
  const [filters, setFilters] = useState({ action: '', resource: initialResource, resourceId: '', username: '', result: '' as '' | 'success' | 'failure', startTime: undefined as string | undefined, endTime: undefined as string | undefined });
  const [pending, setPending] = useState({ action: '', resource: initialResource, resourceId: '', username: '', result: '' as '' | 'success' | 'failure', startTime: undefined as string | undefined, endTime: undefined as string | undefined });
  const [detailModal, setDetailModal] = useState<{ open: boolean; data?: Record<string, unknown>; action?: string }>({ open: false });
  /**
   * §2.1「稳定翻页」开关——默认**关闭**（照 ExecutionsPage 范式）。
   *
   * 关闭 = 完全走既有的 OFFSET 分页：请求里**不带** `cursor` 参数，后端走原
   * 路径、响应逐字节不变（连 `nextCursor` 这个键都不出现），页面行为与本次
   * 改动之前完全一致。keyset 是加性能力，不是默认切换。
   *
   * 打开 = 走 keyset 分页：表格底部换自绘的「上一页 / 下一页」+ 游标栈，
   * **不再提供页码跳转**（游标分页没有"第 N 页"这个概念，见 `CursorStack`）。
   */
  const [stablePaging, setStablePaging] = useState(false);
  /**
   * 游标栈（仅 keyset 模式有意义）。
   *
   * `stack[0]` 在关闭开关时是 `null`（第 1 页**不带** cursor 参数）；开关打开时
   * 由 `toggleStablePaging` 重置成 `''`（空串 = keyset 起点）。两种形态在状态里
   * 就是不同的值，不在渲染期用 `??` 归一——那样 keyset 起点永远进不去。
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
   * 当前请求应携带的游标——**三态在此分开**。
   *
   * `undefined` = 不带该参数（键整个不出现）→ 后端 OFFSET 分支；
   * `''`        = `?cursor=` → 后端 keyset 起点；
   * 非空串      = keyset 中途页。
   *
   * 关闭开关时恒为 `undefined`（外加把栈重置回 `[null]` 双保险）：默认路径的
   * 请求参数里**不可能**出现 cursor，这是"旧路径零风险"的代码保证。
   */
  const activeCursor = stablePaging ? cursorState.stack[cursorState.index] ?? '' : undefined;

  /**
   * R67-A1：动作清单——**首屏一次**，只服务 action 下拉。
   *
   * 三条纪律：
   *  1. 失败**不阻断页面**：不弹 toast、不落 StateError、不重试（`retry: false`）。
   *     下拉是锦上添花，列表才是页面本体；选项拉不到时 tags 模式自动退化成
   *     自由输入（见下方 Select 注释），用户仍筛得到——"降级"而不是"坏掉"。
   *  2. 独立的 queryKey（['audit','actions']）：它不随页码/筛选变化，不该被翻页
   *     和每次筛选重取一遍。
   *  3. `staleTime` 5 分钟：动作集合变化极慢（只有新增审计写入点才会变），没必要
   *     每次进页面都跑后端那趟 DISTINCT（它是一次全索引扫描，见 audit.service）。
   */
  const { data: actionList } = useQuery({
    queryKey: ['audit', 'actions'],
    queryFn: ({ signal }) => listAuditActions(signal),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  /**
   * 下拉选项：动作 code → 「本地化名 (code)」。
   *
   * 两处防御是刻意的：
   *  · `Array.isArray(...)`——老后端、或测试里被整体 mock 的 client 可能给不出
   *    `actions` 键（甚至回 `{data,total}`）。这里一旦抛，整个审计页白屏，而它
   *    只是过滤器的装饰品。
   *  · 客户端再 dedup + sort 一次——后端已 DISTINCT + ORDER BY，但"后端有序"是
   *    最容易被后来者改坏的前提（换个实现就乱序），而这里只有几十个字符串的成本。
   *
   * label 里带 code：管理员是从文档/CSV/日志里认 code 的（task.updateGlue 这种
   * 驼峰 code 与中文本地化名对不上），只显示中文会让"知道我该筛哪个 code"的人
   * 反而找不到；`keywords` 让中文、code、大小写都能搜（见 filterOption）。
   */
  const actionOptions = useMemo<ActionOption[]>(() => {
    const raw = Array.isArray(actionList?.actions) ? actionList.actions : [];
    return [...new Set(raw)]
      .sort()
      .map((code) => {
        const labelKey = ACTION_LABEL_KEYS[code];
        const localized = labelKey ? t(labelKey) : '';
        const label = localized ? `${localized} (${code})` : code;
        return { value: code, label, keywords: `${localized} ${code}`.trim().toLowerCase() };
      });
  }, [actionList, t]);

  const { data, isLoading, error, refetch } = useQuery({
    // AUDIT-KEYSET：`activeCursor` 必须进 queryKey——游标不同 = 不同的结果页，
    // 排除在外会让第 1/2/3 页共用同一个缓存条目（翻回上一页拿到的是别的页的
    // 数据，且不会有任何报错）。`undefined`（OFFSET）与 `''`（keyset 起点）在
    // queryKey 序列化里也是不同的值，不会互相命中。
    queryKey: ['audit', page, filters, activeCursor],
    // NETOPT-C P3: 长挂载页面的 useQuery 也接 AbortSignal——翻页/离开页面后
    // in-flight 请求被取消，失败 toast 不再打在已离开的页面。
    queryFn: ({ signal }) =>
      listAuditLogs(
        {
          page,
          pageSize: AUDIT_PAGE_SIZE,
          // R6：动作过滤器拆语义（枚举值走等值、自由输入走 actionLike）。
          ...(() => {
            const rest = Object.fromEntries(
              Object.entries(filters).filter(([key]) => key !== 'action'),
            ) as typeof filters;
            return { ...rest, ...splitActionFilter(filters) };
          })(),
          cursor: activeCursor,
        },
        signal,
      ),
  });

  /**
   * keyset 模式下本页是否还有下一页。
   *
   * 严谨区分三种来源（**不能**用 `!!nextCursor` 一句糊过去）：
   *   · 关闭开关 → 根本不是 keyset 模式，`nextCursor` 键不存在（undefined），
   *     这里恒为 `null`（不渲染自绘分页器）；
   *   · keyset 且 `nextCursor === null` → 后端明确说「已到末页」→ 禁用下一页；
   *   · keyset 且拿到了字符串 → 还有下一页。
   *
   * 取 `undefined` 视为"无法判断"→ 保守地按"没有下一页"处理（禁用一个凭空
   * 猜测的"下一页"比让用户点进一个必然报 400 的请求安全）。
   */
  const rows = data?.data ?? [];
  const total = data?.total ?? 0;
  const nextCursor: string | null = stablePaging ? (data?.nextCursor ?? null) : null;
  // R5：错误态不渲染自绘分页器（左侧「共 N 条」随底栏一起消失，0 不是真实计数）。
  const pager = auditPagerState(error, stablePaging, cursorState.index, nextCursor, isMobile, page, AUDIT_PAGE_SIZE, total);

  /**
   * 下一页：把刚拿到的游标压栈并前进一格（无游标或到末页时不动）。
   *
   * 连点安全：第二次点击时 `data` 仍是上一页的（TanStack 在新请求返回前保留旧
   * 数据），`nextCursor` 因此还是同一个令牌——下面「同一游标不重复压栈」的判据
   * 会把第二下变成空操作，不会在栈里堆出重复条目、也不会跳过一页。
   */
  const goNext = () => {
    if (pager.nextDisabled) return;
    if (!stablePaging) { setPage((p) => p + 1); return; }
    setCursorState((s) => {
      const stack = s.stack.slice(0, s.index + 1);
      if (stack[stack.length - 1] === nextCursor) return s;
      stack.push(nextCursor);
      return { stack, index: stack.length - 1 };
    });
  };

  /** 上一页：keyset 在栈内回退，移动端 OFFSET 走页码回退（桌面表格用 antd 页码器）。 */
  const goPrev = () => {
    if (pager.prevDisabled) return;
    if (stablePaging) setCursorState((s) => ({ ...s, index: s.index - 1 }));
    else setPage((p) => Math.max(1, p - 1));
  };

  /** 开关切换：两条路径的首页语义不同，必须重置栈，否则会带着上一模式的游标越界。 */
  const toggleStablePaging = (next: boolean) => {
    setStablePaging(next);
    resetCursorStack(next);
    // keyset 没有"第 N 页"的坐标系，切模式后页码回 1（关闭时也回 1，避免
    // 「页码 5 + 无游标」的自相矛盾组合）。
    setPage(1);
  };

  // 审计页的筛选是「草稿（pending）+ 点搜索才应用（filters）」两段式，故重置点
  // 落在**应用**的瞬间：handleSearch / handleReset（见下）。四处输入框的
  // onChange 只改草稿，不触发结果集变化，在那里重置游标是空操作、且会让
  // "翻了页但没点搜索"时意外丢栈。
  const handleSearch = () => {
    setPage(1);
    setFilters(pending);
    resetCursorStack(stablePaging);
  };
  const handleReset = () => {
    const e = { action: '', resource: '', resourceId: '', username: '', result: '' as '' | 'success' | 'failure', startTime: undefined as string | undefined, endTime: undefined as string | undefined };
    setPending(e); setFilters(e); setPage(1);
    // §2.1：清除筛选 = 全新的结果集，游标必须一起归零（否则会带着旧筛选的
    // 游标去翻新结果集，得到错乱内容）。按当前模式重置到对应首页。
    resetCursorStack(stablePaging);
  };

  // A-12: 导出 CSV（携带当前已应用的 filters）。blob 4xx 在 client 拦截器里只把
  // 错误文案挂到 reject 值、刻意不弹（MEDIA-TOAST-01），本层必须 showApiError 兜底。
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const [complianceExportOpen, setComplianceExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<AuditCsvExportMeta | null>(null);
  const handleExport = async () => {
    setExporting(true);
    try {
      const exportRest = Object.fromEntries(
        Object.entries(filters).filter(([key]) => key !== 'action'),
      ) as typeof filters;
      const meta = await exportAuditCsvWithMeta({
        ...exportRest,
        ...splitActionFilter(filters),
      } as typeof filters);
      if (meta.truncated) {
        setExportNotice(meta);
        message.warning(t('audit.export.truncatedWarning'));
      } else {
        setExportNotice(null);
        message.success(t('audit.export.ok'));
      }
    } catch (err: unknown) {
      showApiError(err, t('stateError.requestFailed'));
    } finally {
      setExporting(false);
    }
  };

  const rangePresets = [
    { label: t('audit.range.1d'), value: [dayjs().subtract(1, 'day'), dayjs()] as [Dayjs, Dayjs] },
    { label: t('audit.range.7d'), value: [dayjs().subtract(7, 'day'), dayjs()] as [Dayjs, Dayjs] },
    { label: t('audit.range.30d'), value: [dayjs().subtract(30, 'day'), dayjs()] as [Dayjs, Dayjs] },
  ];

  // AUDIT-HASFILTERS（审计 P2，2026-10-17）：判据必须读**已应用**的 filters，
  // 不能读 pending（表单里还没点「查询」的草稿值）。
  //
  // 缺陷现场：hasFilters 读 pending，而列表查询与 CSV 导出都用 filters。于是
  // 用户在输入框里敲了个用户名但没点查询时，「重置」按钮就出现了（列表其实
  // 没筛选），点重置只是清空草稿；更糟的是此时点导出，导出的仍是**无筛选**
  // 的全量数据，而按钮存在本身在暗示「当前有筛选」。反过来，应用筛选后若
  // 再改草稿回空，按钮消失但列表仍是筛选态。
  const hasFilters = !!(filters.action || filters.resource || filters.resourceId || filters.username || filters.result || filters.startTime || filters.endTime);

  /**
   * 表格分页配置：keyset 模式 = `false`（页码器整体消失，改由下方自绘
   * 「上一页 / 下一页」承担），OFFSET 模式 = 原有配置（逐字节不变）。
   *
   * 为什么 keyset 下必须**删掉**而不是保留页码：游标分页没有"第 N 页"这个
   * 坐标系。保留页码会让用户点「第 5 页」时得到"还在第 1 页"（`total` 是真实
   * 总数，antd 会照着算出总页数并渲染出来），这是"页码还在但点第 5 页其实是
   * 第 2 页"式静默错乱。
   *
   * 本页 pageSize 恒为 `AUDIT_PAGE_SIZE`（无 size changer 入口），故不存在
   * "换页大小 + 旧游标"的切片错位；即便如此仍显式重置栈，避免将来加了
   * size changer 时漏掉这条纪律。
   */
  const tablePagination: false | TablePaginationConfig = stablePaging || error
    ? false
    : {
        current: page,
        pageSize: AUDIT_PAGE_SIZE,
        total,
        onChange: (p, ps) => {
          setPage(p);
          if (ps !== undefined && ps !== AUDIT_PAGE_SIZE) resetCursorStack(stablePaging);
        },
        showTotal: (totalCount: number) => t('audit.total', { count: totalCount }),
      };

  const columns = useMemo(
    () => buildAuditColumns(t, isCompactTable, {
      onViewDetail: (data, action) => setDetailModal({ open: true, data, action }),
    }),
    [t, isCompactTable],
  );



  return (
    <div className="cx-page cx-list-page sys-page audit-page">
      {/* UI-03/UI-08：页头标准化（原 Typography.Title 区块迁入 PageHeader） */}
      <PageHeader
        title={t('audit.title')}
        description={t('audit.description')}
        extra={
          <Space size={8}>
            <AuditChainVerifyButton />
            <Button icon={<DownloadOutlined />} loading={exporting} onClick={handleExport}>
              {t('audit.action.export')}
            </Button>
            <Button
              icon={<SafetyCertificateOutlined />}
              data-testid="audit-compliance-export-btn"
              onClick={() => setComplianceExportOpen(true)}
            >
              {isEn ? 'Compliance Bundle' : '合规证据包'}
            </Button>
          </Space>
        }
      />

      {exportNotice?.truncated ? (
        <Alert
          type="warning"
          showIcon
          closable
          data-testid="audit-export-truncated-alert"
          style={{ marginBottom: 12 }}
          onClose={() => setExportNotice(null)}
          title={
            exportNotice.totalCount !== null
              ? t('audit.export.truncatedTitleWithCount', {
                  totalCount: exportNotice.totalCount,
                })
              : t('audit.export.truncatedTitle')
          }
          description={
            exportNotice.digest
              ? `${t('audit.export.digestLabel')}${exportNotice.digest}`
              : undefined
          }
        />
      ) : null}

      {error && (
        <StateError
          error={error}
          onRetry={() => refetch()}
          title={t('audit.error.title')}
        />
      )}

      <section className="cx-card">
        {/* 筛选：与表格同卡，按 8px 折行（此前是一条裸控件带，控件间距与页面
            栅格无关，窄屏直接挤出视口）。 */}
        <div className="cx-toolbar">
          <div className="cx-toolbar-row">
        {/* R67-A1：action 过滤器 = **可发现**下拉（首屏拉一次 /audit/actions）。
            此前是纯自由文本输入框：动作已有 61 个（19 个域），用户必须先把动作名
            背下来才筛得到——"能筛、筛不到"。

            为什么选 tags 模式而不是「单选 + 允许自由输入」：
              · antd 的**单选** Select 无法把输入框里的自由文本变成值——用户只能从
                列表里点，于是"自由输入"要么没有，要么得额外塞一个"使用 xxx"的合成
                选项（多一次点击、且是自造控件语义）；
              · 而后端的 action 过滤是 ILIKE 子串匹配（见 audit.service 的
                applyAuditFilters），"输入任意片段"本来就是既有能力：敲 task 能命中
                全部 task.*。换成下拉不该把这条能力弄丢；
              · mode="tags" 同时给到二者：选得到（选项来自真实数据）+ 敲得进
                （回车即成一个 tag）。
            代价/取舍：tags 的值是 string[]，而过滤器只接受**单个**字符串，故用受控
            截断（onChange 只保留最后一个）表达单选语义——视觉上永远只有一个标签，
            改选 = 替换，不会出现"界面 2 个标签、实际只过滤 1 个"的撒谎 UI。 */}
        <Select
          mode="tags"
          value={pending.action ? [pending.action] : []}
          onChange={(vals) => {
            // 取最后一个：既覆盖"从列表里选一个"，也覆盖"已有值时再选一个"
            // （= 替换，而不是静默叠加成 2 个 tag 却只用第 1 个过滤）
            const next = (vals as string[]).slice(-1)[0] ?? '';
            setPending((prev) => ({ ...prev, action: next }));
          }}
          options={actionOptions}
          filterOption={(input, option) => {
            const kw =
              (option as unknown as ActionOption | undefined)?.keywords ?? '';
            return kw.includes(input.trim().toLowerCase());
          }}
          placeholder={t('audit.filter.keyword')}
          aria-label={t('audit.filter.keyword')}
          style={{ width: 260 }}
          allowClear
          notFoundContent={null}
          // 选项可能为空（后端失败 / 空库 / 无历史动作）：不渲染"无数据"浮层。
          // 空列表 = 纯自由输入，与改造前的输入框行为等价（失败兜底就在这里）。
          //
          // 这个 null 不只是"别显示空文案"的装饰：rc-select 在 notFoundContent=null 且
          // 无匹配项时会**收起**浮层，回车因此走"提交输入框文本"的路径（浮层展开时回车是
          // "选中高亮项"、无项时什么都不做）。
          //
          // ⚠️ **校准过的说法（R73 实测）**：上面这段在 **jsdom 下分辨不出来** —— 我把这一行
          // 删掉重跑 audit-page 的 19 条用例，**全绿**（jsdom 里 rc-select 的浮层不会真的展开，
          // Enter 无论如何都会提交）。所以：
          //   · 保留它是**基于 rc-select 源码的防御性推断**，不是被测试证明的事实；
          //   · 谁要删它，**别信单测** —— 去真实浏览器试一次「选项为空时打字 + 回车能否提交」
          //     （本仓 apps/admin-web 有 playwright 配置，但本机未装浏览器）。
        />
        <Input
          placeholder={t('audit.filter.operator')}
          aria-label={t('audit.filter.operator')}
          value={pending.username}
          onChange={(e) => setPending((p) => ({ ...p, username: e.target.value }))}
          onPressEnter={handleSearch}
          style={{ width: 140 }}
          allowClear
        />
        {/* 与 action 同构：mode="tags" 同时给「从完整清单点选」+「直接输入任意 token」
            （后端 resource 精确匹配且 DTO 收任意字符串，不该被前端清单绑死）。
            onChange 只留最后一个 ⇒ 视觉恒为一个 tag，杜绝「界面 2 标签、实际只筛 1 个」。
            virtual=false：25 项不值得虚拟滚动，关掉让完整清单一次性可见。 */}
        <Select
          mode="tags"
          value={pending.resource ? [pending.resource] : []}
          onChange={(vals) => setPending((p) => ({ ...p, resource: (vals as string[]).slice(-1)[0] ?? '' }))}
          options={buildResourceOptions(t)}
          virtual={false}
          placeholder={t('audit.filter.resourceType')}
          aria-label={t('audit.filter.resourceType')}
          style={{ width: 160 }}
          allowClear
          notFoundContent={null}
        />
        {/* AUTH-05: resourceId 精确筛选（与资源类型组合） */}
        <Input
          placeholder={t('audit.filter.resourceId')}
          aria-label={t('audit.filter.resourceId')}
          value={pending.resourceId}
          onChange={(e) => setPending((p) => ({ ...p, resourceId: e.target.value }))}
          onPressEnter={handleSearch}
          style={{ width: 160 }}
          allowClear
        />
        {/* result 筛选（成功/失败），列表与 CSV 导出同滤 */}
        <Select
          placeholder={t('audit.filter.result')}
          aria-label={t('audit.filter.result')}
          value={pending.result || undefined}
          onChange={(v) => setPending((p) => ({ ...p, result: v ?? '' }))}
          allowClear
          style={{ width: 120 }}
        >
          <Option value="success">{resultLabels.success}</Option>
          <Option value="failure">{resultLabels.failure}</Option>
        </Select>
        {/* 时间范围（2026-10-24 与 events 统一口径）：换算走共享
            eventsRangeToSinceUntil——since=开始日本地 00:00（整天计入）、
            until=结束日本地 00:00（结束日当天不计入，半开区间等价于「到前一
            日 23:59:59.999 止」）。此前这里直接 dates?.[n]?.toISOString()：
            手选日期恰好等价（日期粒度 picker 给的就是当日 00:00），但预设
            区间（dayjs() 带当前时分秒）会漏掉「今天」整天的记录——同页的
            「最近 1 天」在 events 页给 24h 整天窗、这里却几乎空窗。
            注：events 页另有口径披露 Tooltip（timeHint），本页如需同款需
            动 locales（zh/en）两个文件，超出本轮 3 文件预算，未加。 */}
        {/* 口径披露（与 events 页同款，统一轮遗留收口）：「结束日当天
            不计入」是反直觉口径，Tooltip 明示不靠用户猜。 */}
        <Tooltip title={t('audit.range.timeHint')}>
          <DatePicker.RangePicker
            presets={rangePresets}
            allowClear
            onChange={(dates) => {
              // range 两端齐全才算时间筛选生效；clear 后 dates=null → 两个
              // undefined（buildAuditListQuery 不装该键，请求形状与未筛一致）。
              const hasTime = !!(dates && dates[0] && dates[1]);
              const { since, until } = hasTime
                ? eventsRangeToSinceUntil(dates as [Dayjs, Dayjs])
                : { since: undefined, until: undefined };
              setPending((p) => ({
                ...p,
                startTime: since,
                endTime: until,
              }));
            }}
          />
        </Tooltip>
        <Button type="primary" icon={<SearchOutlined />} onClick={handleSearch}>{t('audit.action.search')}</Button>
        {hasFilters && <Button icon={<ReloadOutlined />} onClick={handleReset}>{t('audit.action.reset')}</Button>}
        <div className="cx-toolbar-spacer" />
        <StablePagingSwitch checked={stablePaging} onChange={toggleStablePaging} label={t('audit.stablePaging')} hint={t('audit.stablePaging.hint')} ariaLabel={t('audit.stablePaging.aria')} />
          </div>
        </div>
        <div className="cx-card-body cx-card-body--table">
      {isMobile ? (
        <AuditMobileList
          rows={rows}
          emptyNode={auditEmptyNode(error, isLoading, t('audit.empty'))}
          onViewDetail={(data, action) => setDetailModal({ open: true, data, action })}
          t={t}
        />
      ) : (
      <Table
        rowKey="id"
        // UI 打磨（原 loading={isLoading ? false : undefined}）：首屏骨架由
        // locale.emptyText 的 PageSkeleton 承担（UI-08 契约不变），Table loading
        // 改回真实 isLoading——翻页/筛选重查时可见加载反馈，不再静默显示旧数据。
        loading={isLoading}
        columns={columns}
        // UI 打磨：定宽列合计 930（70+120+180+120+100+80+80+180）→ scroll.x 同值，
        // 窄屏横向滚动兜底（审查建议 1040，按「列宽合计与 scroll.x 必须一致」取 930）
        // 680（compact）/ 966（宽档）用算术表达，避免比值度量多一个三元判定点。
        scroll={{ x: 966 - Number(isCompactTable) * 286 }}
        dataSource={rows}
        locale={{
          emptyText: auditEmptyNode(error, isLoading, t('audit.empty')),
        }}
        // §2.1：两种分页形态**互斥**——这是本页最关键的一处语义切换。
        //
        // keyset 模式（开关打开）下 `pagination={false}`：游标分页没有"第 N 页"
        // 这个概念，页码器必须**整体消失**而不是留在原地。若只禁用它、或保留
        // 页码却把 current 硬钉在 1，用户点「第 5 页」会被告知"在第 1 页"，
        // 或更糟——页码变了但列表没变（静默错乱）。宁可没有页码，也不能给一个
        // 骗人的页码。翻页改由表格下方自绘的「上一页 / 下一页」承担。
        //
        // OFFSET 模式（开关关闭）保持原样，逐字节不变。
        pagination={tablePagination}
      />
      )}
        </div>
        {/* 自绘分页器：keyset 模式必用；移动端 OFFSET 没有 antd 页码器，也复用它。
            游标分页只有「下一页」令牌，没有「上一页」令牌——上一页靠游标栈回退；
            移动端 OFFSET 则按 page±1 请求同一页大小。 */}
        {pager.active ? (
          <div className="cx-panel-foot">
            <span className="cx-panel-foot-info">
              {t('audit.total', { count: total })}
            </span>
            <Space size={8}>
              <Button
                size="small"
                icon={<LeftOutlined />}
                // keyset 栈首禁用；移动端 OFFSET 第 1 页禁用
                disabled={pager.prevDisabled}
                onClick={goPrev}
              >
                {t('audit.pager.prev')}
              </Button>
              <Button
                size="small"
                // 后端说没有下一页（nextCursor === null，含"游标行被删"的提前结束）
                disabled={pager.nextDisabled}
                onClick={goNext}
              >
                {t('audit.pager.next')}
                <RightOutlined />
              </Button>
            </Space>
          </div>
        ) : null}
      </section>

      <Modal
        className="audit-detail-modal"
        title={t('audit.modal.detail')}
        open={detailModal.open}
        onCancel={() => setDetailModal({ open: false })}
        footer={null}
        width={600}
        destroyOnHidden
      >
        <AuditDetailFooter
          action={detailModal.action}
          detail={detailModal.data}
          onRetryDone={() => { void refetch(); setDetailModal({ open: false }); }}
        />
      </Modal>
      {complianceExportOpen ? (
        <Suspense fallback={null}>
          <ComplianceEvidenceExportModal
            open
            canManage={isAdmin}
            onClose={() => setComplianceExportOpen(false)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
