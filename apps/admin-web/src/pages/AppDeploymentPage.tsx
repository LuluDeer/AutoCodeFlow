import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { Table,
  Button,
  Tag,
  Space,
  Typography,
  Modal,
  Select,
  Tooltip,
  Alert,
  Empty,
  Popconfirm,
  Form,
  Input,
  theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import RolloutModal, { InstallExecutorButton } from './app-deployments/RolloutModal';
import RejectDeploymentModal from './app-deployments/RejectDeploymentModal';
// MOBILE-CARD-01：≤768px 部署列表改卡片视图（桌面 Table 的 scroll.x=795 在 390 下
// 只能看见三列的一小截）。卡片复用本页 columns 的 render，动作逻辑不分叉。
import AppDeploymentsMobileList from './app-deployments/AppDeploymentsMobileList';
// task-42：页头运行数只统计当前页——徽标显式标注「本页」，分母用服务端 total。
import DeploymentCountBadge from './app-deployments/DeploymentCountBadge';
// A11Y：部署状态迁移的礼貌播报（纯 diff + 薄 hook 外提，避免本页体量棘轮）。
import { useDeploymentAnnouncement } from './app-deployment/deploymentAnnouncement';
// A11Y：视觉隐藏播报区取全仓唯一实现（components/a11y/SrAnnouncement）。
import { SrAnnouncement } from '../components/a11y/SrAnnouncement';
import { message } from '../utils/toast';
import {
  RocketOutlined, StopOutlined, ReloadOutlined, PlusOutlined,
  ThunderboltOutlined, UpCircleOutlined, CheckOutlined, CloseOutlined,
  UndoOutlined, DeleteOutlined,
  CopyOutlined, SendOutlined,
} from '@ant-design/icons';
import { deploymentsApi, AppDeployment, applicationsApi } from '../api/applications';
import { formatDateTime, formatRelativeTime } from '../utils/timeFormat';
import DeployModeFields from '../components/DeployModeFields';
import { executorsApi, ExecutorPickerItem, Executor, BindableExecutor } from '../api/executors';
import { useExecutorNames } from '../hooks/useExecutorNames';
import { useIsMobile } from '../hooks/useIsMobile';
// §8.3 工单 10：行 id 是阶段 3 的稳定身份（同址多行时「名字+地址」不再唯一）。
import { shortExecutorRowId } from '../utils/executorRowId';
import { isStopNotDelivered } from '../utils/backend-contracts';
import { isFormValidationError, showApiError } from '../utils/error';
import { useInboxInvalidation } from '../api/queries';
// D-P1-2（设计审计 2026-09-22）：失败详情复制改走统一剪贴板封装（非安全上下文
// 降级 execCommand，并按返回值如实提示——此前 navigator.clipboard 静默 catch，
// 失败零反馈，排障者点了复制却粘出空串）。
import { copyText } from '../utils/clipboard';
import { useTranslation } from 'react-i18next';
import '../i18n';
import StateError from '../components/StateError';
// R64：部署下拉选项外提——那里的数字是**已占槽位（容量）**，不是「实际在跑」，
// 详见组件头部（本页在体量棘轮上限之上，改动必须净减）。
import ExecutorCard from '../components/executor/DeployExecutorOption';
// UI-08：首屏数据未达时以骨架形态替代裸 spinner（见下方列表分支）
import PageSkeleton from '../components/PageSkeleton';
import { useAuthStore } from '../store/auth';
import { isAdminOnlyRoute } from '../routes/route-registry';

const { Text } = Typography;

const STATUS_CONFIG = (t: (k: string) => string): Record<string, { color: string; label: string }> => ({
  running: { color: 'green', label: t('appDeploy.status.running') },
  stopped: { color: 'default', label: t('appDeploy.status.stopped') },
  deploying: { color: 'blue', label: t('appDeploy.status.deploying') },
  failed: { color: 'red', label: t('appDeploy.status.failed') },
  pending: { color: 'orange', label: t('appDeploy.status.pending') },
  upgrading: { color: 'cyan', label: t('appDeploy.status.upgrading') },
});

/** DEP-04: 审批状态展示配置（null=非审批路径不渲染） */
const APPROVAL_CONFIG = (t: (k: string) => string): Record<string, { color: string; label: string }> => ({
  pending_approval: { color: 'gold', label: t('appDeploy.approval.pending') },
  approved: { color: 'green', label: t('appDeploy.approval.approved') },
  rejected: { color: 'red', label: t('appDeploy.approval.rejected') },
  cancelled: { color: 'default', label: t('appDeploy.approval.cancelled') },
});
/** P1-9：灰度发布阶段展示配置（与后端 RolloutState 枚举对齐）。 */
const ROLLOUT_CONFIG: Record<string, { color: string; label: (t: (k: string) => string) => string }> = {
  pending: { color: 'blue', label: (t) => t('appDeploy.rollout.state.pending') },
  probing: { color: 'orange', label: (t) => t('appDeploy.rollout.state.probing') },
  promoted: { color: 'green', label: (t) => t('appDeploy.rollout.state.promoted') },
  failed: { color: 'red', label: (t) => t('appDeploy.rollout.state.failed') },
  rolled_back: { color: 'volcano', label: (t) => t('appDeploy.rollout.state.rolledBack') },
};

/**
 * P1-8（UX-AUDIT-2026-09-21）：失败详情可展开 + 一键复制。
 *
 * 旧实现用单行 ellipsis tooltip 渲染 statusMessage；而 executor-node 非 0 退出现在
 * 会把 app.log 尾部（最长 ~2000 字符堆栈）一并上报。单行省略等于把根因藏进
 * tooltip——用户必须 hover 才能看到，且无法复制去排查。这里改为：默认折叠前
 * ~180 字符，可展开多行，旁附复制按钮（clipboard 不可用时静默）。
 */
function DeployStatusMessage({ text }: { text: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const COLLAPSED_LEN = 180;
  const long = text.length > COLLAPSED_LEN;
  const shown = long && !expanded ? `${text.slice(0, COLLAPSED_LEN)}...` : text;
  const onCopy = async () => {
    // D-P1-2：copyText 返回是否**真正**复制成功（非安全上下文降级 execCommand），
    // 成功才报成功，失败明确报错——不再静默吞掉 clipboard 拒绝。
    const ok = await copyText(text);
    if (ok) message.success(t('appDeploy.statusMessage.copied'));
    else message.error(t('common.copyFailed'));
  };
  return (
    <div style={{ minWidth: 0 }}>
      <Text
        type="secondary"
        style={{ fontSize: 11, display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
      >
        {shown}
      </Text>
      <Space size={2} style={{ marginTop: 2 }}>
        {long && (
          <Button
            type="link"
            size="small"
            style={{ fontSize: 11, padding: 0, height: 'auto' }}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? t('appDeploy.statusMessage.collapse') : t('appDeploy.statusMessage.expand')}
          </Button>
        )}
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          style={{ fontSize: 11, padding: 0 }}
          onClick={() => void onCopy()}
        >
          {t('appDeploy.statusMessage.copy')}
        </Button>
      </Space>
    </div>
  );
}

/** 部署失败诊断归类（保守口径：宁可 generic 也不误判用户排查方向）。 */
export type DeploymentFailureKind = 'ssrf' | 'capacity' | 'offline' | 'timeout' | 'egress' | 'generic';

export interface DeploymentFailureHint {
  kind: DeploymentFailureKind;
  i18nKey: string;
}

/**
 * 从后端 statusMessage 识别常见失败原因；大小写与中英文文案均兼容。
 *
 * 匹配模式只取后端稳定错误码 / 固定文案片段（见 admin-api 错误码表与
 * executor-node 出网探测），不凭泛化的 "failed"/"error" 猜测；未知或空文案
 * 一律回退 generic，避免把真实原因误导到无关的诊断入口。
 */
export function deploymentFailureHint(statusMessage?: string | null): DeploymentFailureHint {
  const msg = (statusMessage ?? '').toLowerCase();
  const kind: DeploymentFailureKind = !msg.trim()
    ? 'generic'
    : /ssrf_host_denied|ssrf_resolved_to_blocked_address|在拒绝名单内|on the deny list|私有\/回环\/链路本地|private\/loopback\/link-local|executor_allow_private_network/.test(msg)
      ? 'ssrf'
      : /不在(执行器)?出网白名单|拒绝探测受限网络地址|拒绝探测云元数据地址|not in.*(egress|outbound).*allowlist/.test(msg)
        ? 'egress'
        : /no_executor_capacity_available|所有在线执行器都已达到最大并发容量|maximum concurrent capacity/.test(msg)
          ? 'capacity'
          : /stale_timeout|部署超时（无心跳）|部署超时\(无心跳\)|部署卡在 pending|deployment stuck in pending|deployment timed out|无心跳|no heartbeat/.test(msg)
            ? 'timeout'
            : /no_available_executor_for_selection|没有可用的在线执行器|no online executor is available|推送部署命令到执行器均失败|\[stop not delivered\]|执行器离线/.test(msg)
              ? 'offline'
              : 'generic';
  return { kind, i18nKey: `appDeploy.failureHint.${kind}` };
}

/** 静态键表：按 deploymentFailureHint().kind 取提示文案，保持 i18n 缺键守卫可静态校验。 */
const FAILURE_HINT_T = (t: (k: string) => string): Record<DeploymentFailureKind, string> => ({
  ssrf: t('appDeploy.failureHint.ssrf'),
  capacity: t('appDeploy.failureHint.capacity'),
  offline: t('appDeploy.failureHint.offline'),
  timeout: t('appDeploy.failureHint.timeout'),
  egress: t('appDeploy.failureHint.egress'),
  generic: t('appDeploy.failureHint.generic'),
});

/** 无 Router 上下文的既有单测里降级为普通 <a>，真页面内始终渲染 react-router <Link>。 */
function DeploymentDiagnosisLink({ to, children }: { to: string; children: ReactNode }) {
  const inRouter = useInRouterContext();
  return inRouter
    ? <Link to={to} style={{ fontSize: 11 }}>{children}</Link>
    : <a href={to} style={{ fontSize: 11 }}>{children}</a>;
}

/**
 * 失败行诊断出口：可操作提示 + 按角色/路由门槛放行的直达链接。
 * 不改 DeployStatusMessage 的展开/复制行为，也不把链接藏进 ellipsis tooltip。
 */
function DeploymentFailureDiagnosis({ row, isAdmin }: { row: AppDeployment; isAdmin: boolean }) {
  const { t } = useTranslation();
  const hint = deploymentFailureHint(row.statusMessage);
  // /executors/:id 与 /executors 在 route-registry 中 adminOnly=false（用户可深链），
  // 但列表兜底入口仅给 ADMIN；/executor-network-policies 是 ADMIN-only，绝不向 USER 渲染。
  const hasDetailLink = Boolean(row.executorId) && !isAdminOnlyRoute('/executors/:id');
  const hasListLink = !hasDetailLink && isAdmin && !isAdminOnlyRoute('/executors');
  const hasEgressLink = hint.kind === 'egress' && isAdmin;
  return (
    <div data-testid={`app-deploy-failure-diagnosis-${row.id}`} style={{ marginTop: 4 }}>
      <Text
        type="secondary"
        style={{ fontSize: 11, display: 'block', whiteSpace: 'normal', wordBreak: 'break-word' }}
      >
        {FAILURE_HINT_T(t)[hint.kind]}
      </Text>
      {(hasDetailLink || hasListLink || hasEgressLink) && (
        <Space size={8} wrap style={{ marginTop: 2 }}>
          {hasDetailLink && (
            <DeploymentDiagnosisLink to={`/executors/${row.executorId}`}>
              {t('appDeploy.failureHint.link.viewExecutor')}
            </DeploymentDiagnosisLink>
          )}
          {hasListLink && (
            <DeploymentDiagnosisLink to="/executors">
              {t('appDeploy.failureHint.link.checkExecutors')}
            </DeploymentDiagnosisLink>
          )}
          {hasEgressLink && (
            <DeploymentDiagnosisLink to="/executor-network-policies">
              {t('appDeploy.failureHint.link.egressPolicy')}
            </DeploymentDiagnosisLink>
          )}
        </Space>
      )}
    </div>
  );
}

export default function AppDeploymentPage({
  applicationId,
  appEntrypoint,
}: {
  applicationId: string;
  /** A-4 披露：应用当前 entrypoint（升级会把它推给设备并重置行上 startCommand 快照） */
  appEntrypoint?: string;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const { token } = theme.useToken(); // F-15：分隔线/浅填充走 antd token（暗色自适应）
  const statusConfig = STATUS_CONFIG(t);
  const approvalConfig = APPROVAL_CONFIG(t);
  const [deployments, setDeployments] = useState<AppDeployment[]>([]);
  const statusAnnouncement = useDeploymentAnnouncement(deployments, t);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  // 执行器选择器数据源（GET /executors/picker 轻读面，6 列）：部署下拉候选、
  // 占用判断与 useExecutorNames 部署行可读名解析只消费这些字段。此前下拉直接
  // 吃 list() 全列投影——它有 listLimit(500) **静默**截断，执行器超限后下拉对
  // 第 501+ 台真实存在的执行器假阴性（搜不到）。picker 上限 2000 且超限以
  // truncated=true 显式上报。R3-E 遗留收口：useExecutorNames 参数放宽为
  const [pickerExecutors, setPickerExecutors] = useState<ExecutorPickerItem[]>([]); // {id,appName,address} 子集后，本页**不再拉 list() 全列**——首屏双请求归一。
  // picker 超限状态（truncated=true 时非 null）——下拉内必须渲染显式告警。
  const [pickerTruncated, setPickerTruncated] = useState<{ total: number; limit: number } | null>(null);
  // 执行器 picker 是下拉/名字解析的辅助读面：它失败只让候选空态，主列表照常渲染。
  const [pickerError, setPickerError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null); // UI-16：列表加载失败的错误态（页内呈现 + 重试入口，替代纯 toast）
  const [deployModalOpen, setDeployModalOpen] = useState(false);
  const [deploying, setDeploying] = useState(false);
  // FORM-IDEM-01：confirmLoading={deploying} 只在 `await deployForm.validateFields()`
  // 之后才置位；校验在途那一帧按钮尚无 loading，快速连点会各自走到
  // deploymentsApi.deploy/apply（与 TaskFormPage UIUX-F-43 同款缺口）。同步 ref
  // 锁在入口判定——React state 异步批处理挡不住同一帧内的连点。
  const deploySubmitLockRef = useRef(false);
  const [upgradingAll, setUpgradingAll] = useState(false);
  const [rolloutModalOpen, setRolloutModalOpen] = useState(false); // P1-9：全部升级的灰度策略选择（Popconfirm 装不下 Radio，改 Modal）
  const [rolloutStrategy, setRolloutStrategy] = useState<'full' | 'canary'>('full');
  // R2（部署模型评审 §4.4）：stopped 显式 opt-in（默认关——stopped 可能是人为
  const [rolloutIncludeStopped, setRolloutIncludeStopped] = useState(false); // 停用；仅 full 策略生效，canary 健康探测需要活进程不扩覆盖）。
  const [deployForm] = Form.useForm();
  // 后端 deploy/upgrade/stop/delete 均 @Roles(USER,ADMIN) + ExecutorOwnershipGuard
  // （ADMIN 短路，否则按 executor_user_bindings 判绑定设备属主）；仅 upgrade-all 为 ADMIN-only。
  // 前端据此按设备属主开放行写面与新建部署，upgrade-all 仍保持仅管理员。
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const me = useAuthStore((s) => s.user);
  // DEP-04: 拒绝理由 Modal（拒绝建议留痕；approve/cancel 无需理由）。
  // Round14-B：弹窗本体与其表单/提交态外提到 pages/app-deployments/，页面只持有 target。
  const [rejectTarget, setRejectTarget] = useState<AppDeployment | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  // Round14-B：审批写后联动 /inbox 计数面（与收件箱处置共用同一失效入口）。
  const invalidateInbox = useInboxInvalidation();
  // Round5 DF：属主判定读面 + 跨用户申请弹窗状态。
  const [ownedExecutorIds, setOwnedExecutorIds] = useState<Set<string>>(new Set());
  const [applyMode, setApplyMode] = useState(false);
  const [applyDone, setApplyDone] = useState(false);
  // executor-owner-picker：applyMode 的跨设备全量候选单独按需拉取；
  // 正常部署只吃 pickerExecutors（非 ADMIN 来自 /executors/picker/mine）。
  const [applyPickerExecutors, setApplyPickerExecutors] = useState<ExecutorPickerItem[]>([]);
  // 自助绑定申请弹窗状态
  const [bindModalOpen, setBindModalOpen] = useState(false);
  const [bindableExecutors, setBindableExecutors] = useState<BindableExecutor[]>([]);
  const [bindTargetId, setBindTargetId] = useState<string | undefined>();
  const [bindReason, setBindReason] = useState('');
  const [bindSubmitting, setBindSubmitting] = useState(false);
  const [bindSubmitDone, setBindSubmitDone] = useState(false);
  // DEP-04：全局待审批总数（后端 ?approvalStatus=pending_approval 响应的 total）。
  const [pendingApprovalTotal, setPendingApprovalTotal] = useState<number | null>(null);
  const [pendingCountRefresh, setPendingCountRefresh] = useState(0);
  // 用户报障（中台「执行器」列只有 IP:端口）：执行器可读名解析。
  // **复用 fetchAll 已拉的 pickerExecutors**（不传参即自拉——这里必须传，
  // 否则同一页面会重复请求 /executors，破坏 F-34 的「首屏拉一次、轮询拍不重拉」
  // 契约，app-deployment-polling.test.tsx 会立即变红）。picker 行满足
  const { nameOf } = useExecutorNames(pickerExecutors); // useExecutorNames 的 {id,appName,address} 结构子集，无需另拉 list 全列。

  // W7 竞态守卫：fetchAll 无取消机制，翻页/轮询并发时旧响应可覆盖新页数据。
  // 每次调用自增 fetchSeq，仅最后一次请求允许 setState；cleanup（卸载或翻页）
  // 置 cancelled，让已 in-flight 的旧响应在 resolve 后被丢弃。
  const fetchSeq = useRef(0);
  // E2（审计轮 #15）：`loading` 的归属必须与「数据新鲜度」分开。
  // 两者共用 fetchSeq 时，轮询拍（fetchDeployments）会在刷新请求返回前自增序号，
  // 于是 fetchAll 的 finally 被判"过期"而跳过 setLoading(false) —— 之后没有任何
  // 代码再清它，表格永久转圈、行变灰不可交互，直到用户再翻页/再触发一次刷新。
  // 轮询与数据写入仍共用 fetchSeq（后发者胜，正确）；loading 只认自己的序号。
  const loadingSeq = useRef(0);

  // F-34（DEEP_REVIEW 0ef3bbe）：轮询拍只拉**部署列表**——执行器清单（下拉候选
  // 与占用判断）在秒级轮询窗口内几乎不变，原先每 3s 全量 GET /executors 属浪费；
  // 且后台拍不置 loading，避免表格 spinner 每 3s 闪一次。
  const fetchDeployments = useCallback(async () => {
    const seq = ++fetchSeq.current;
    try {
      const deps = await deploymentsApi.list(applicationId, page);
      if (seq !== fetchSeq.current) return; // 已有更新的请求/卸载，丢弃过期响应
      setDeployments(deps.items ?? deps.data ?? []);
      setTotal(deps.total);
      // UI-16：加载成功后清除上一次的页内错误态
      setLoadError(null);
    } catch (err: unknown) {
      if (seq !== fetchSeq.current) return;
      setLoadError(err);
    }
  }, [applicationId, page]);

  const fetchAll = useCallback(async () => {
    const seq = ++fetchSeq.current;
    const loadSeq = ++loadingSeq.current;
    setLoading(true);
    setPickerError(null);
    let pickerFailed: unknown = null;
    try {
      // 执行器 picker 只服务下拉候选/名字解析：单点失败降级为空候选，
      // 主列表（本页核心数据）必须照常渲染，绝不被这一路连带打成整页错误。
      // 非 ADMIN 正常部署只取本人绑定设备；ADMIN 与旧 mock 兼容路径沿用 picker。
      const [deps, picker] = await Promise.all([
        deploymentsApi.list(applicationId, page),
        Promise.resolve()
          .then(() =>
            !isAdmin && typeof executorsApi.pickerMine === 'function'
              ? executorsApi.pickerMine()
              : executorsApi.picker(),
          )
          .catch((error: unknown) => {
          pickerFailed = error;
          return { items: [], total: 0, truncated: false, limit: 0 } as Awaited<ReturnType<typeof executorsApi.picker>>;
          }),
      ]);
      if (seq !== fetchSeq.current) return; // 已有更新的请求/卸载，丢弃过期响应
      setDeployments(deps.items ?? deps.data ?? []);
      setTotal(deps.total);
      setPickerExecutors(picker.items);
      setPickerTruncated(picker.truncated ? { total: picker.total, limit: picker.limit } : null);
      // UI-16：主列表加载成功即清错；picker 的失败留在独立错误位呈现。
      setPickerError(pickerFailed);
      setLoadError(null);
    } catch (err: unknown) {
      if (seq !== fetchSeq.current) return;
      // UI-16：列表加载失败改在页内呈现（含重试/复制），不再只弹一闪而过的 toast
      setLoadError(err);
    } finally {
      // 只由"最后一次 fetchAll"收 loading：轮询拍不得把它卡住（见 loadingSeq 注释）。
      if (loadSeq === loadingSeq.current) setLoading(false);
    }
  }, [applicationId, page, isAdmin]);

  useEffect(() => {
    fetchAll();
    // W7：卸载/翻页时自增序号，让本 effect 发起的请求结果作废
    return () => { const { current } = fetchSeq; fetchSeq.current = current + 1; };
  }, [fetchAll]);

  // Round5 DF：属主集合独立于部署列表加载——读失败按空集处理（fail-closed：
  // 审批与行写面按钮退回禁用），不拖垮整页列表；身份切换后重新拉取。
  useEffect(() => {
    let cancelled = false;
    const read = typeof executorsApi.mine === 'function' ? executorsApi.mine() : Promise.resolve([] as Executor[]);
    void Promise.resolve(read)
      .then((rows) => {
        if (!cancelled) setOwnedExecutorIds(new Set((rows ?? []).map((e) => e.id).filter(Boolean)));
      })
      .catch(() => { if (!cancelled) setOwnedExecutorIds(new Set()); });
    return () => { cancelled = true; };
  }, [me?.id]);

  // NETOPT-7③（2026-09-20）：deploy/upgrade/upgrade-all 成功后的延时刷新不再直接
  // `setTimeout(fetchAll, …)`——fetchAll 是 useCallback([applicationId, page])，
  // 定时器持有动作时刻的旧闭包：1.5-2s 窗口内翻页，定时器会以旧 page 重发请求，
  // 且调用时自增 fetchSeq 使自己成为最新序号，旧页数据覆盖新页（分页器停在新页）；
  // 卸载后定时器照发（cleanup 自增的 seq 被 fetchAll 调用时再次自增作废）。
  // 改为经 ref 每次渲染同步到最新 fetchAll，timer 登记表在卸载时统一 clear。
  const fetchAllRef = useRef(fetchAll);
  useEffect(() => { fetchAllRef.current = fetchAll; });
  const refreshTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const scheduleDelayedRefresh = useCallback((delayMs: number) => {
    const timer = setTimeout(() => {
      refreshTimersRef.current = refreshTimersRef.current.filter((t) => t !== timer);
      void fetchAllRef.current();
    }, delayMs);
    refreshTimersRef.current.push(timer);
  }, []);
  useEffect(() => () => {
    for (const timer of refreshTimersRef.current) clearTimeout(timer);
    refreshTimersRef.current = [];
  }, []);

  // Auto-poll while any deployment is in progress
  useEffect(() => {
    const inProgress = deployments.some(d => d.status === 'deploying' || d.status === 'upgrading' || d.status === 'pending');
    if (!inProgress) return;
    const timer = setInterval(() => {
      // F-34（DEEP_REVIEW 0ef3bbe）：标签页不可见时跳过本拍请求（对齐
      // ExecutionsPage 15s 兜底轮询的 document.visibilityState 守卫——
      // 定时器保留，回到前台后下一拍自动恢复），避免后台 Tab 空转打接口。
      if (document.visibilityState === 'visible') void fetchDeployments();
    }, 3000);
    return () => clearInterval(timer);
  }, [deployments, fetchDeployments]);

  const handleDeploy = async () => {
    if (deploySubmitLockRef.current) return;
    deploySubmitLockRef.current = true;
    try {
      const values = await deployForm.validateFields();
      setDeploying(true);
      // executorId: undefined => server auto-picks least loaded
      const created = await deploymentsApi.deploy(applicationId, { executorId: values.executorId || undefined, runMode: values.runMode || 'once', startCommand: values.startCommand });
      // DEP-04: 开启审批流的应用，deploy 冻结为待审批行（后端未派发）
      if (created?.approvalStatus === 'pending_approval') {
        message.info(t('appDeploy.msg.deployPendingApproval'));
      } else {
        message.success(t('appDeploy.msg.deployStarted'));
      }
      closeDeployModal();
      deployForm.resetFields();
      scheduleDelayedRefresh(1500);
      setPendingCountRefresh((n) => n + 1);
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('appDeploy.msg.deployFail'));
    } finally {
      deploySubmitLockRef.current = false;
      setDeploying(false);
    }
  };

  // Round5 DF：申请部署到他人设备——后端强制冻结为待审批行，不 push。
  const handleApply = async () => {
    if (deploySubmitLockRef.current) return;
    deploySubmitLockRef.current = true;
    try {
      const values = await deployForm.validateFields();
      const executorId: string | undefined = values.executorId || values.executorIdManual || undefined;
      if (!executorId) {
        message.warning(t('appDeploy.msg.applyExecutorRequired'));
        return;
      }
      setDeploying(true);
      await deploymentsApi.apply(applicationId, {
        executorId,
        runMode: values.runMode || 'once',
        startCommand: values.startCommand,
      });
      setApplyDone(true);
      message.success(t('appDeploy.msg.applyPendingOwner'));
      scheduleDelayedRefresh(1500);
      setPendingCountRefresh((n) => n + 1);
    } catch (err: unknown) {
      if (isFormValidationError(err)) return;
      showApiError(err, t('appDeploy.msg.applyFail'));
    } finally {
      deploySubmitLockRef.current = false;
      setDeploying(false);
    }
  };

  const closeDeployModal = () => {
    setDeployModalOpen(false);
    setApplyMode(false);
    setApplyDone(false);
  };

  // DEP-04: 审批三动作（后端第二人规则兜底；前端对提交者本人禁用批准/拒绝）
  const handleApprove = async (id: string) => {
    setActingId(id);
    try {
      await deploymentsApi.approve(id);
      message.success(t('appDeploy.msg.approveSuccess'));
      // Round14-B：fetchAll() 只刷本页；Dashboard 计数是 react-query 缓存
      // （兄弟键）⇒ 必须另失效，否则「本页批完 → 切 Dashboard 仍显示待批」。
      invalidateInbox();
      fetchAll();
      setPendingCountRefresh((n) => n + 1);
    } catch (err: unknown) {
      showApiError(err, t('appDeploy.msg.approveFail'));
    } finally {
      setActingId(null);
    }
  };

  const handleCancel = async (id: string) => {
    setActingId(id);
    try {
      await deploymentsApi.cancel(id);
      message.success(t('appDeploy.msg.cancelSuccess'));
      fetchAll();
      setPendingCountRefresh((n) => n + 1);
    } catch (err: unknown) {
      showApiError(err, t('appDeploy.msg.cancelFail'));
    } finally {
      setActingId(null);
    }
  };

  const handleStop = async (id: string) => {
    if (actingId) return;
    setActingId(id);
    try {
      const res = await deploymentsApi.stop(id);
      // 用户报障（中台显示不可信）：stop() 是 best-effort——执行器离线/不可达时
      // 后端仍把行转 STOPPED（停机意图已表达），但**信号没送到**，设备上的进程
      // 可能还在跑。此前前端恒报"已停止"，用户以为停干净了。后端现在把送达失败
      // 如实写进 statusMessage（前缀见 backend-contracts），这里据此改用 warning
      // 并明确让用户去设备上确认。
      if (isStopNotDelivered(res?.statusMessage)) {
        message.warning(t('appDeploy.msg.stopNotDelivered'), 8);
      } else {
        message.success(t('appDeploy.msg.stopped'));
      }
      fetchAll();
    } catch (err: unknown) {
      showApiError(err, t('appDeploy.msg.stopFail'));
    } finally {
      setActingId(null);
    }
  };

  // 用户报障：失败的部署记录删不掉。后端 DELETE :id 只接受终态行
  // （failed/stopped），在途/运行中/待审批返回 409——错误文案由后端给出，
  // 此处如实透传（getErrMsg 取响应 message）。
  const handleDelete = async (id: string) => {
    if (actingId) return;
    setActingId(id);
    try {
      await deploymentsApi.remove(id);
      message.success(t('appDeploy.msg.deleted'));
      fetchAll();
    } catch (err: unknown) {
      showApiError(err, t('appDeploy.msg.deleteFail'));
    } finally {
      setActingId(null);
    }
  };

  const handleUpgrade = async (id: string) => {
    // 排查清单 #2：升级按钮不走 Popconfirm、此前也无 in-flight 闸——快速双击会
    // 连发两次 upgrade（第二发对已 upgrading 的行注定 409，弹一条干扰性报错）。
    // 对齐同页 approve/cancel 的 actingId 纪律。
    if (actingId) return;
    setActingId(id);
    try {
      await deploymentsApi.upgrade(id);
      message.success(t('appDeploy.msg.upgradeStarted'));
      scheduleDelayedRefresh(2000);
    } catch (err: unknown) {
      showApiError(err, t('appDeploy.msg.upgradeFail'));
    } finally {
      setActingId(null);
    }
  };

  // R2（部署模型评审 §4.4）：升级所有的前置统计从「runningCount===0 拦截」改为
  // 按部署行状态分组如实计数。后端实证口径：scheduled「仅部署」行部署完成即
  // 上报 running，稳态就是 RUNNING——默认覆盖 = 运行 + 仅部署；stopped 显式
  // opt-in；在途行（pending/deploying/upgrading）不可重入、服务端跳过并明细回显。
  const coverageStats = useMemo(() => {
    const running = deployments.filter((d) => d.status === 'running');
    return {
      running: running.filter((d) => d.runMode !== 'scheduled').length,
      scheduled: running.filter((d) => d.runMode === 'scheduled').length,
      stopped: deployments.filter((d) => d.status === 'stopped').length,
      inFlight: deployments.filter((d) =>
        d.status === 'pending' || d.status === 'deploying' || d.status === 'upgrading',
      ).length,
    };
  }, [deployments]);

  const handleUpgradeAll = async (strategy: 'full' | 'canary') => {
    // 前置判断按分组覆盖面：运行 + 仅部署为默认覆盖；stopped 仅在 full 策略
    // 且勾选后纳入（canary 不扩——健康探测需要活进程）。
    const includeStopped = strategy === 'full' && rolloutIncludeStopped;
    const covered =
      coverageStats.running +
      coverageStats.scheduled +
      (includeStopped ? coverageStats.stopped : 0);
    if (covered === 0) {
      // 旧实现只看 runningCount===0：stopped-only / 全在途场景下这句提示撒谎。
      // 改为如实摆出各组计数并指引用户（勾选包含已停止 / 等在途完成）。
      message.warning(
        t('appDeploy.msg.nothingToUpgrade', {
          stopped: coverageStats.stopped,
          inFlight: coverageStats.inFlight,
        }),
        8,
      );
      return;
    }
    setUpgradingAll(true);
    try {
      // P1-9：后端 upgrade-all 早已支持 body.rollout，前端此前从不传——灰度发布无入口。
      const result = await applicationsApi.upgradeAll(
        applicationId,
        strategy === 'canary' ? { strategy: 'canary', percentage: 20 } : undefined,
        includeStopped || undefined,
      );
      // A-8：灰度被互斥拒绝（同应用已有在途批次等）时后端返回 200 + ok:false +
      // rollout.blockedReason——旧实现不看 ok 恒报 success，用户以为灰度已启动。
      // 按 ok 分支如实提示，blockedReason 拼进文案（后端原因带行数/持有者信息）。
      if (result.ok === false) {
        message.warning(
          t('appDeploy.msg.upgradeAllBlocked', { reason: result.rollout?.blockedReason ?? '' }),
          8,
        );
      } else {
        message.success(t('appDeploy.msg.upgradeAllDone', { succeeded: result.succeeded, total: result.total }));
        // R2 §4.4：skipped 非空（在途行被服务端跳过）时如实列明细——不能让
        // success 文案掩盖「这几台没被升级」。
        const skipped = result.skipped ?? [];
        if (skipped.length > 0) {
          // 字面量 t() 分支（skipReasonText 同款风格）——不落动态键基线。
          const detail = skipped
            .map((s) =>
              s.reason === 'awaiting_approval'
                ? `${shortExecutorRowId(s.deploymentId)} ${t('appDeploy.skipReason.awaitingApproval')}`
                : `${shortExecutorRowId(s.deploymentId)} ${t('appDeploy.skipReason.inFlight', { status: s.status })}`,
            )
            .join(t('common.listSep.semicolon'));
          message.warning(
            t('appDeploy.msg.upgradeAllSkipped', { count: skipped.length, detail }),
            8,
          );
        } else if (!includeStopped && (result.coverage?.stopped ?? 0) > 0) {
          // 未勾选包含已停止且确实存在 stopped 设备——明示它们不在本次覆盖内。
          message.info(
            t('appDeploy.msg.upgradeAllStoppedHint', { count: result.coverage?.stopped ?? 0 }),
          );
        }
      }
      scheduleDelayedRefresh(2000);
      setRolloutModalOpen(false);
    } catch (err: unknown) {
      showApiError(err, t('appDeploy.msg.upgradeAllFail'));
    } finally {
      setUpgradingAll(false);
    }
  };

  // 下拉候选走 picker 轻读面（部署下拉、占用判断与名字解析共用同一份数据）
  const onlineExecutors = pickerExecutors.filter(e => e.status === 'online');
  // 后端 ExecutorOwnershipGuard：ADMIN 短路，否则只有该执行器的绑定用户可写。
  const canOperateRow = (r: AppDeployment) =>
    isAdmin || (r.executorId != null && ownedExecutorIds.has(r.executorId));
  // 新建部署由 picker 选设备：属主只要绑定了至少一台执行器即可打开弹窗。
  const canCreateDeploy = isAdmin || ownedExecutorIds.size > 0;
  // DEP-04：待审批行数（本页）+ 全局待审批总数（后端 ?approvalStatus=pending_approval
  // 的 total；仅在本页出现待审批行时补拉，读失败退回本页计数并如实标注「本页」）。
  const pendingApprovalCount = deployments.filter(
    d => d.approvalStatus === 'pending_approval',
  ).length;
  useEffect(() => {
    if (pendingApprovalCount === 0) {
      setPendingApprovalTotal(null);
      return;
    }
    let cancelled = false;
    void deploymentsApi.list(applicationId, 1, 1, 'pending_approval')
      .then((res) => {
        if (cancelled) return;
        const n = res?.total;
        setPendingApprovalTotal(typeof n === 'number' && n >= pendingApprovalCount ? n : null);
      })
      .catch(() => { if (!cancelled) setPendingApprovalTotal(null); });
    return () => { cancelled = true; };
  }, [applicationId, pendingApprovalCount, pendingCountRefresh]);
  const pendingAlertCount = pendingApprovalTotal ?? pendingApprovalCount;
  // Executors already occupied by an active deployment of this application
  const occupiedExecutorIds = new Set(
    deployments
      .filter(d => d.status === 'deploying' || d.status === 'running' || d.status === 'upgrading' || d.status === 'pending')
      .map(d => d.executorId)
      .filter(Boolean) as string[]
  );
  const availableExecutors = onlineExecutors.filter(e => !occupiedExecutorIds.has(e.id));
  // 申请模式展示按需拉取的全机队（含被占用/他人设备，并显式提示需审批）；
  // 正常部署仅看本人绑定且在线、未被占用的可部署设备。
  const selectableExecutors = applyMode ? applyPickerExecutors : availableExecutors;

  const openDeployModal = () => {
    deployForm.resetFields();
    setApplyMode(false);
    setApplyDone(false);
    setDeployModalOpen(true);
  };

  const openApplyModal = async () => {
    deployForm.resetFields();
    setApplyMode(true);
    setApplyDone(false);
    setApplyPickerExecutors([]);
    setDeployModalOpen(true);
    // 跨设备申请按需拉全机队；正常部署首屏不触达该读面。
    if (typeof executorsApi.picker === 'function') {
      try {
        const res = await executorsApi.picker();
        setApplyPickerExecutors(res?.items ?? []);
      } catch {
        // 全量候选读失败时保留手填 executorId 路径
      }
    }
  };

  const openBindModal = () => {
    setBindTargetId(undefined);
    setBindReason('');
    setBindSubmitDone(false);
    setBindableExecutors([]);
    setBindModalOpen(true);
    if (typeof executorsApi.bindable === 'function') {
      void Promise.resolve(executorsApi.bindable())
        .then((res) => setBindableExecutors(res?.items ?? []))
        .catch(() => setBindableExecutors([]));
    }
  };

  const handleBindSubmit = async () => {
    if (bindSubmitting || !bindTargetId) return;
    setBindSubmitting(true);
    try {
      await executorsApi.requestBinding(bindTargetId, bindReason.trim() || undefined);
      setBindSubmitDone(true);
      setBindableExecutors((rows) =>
        rows.map((e) => (e.id === bindTargetId ? { ...e, pending: true } : e)),
      );
    } catch (err: unknown) {
      showApiError(err, t('executor.ownerPicker.applyBindingFail'));
    } finally {
      setBindSubmitting(false);
    }
  };

  const hasPendingBinding = bindSubmitDone || bindableExecutors.some((e) => e.pending);

  const columns: ColumnsType<AppDeployment> = [
    {
      title: t('appDeploy.col.executor'),
      key: 'executor',
      render: (_: unknown, r: AppDeployment) => {
        // 用户报障（中台显示看不出是哪个执行器）：本列此前只渲染
        // `executorAddress`（形如 192.168.4.54:8003），用户无法把它对应到
        // 「我给那台机器起的名字」。解析口径见 useExecutorNames（优先
        // executorId，回落 address，匹配不到则如实只显示地址）。
        const displayName = nameOf(r);
        // §8.3 工单 10：名字旁标注**行 id 前 8 位**，tooltip 给地址与完整 id。
        // 同址多行（pull 各自成行 / DHCP 复用同一 IP）时名字与地址都可能相同，
        // 只有行 id 能把两台区分开——它也正是告警/审计里出现的那个标识。
        const rowId = shortExecutorRowId(r.executorId);
        const tooltip = [
          r.executorAddress || null,
          r.executorId ? `${t('execShared.rowId')}: ${r.executorId}` : null,
        ]
          .filter(Boolean)
          .join('\n');
        return (
          // UI 打磨：弹性列内 minWidth:0 + display:block，长地址/状态信息单行省略
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
              <Text strong style={{ fontSize: 13, minWidth: 0 }} ellipsis={{ tooltip }}>
                {displayName ?? (r.executorAddress || r.executorId)}
              </Text>
              {rowId && (
                <Tooltip title={t('execShared.rowIdTooltip')}>
                  <Text type="secondary" style={{ fontSize: 11, flex: '0 0 auto' }}>
                    #{rowId}
                  </Text>
                </Tooltip>
              )}
            </div>
            {/* 名字与地址都给：名字用于识别，地址用于排查（且是执行器的唯一键）。
                只显示名字会让人无法在别处（日志/防火墙）对上这台机器。 */}
            {displayName && (r.executorAddress || r.executorId) && (
              <Text type="secondary" style={{ fontSize: 11, display: 'block' }} ellipsis>
                {r.executorAddress || r.executorId}
              </Text>
            )}
            {r.deployedVersion && <Tag color="blue" style={{ fontSize: 11 }}>v{r.deployedVersion}</Tag>}
            {r.statusMessage && <DeployStatusMessage text={r.statusMessage} />}
            {r.status === 'failed' && <DeploymentFailureDiagnosis row={r} isAdmin={isAdmin} />}
          </div>
        );
      },
    },
    {
      title: t('appDeploy.col.status'),
      key: 'status',
      dataIndex: 'status',
      width: 120,
      render: (s: string, r: AppDeployment) => {
        // UI 打磨：状态列收敛为单层 Tag（去掉 Badge+Tag 双重编码，宽 100→120 防审批徽标换行挤压）
        const cfg = statusConfig[s] || { color: 'default', label: s };
        return (
          <Space orientation="vertical" size={0}>
            {/* D-P2-08（设计审计）：删掉无效 `background: ${cfg.color}15`——antd
                预设色名拼成 'green15' 是非法 CSS，浏览器整段丢弃，底色从未生效；
                让 Tag 自身配色（color=）生效即可。 */}
            <Tag color={cfg.color} style={{ border: 'none', marginInlineEnd: 0 }}>
              {cfg.label}
            </Tag>
            {/* DEP-04: 审批状态徽标（待审批/已批准/已拒绝/已撤销） */}
            {r.approvalStatus && approvalConfig[r.approvalStatus] && (
              <Tag color={approvalConfig[r.approvalStatus].color} style={{ fontSize: 11 }}>
                {approvalConfig[r.approvalStatus].label}
              </Tag>
            )}
            {/* P1-9: 灰度发布状态（后端 RolloutState：pending/probing/promoted/failed/rolled_back）。
                旧实现部署表完全不展示灰度阶段——灰度发布在 UI 上不可见。 */}
            {r.rolloutState && ROLLOUT_CONFIG[r.rolloutState as keyof typeof ROLLOUT_CONFIG] && (
              <Tag
                color={ROLLOUT_CONFIG[r.rolloutState as keyof typeof ROLLOUT_CONFIG].color}
                style={{ fontSize: 11 }}
              >
                {ROLLOUT_CONFIG[r.rolloutState as keyof typeof ROLLOUT_CONFIG].label(t)}
              </Tag>
            )}
          </Space>
        );
      },
    },
    // UI-09 第三轮：运行模式是次要列——窄屏（≤768px）由媒体查询隐藏
    // （onHeaderCell/onCell 双端挂类，对齐 mobile-ui09 既有模式）。
    {
      title: t('appDeploy.col.runMode'),
      dataIndex: 'runMode',
      width: 120,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string) => {
        const map: Record<string, { color: string; label: string }> = {
          once: { color: 'default', label: t('appDeploy.runMode.once') },
          daemon: { color: 'blue', label: t('appDeploy.runMode.daemon') },
          scheduled: { color: 'green', label: t('appDeploy.runMode.scheduled') },
        };
        const cfg = map[v] || { color: 'default', label: v || t('appDeploy.runMode.once') };
        return <Tag color={cfg.color}>{cfg.label}</Tag>;
      },
    },
    // UI-09 第三轮：部署时间是次要列（执行器列的相对时间已承担时效信息），
    // 窄屏隐藏，同上双端挂类。
    {
      title: t('appDeploy.col.deployedAt'),
      dataIndex: 'deployedAt',
      width: 150,
      onHeaderCell: () => ({ className: 'ui09-hide-mobile' }),
      onCell: () => ({ className: 'ui09-hide-mobile' }),
      render: (v: string, r: AppDeployment) => {
        const d = v || r.createdAt;
        if (!d) return '—';
        // P2-9：旧实现手搓了一套相对时间（mins<1/<60 两档），与仓库共享
        // formatRelativeTime（含天/月档、统一 i18n 键 time.relative.*）不一致。
        // 改用共享工具，Tooltip 仍保留绝对时间（统一走 formatDateTime——
        // locale 跟随 i18n 而非浏览器，源码守卫禁裸调 toLocaleString）。
        return (
          <Tooltip title={formatDateTime(d)}>
            <Text type="secondary" style={{ fontSize: 12 }}>{formatRelativeTime(d, t)}</Text>
          </Tooltip>
        );
      },
    },
    {
      title: t('appDeploy.col.actions'),
      key: 'actions',
      width: 245,
      fixed: 'right' as const,
      render: (_: unknown, r: AppDeployment) => {
        // DEP-04: 待审批行——出口只有审批三动作（后端对 upgrade/stop 返回 409）
        if (r.approvalStatus === 'pending_approval') {
          const isRequester = me?.id != null && r.approvalMeta?.requestedBy != null && me.id === r.approvalMeta.requestedBy;
          const isOwner = r.executorId != null && ownedExecutorIds.has(r.executorId);
          const requesterName = r.approvalMeta?.requestedByName;
          const secondPersonHint = isRequester
            ? t('appDeploy.op.secondPersonSelf')
            : (isAdmin || isOwner)
              ? requesterName ? t('appDeploy.op.submitter', { name: requesterName }) : undefined
              : t('appDeploy.op.ownerOrAdminOnlyApprove');
          const approvalDisabled = (!isAdmin && !isOwner) || isRequester;
          return (
            <Space size={4} wrap>
              <Tooltip title={secondPersonHint}>
                <Button
                  size="small"
                  type="primary"
                  icon={<CheckOutlined />}
                  loading={actingId === r.id} aria-busy={actingId === r.id}
                  disabled={approvalDisabled}
                  onClick={() => handleApprove(r.id)}
                >
                  {t('appDeploy.action.approve')}
                </Button>
              </Tooltip>
              <Tooltip title={secondPersonHint}>
                <Button
                  size="small"
                  danger
                  icon={<CloseOutlined />}
                  disabled={approvalDisabled}
                  onClick={() => setRejectTarget(r)}
                >
                  {t('appDeploy.action.reject')}
                </Button>
              </Tooltip>
              {isRequester && (
                <Popconfirm
                  title={t('appDeploy.op.cancelConfirm')}
                  onConfirm={() => handleCancel(r.id)}
                  okText={t('appDeploy.action.cancel')}
                >
                  <Button size="small" icon={<UndoOutlined />} loading={actingId === r.id} aria-busy={actingId === r.id}>
                    {t('appDeploy.action.withdraw')}
                  </Button>
                </Popconfirm>
              )}
            </Space>
          );
        }
        return (
        <Space size={4} wrap>
          {r.status === 'running' && (
            <Tooltip title={canOperateRow(r) ? undefined : t('appDeploy.op.ownerOrAdminOnlyUpgrade')}>
              {/* R171 体量压缩：属性行合并（等价；本文件基线只减不增）。 */}
              <span>
                <Popconfirm
                  title={t('appDeploy.op.upgradeOneTitle')}
                  // R188（P3-8）：单行「升级」此前**零确认**⇒ 用户以为「像 npm update 那样无感」，不知道
                  // **设备上的常驻实例会被 git pull + 重启**（业务中断）。同页「升级所有」已有 Modal + 后果说明。
                  description={t('appDeploy.op.upgradeAllDesc')}
                  onConfirm={() => void handleUpgrade(r.id)}
                  okText={t('appDeploy.action.upgrade')} okButtonProps={{ danger: true }}
                  disabled={!canOperateRow(r) || actingId !== null}
                >
                  <Button size="small" icon={<ReloadOutlined />} loading={actingId === r.id} disabled={!canOperateRow(r) || actingId !== null}>{t('appDeploy.action.upgrade')}</Button>
                </Popconfirm>
              </span>
            </Tooltip>
          )}
          {(r.status === 'running' || r.status === 'deploying') && (
            <Popconfirm
              title={t('appDeploy.op.stopConfirm')}
              // R171（P2-4）：确认框必须写**后果**，而不是「确认停止？」——停的是什么、
              // 什么会被中断、怎么才能恢复（重新部署）。正文见 zh/en 的
              // appDeploy.op.stopConsequence（成对，禁硬编码）。
              description={<span style={{ fontSize: 12 }}>{t('appDeploy.op.stopConsequence')}</span>}
              onConfirm={() => void handleStop(r.id)}
              okText={t('appDeploy.action.stop')} okButtonProps={{ danger: true }}
              disabled={!canOperateRow(r) || actingId !== null}
            >
              <Tooltip title={canOperateRow(r) ? undefined : t('appDeploy.op.ownerOrAdminOnlyStop')}>
                <span>
                  <Button size="small" danger icon={<StopOutlined />} loading={actingId === r.id} disabled={!canOperateRow(r) || actingId !== null}>{t('appDeploy.action.stop')}</Button>
                </span>
              </Tooltip>
            </Popconfirm>
          )}
          {(r.status === 'stopped' || r.status === 'failed') && (
            <>
              <Tooltip
                title={
                  canOperateRow(r)
                    ? t('appDeploy.redeploy.reuseHint')
                    : t('appDeploy.op.ownerOrAdminOnlyDeploy')
                }
              >
                <span>
                  <Button
                    size="small"
                    type="primary"
                    icon={<RocketOutlined />}
                    onClick={() => { deployForm.setFieldValue('executorId', r.executorId); setDeployModalOpen(true); }}
                    disabled={!canOperateRow(r)}
                  >
                    {t('appDeploy.action.redeploy')}
                  </Button>
                </span>
              </Tooltip>
              {/* 用户报障：终态记录此前无任何删除出口，重试几次就叠几行。
                  仅终态行渲染（在途/运行中的行后端也会 409）。 */}
              <Popconfirm
                title={t('appDeploy.op.deleteConfirm')}
                description={t('appDeploy.op.deleteHint')}
                onConfirm={() => void handleDelete(r.id)}
                okText={t('appDeploy.action.delete')}
                okButtonProps={{ danger: true }}
                disabled={!canOperateRow(r) || actingId !== null}
              >
                <Tooltip title={canOperateRow(r) ? t('appDeploy.op.deleteHint') : t('appDeploy.op.ownerOrAdminOnlyDelete')}>
                  <span>
                    <Button size="small" danger icon={<DeleteOutlined />} loading={actingId === r.id} disabled={!canOperateRow(r) || actingId !== null}>
                      {t('appDeploy.action.delete')}
                    </Button>
                  </span>
                </Tooltip>
              </Popconfirm>
            </>
          )}
        </Space>
        );
      },
    },
  ];

  return (
    <div><SrAnnouncement testId="app-deploy-status-announcement">{statusAnnouncement}</SrAnnouncement>
      {/* UI-09 第三轮：标题行 + 操作行允许换行（flexWrap + gap）——375px 下
          「部署实例/计数徽标」与「刷新/升级所有/新建部署」放不下一行，窄屏
          操作行折到标题下方（对齐 PageHeader 的 flexWrap 惯例），桌面端不受影响。 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        <Space>
          <Text strong>{t('appDeploy.title')}</Text>
          {total > 0 && <DeploymentCountBadge running={deployments.filter((d) => d.status === 'running').length} total={total} />}
        </Space>
        {/* MOBILE-CARD-01：390 下「刷新/升级所有/新建部署/申请」四个按钮一行放不下——
            内层 Space 自身也要 wrap，否则父行换行后按钮仍会在 Space 内部溢出被裁切。 */}
        <Space wrap>
          <Button icon={<ReloadOutlined />} onClick={fetchAll}>{t('appDeploy.action.refresh')}</Button>
          {/* R2 §4.4：入口放宽为「存在可覆盖或可 opt-in 的行」——stopped-only 的
              应用也能从弹窗勾选「包含已停止」走升级；全在途/无部署行仍隐藏。 */}
          {deployments.some((d) => d.status === 'running' || d.status === 'stopped') && (
            <Tooltip title={isAdmin ? undefined : t('appDeploy.op.adminOnlyUpgrade')}>
              {/* P1-9：灰度策略需 Radio 选择，Popconfirm 装不下——改开策略 Modal */}
              <span>
                <Button
                  icon={<UpCircleOutlined />}
                  disabled={!isAdmin}
                  onClick={() => { setRolloutStrategy('full'); setRolloutIncludeStopped(false); setRolloutModalOpen(true); }}
                >
                  {t('appDeploy.action.upgradeAll')}
                </Button>
              </span>
            </Tooltip>
          )}
          <Tooltip title={canCreateDeploy ? undefined : t('appDeploy.op.bindExecutorOrContactAdmin')}>
            <span>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={openDeployModal}
                disabled={onlineExecutors.length === 0 || !canCreateDeploy}
              >
                {t('appDeploy.action.create')}
              </Button>
            </span>
          </Tooltip>
          {/* Round5 DF：申请他人设备——不受在线执行器/ADMIN 限制，可手填 id。 */}
          <Button icon={<SendOutlined />} onClick={openApplyModal}>
            {t('appDeploy.action.applyDeploy')}
          </Button>
        </Space>
      </div>

      {/* picker 读失败时「无可用执行器」是谎言（机器可能有，只是没拉到）——让位给下方错误态。
          首屏 loading 期间候选尚未取回：此时在线数恒为 0，不能把「还没读到」闪成「无可用执行器」，
          与下方骨架屏分支同口径（!loading 才呈现空态告警）。 */}
      {!loading && onlineExecutors.length === 0 && !pickerError && (
        <Alert
          type="warning"
          title={t('appDeploy.alert.noExecutorTitle')}
          description={t('appDeploy.alert.noExecutorDesc')}
          action={
            isAdmin ? (
              <InstallExecutorButton label={t('appDeploy.action.installExecutor')} />
            ) : (
              <Button icon={<PlusOutlined />} onClick={openBindModal}>
                {t('executor.ownerPicker.applyBinding')}
              </Button>
            )
          }
          style={{ marginBottom: 16 }}
        />
      )}

      {/* DEP-04: 审批待办提示（目标设备属主或管理员可审批；提交者本人不能自批） */}
      {pendingApprovalCount > 0 ? (
        <Alert
          type="warning"
          showIcon
          title={
            isAdmin
              ? pendingApprovalTotal !== null
                ? t('appDeploy.alert.pendingApprovalAdmin', { count: pendingAlertCount })
                : t('appDeploy.alert.pendingApprovalAdminPage', { count: pendingAlertCount })
              : t('appDeploy.alert.pendingApprovalOwner')
          }
          style={{ marginBottom: 16 }}
        />
      ) : null}

      {pickerError ? (
        <StateError
          error={pickerError}
          onRetry={() => void fetchAll()}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      {loadError ? (
        <StateError
          error={loadError}
          title={t('appDeploy.loadError')}
          onRetry={() => void fetchAll()}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      {/* UI-08：首屏（数据未达、未出错、加载中）以骨架替代空态/表格——此前首帧
          列表区无任何反馈（仅 Table 内建 spinner 或空白），与全站列表页骨架形态
          不一致。数据到达后（含 3s 轮询拍，后台拍不置 loading）不再进此分支，
          空态/错误态语义不变。 */}
      {loading && loadError === null && deployments.length === 0 ? (
        <PageSkeleton variant="table" rows={6} />
      ) : deployments.length === 0 && !loading && !loadError ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('appDeploy.empty')}
        >
          <Tooltip title={canCreateDeploy ? undefined : t('appDeploy.op.bindExecutorOrContactAdmin')}>
            <span>
              <Button
                type="primary"
                icon={<RocketOutlined />}
                onClick={openDeployModal}
                disabled={onlineExecutors.length === 0 || !canCreateDeploy}
              >
                {t('appDeploy.action.deployNow')}
              </Button>
            </span>
          </Tooltip>
        </Empty>
      ) : isMobile ? (
        <AppDeploymentsMobileList
          rows={deployments}
          columns={columns}
          loading={loading}
          page={page}
          pageSize={20}
          total={total}
          onPageChange={(p) => setPage(p)}
        />
      ) : (
        <Table
          rowKey="id"
          columns={columns}
          dataSource={deployments}
          loading={loading}
          size="small"
          scroll={{ x: 795 }}
          pagination={{ current: page, pageSize: 20, total, onChange: (p) => setPage(p), showTotal: (n: number) => t('appDeploy.count', { count: n }) }}
        />
      )}

      {/* 部署弹窗 */}
      <Modal
        title={applyMode ? t('appDeploy.modal.applyTitle') : t('appDeploy.modal.create')}
        open={deployModalOpen}
        onCancel={closeDeployModal}
        onOk={applyMode ? handleApply : handleDeploy}
        confirmLoading={deploying}
        okText={applyMode ? t('appDeploy.action.submitApply') : t('appDeploy.action.deployNow')}
        okButtonProps={{ icon: <RocketOutlined /> }}
        width={540}
      >
        <Alert
          type="info"
          icon={<ThunderboltOutlined />}
          showIcon
          title={applyMode ? t('appDeploy.alert.applyIntro') : t('appDeploy.modal.smartScheduling')}
          style={{ marginBottom: 16 }}
        />
        {applyMode && (
          <Alert
            type="warning"
            showIcon
            title={t('executor.ownerPicker.applyModeNotice')}
            style={{ marginBottom: 16 }}
          />
        )}
        {applyDone && (
          <Alert type="success" showIcon title={t('appDeploy.msg.applyPendingOwner')} style={{ marginBottom: 16 }} />
        )}

        <Form form={deployForm} layout="vertical">
          {/* P1-15：runMode 字段 + 模式说明抽到共享组件 DeployModeFields，
              与列表页快速部署复用同一份说明文案。 */}
          <DeployModeFields buttonStyle="solid" />
          <Form.Item
            name="executorId"
            label={t('appDeploy.field.selectExecutor')}
          >
            {/* antd 6.6：Select 的 dropdownRender 已废弃 → popupRender
                （签名同为 (menu) => ReactNode，行为不变） */}
            <Select
              placeholder={t('appDeploy.placeholder.autoExecutor')}
              allowClear
              showSearch
              /* 执行器随接入增长，纯下拉无法高效定位。选项 label 是
                 ExecutorCard（ReactNode），默认按 value 过滤匹配不到；
                 挂可搜索字符串字段（名称 + 地址，大小写不敏感）自写过滤。 */
              filterOption={(input, option) =>
                String(option?.searchText ?? '').toLowerCase().includes(input.toLowerCase())
              }
              popupRender={(menu) => (
                <>
                  {selectableExecutors.length > 0 && (
                    <div style={{ padding: '8px 12px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>{t('appDeploy.executor.availableHeader', { count: selectableExecutors.length })}</Text>
                    </div>
                  )}
                  {/* picker 超限的显式告警（复用执行器列表页的截断文案）：
                      搜索/候选只覆盖前 limit 台，必须让用户知道总数不止这些，
                      不许静默截断。 */}
                  {pickerTruncated && (
                    <div style={{ padding: '8px 12px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                      <Text type="warning" style={{ fontSize: 12 }}>
                        {t('execList.truncated', { total: pickerTruncated.total, limit: pickerTruncated.limit })}
                      </Text>
                    </div>
                  )}
                  {menu}
                </>
              )}
            >
              {selectableExecutors.map(e => (
                <Select.Option key={e.id} value={e.id} searchText={`${e.appName} ${e.address}`}>
                  <ExecutorCard executor={e} />
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          {applyMode && (
            <Form.Item
              name="executorIdManual"
              label={t('appDeploy.field.applyExecutorId')}
              extra={t('appDeploy.field.applyExecutorIdHint')}
            >
              <Input placeholder={t('appDeploy.placeholder.applyExecutorId')} allowClear />
            </Form.Item>
          )}
        </Form>

        {availableExecutors.length > 0 && (
          <div style={{ background: token.colorFillQuaternary, borderRadius: 8, padding: 12}}>
            <Text type="secondary" style={{ fontSize: 12}}>{t('appDeploy.executor.overview')}</Text>
            {availableExecutors.slice(0, 4).map(e => (
              <ExecutorCard key={e.id} executor={e} />
            ))}
            {availableExecutors.length > 4 && (
              <Text type="secondary" style={{ fontSize: 12 }}>{t('appDeploy.executor.more', { count: availableExecutors.length - 4 })}</Text>
            )}
          </div>
        )}
      </Modal>

      {/* executor-owner-picker：普通用户自助申请绑定无主设备 */}
      <Modal
        title={t('executor.ownerPicker.applyBindingTitle')}
        open={bindModalOpen}
        onCancel={() => setBindModalOpen(false)}
        onOk={() => void handleBindSubmit()}
        confirmLoading={bindSubmitting}
        okText={t('executor.ownerPicker.submit')}
        okButtonProps={{
          disabled:
            !bindTargetId ||
            !!bindableExecutors.find((e) => e.id === bindTargetId)?.pending,
        }}
        width={480}
      >
        <Alert
          type="info"
          showIcon
          title={t('executor.ownerPicker.applyBindingDesc')}
          style={{ marginBottom: 16 }}
        />
        {hasPendingBinding && (
          <Alert
            type="success"
            showIcon
            title={t('executor.ownerPicker.submitted')}
            style={{ marginBottom: 16 }}
          />
        )}
        <Form layout="vertical">
          <Form.Item label={t('executor.ownerPicker.selectDevice')} required>
            <Select
              showSearch
              placeholder={t('executor.ownerPicker.selectDevicePlaceholder')}
              value={bindTargetId}
              onChange={(v) => setBindTargetId(v)}
              filterOption={(input, option) =>
                String(option?.searchText ?? '').toLowerCase().includes(input.toLowerCase())
              }
            >
              {bindableExecutors.map((e) => (
                <Select.Option key={e.id} value={e.id} searchText={`${e.appName} ${e.address}`}>
                  {e.appName} ({e.address}){e.pending ? ` · ${t('executor.ownerPicker.pendingTag')}` : ''}
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item label={t('executor.ownerPicker.reason')}>
            <Input.TextArea
              rows={3}
              maxLength={500}
              value={bindReason}
              onChange={(e) => setBindReason(e.target.value)}
              placeholder={t('executor.ownerPicker.reasonPlaceholder')}
            />
          </Form.Item>
        </Form>
        {bindableExecutors.length === 0 && (
          <Text type="secondary">{t('executor.ownerPicker.noBindable')}</Text>
        )}
      </Modal>

      {/* DEP-04: 拒绝理由 Modal（reason 可选 ≤200，随审批留痕与审计落库）。
          Round14-B：本体外提（页面体量棘轮），写成功后由 onWritten 成对完成
          「刷本页 + 失效 /inbox 计数面」。 */}
      <RejectDeploymentModal
        target={rejectTarget}
        onClose={() => setRejectTarget(null)}
        onWritten={() => { invalidateInbox(); fetchAll(); }}
      />

      {/* P1-9：全部升级策略 Modal（全量 / 灰度 20%），外提至 pages/app-deployments/RolloutModal.tsx */}
      <RolloutModal
        open={rolloutModalOpen}
        upgradingAll={upgradingAll}
        rolloutStrategy={rolloutStrategy}
        onStrategyChange={setRolloutStrategy}
        rolloutIncludeStopped={rolloutIncludeStopped}
        onIncludeStoppedChange={setRolloutIncludeStopped}
        coverageStats={coverageStats}
        deployments={deployments}
        appEntrypoint={appEntrypoint}
        onConfirm={(strategy) => void handleUpgradeAll(strategy)}
        onCancel={() => setRolloutModalOpen(false)}
      />
    </div>
  );
}
