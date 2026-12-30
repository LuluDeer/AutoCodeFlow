import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Table,
  Button,
  Space,
  Typography,
  Tooltip,
  Alert,
  Empty,
  Form } from 'antd';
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
  RocketOutlined, ReloadOutlined, PlusOutlined,
  UpCircleOutlined, SendOutlined,
} from '@ant-design/icons';
import { deploymentsApi, AppDeployment } from '../api/applications';
import { executorsApi, ExecutorPickerItem, Executor, BindableExecutor } from '../api/executors';
import { useExecutorNames } from '../hooks/useExecutorNames';
import { useIsMobile } from '../hooks/useIsMobile';
// §8.3 工单 10：行 id 是阶段 3 的稳定身份（同址多行时「名字+地址」不再唯一）。
import { isStopNotDelivered } from '../utils/backend-contracts';
import { isFormValidationError, showApiError } from '../utils/error';
import { useInboxInvalidation } from '../api/queries';
// D-P1-2（设计审计 2026-09-22）：失败详情复制改走统一剪贴板封装（非安全上下文
// 降级 execCommand，并按返回值如实提示——此前 navigator.clipboard 静默 catch，
// 失败零反馈，排障者点了复制却粘出空串）。
import { useTranslation } from 'react-i18next';
import '../i18n';
import StateError from '../components/StateError';
// R64：部署下拉选项外提——那里的数字是**已占槽位（容量）**，不是「实际在跑」，
// 详见组件头部（本页在体量棘轮上限之上，改动必须净减）。
// UI-08：首屏数据未达时以骨架形态替代裸 spinner（见下方列表分支）
import PageSkeleton from '../components/PageSkeleton';
import { useAuthStore } from '../store/auth';
import { DeployDeploymentModal, BindExecutorModal } from './app-deployments/DeploymentModals';
import { buildDeploymentColumns } from './app-deployments/deploymentColumns';
import { computeRolloutCoverage, runUpgradeAll } from './app-deployments/upgradeAllFlow';
import { STATUS_CONFIG, APPROVAL_CONFIG } from './app-deployments/deploymentCellParts';

const { Text } = Typography;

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
  const coverageStats = useMemo(() => computeRolloutCoverage(deployments), [deployments]);

  const handleUpgradeAll = (strategy: 'full' | 'canary') =>
    runUpgradeAll(
      { t, applicationId, coverageStats, rolloutIncludeStopped, setUpgradingAll, scheduleDelayedRefresh, setRolloutModalOpen },
      strategy,
    );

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

  const columns: ColumnsType<AppDeployment> = buildDeploymentColumns({
    t, statusConfig, approvalConfig, nameOf, isAdmin, me, ownedExecutorIds, actingId,
    setRejectTarget, handleApprove, handleCancel, handleUpgrade, handleStop, handleDelete,
    deployForm, setDeployModalOpen, canOperateRow,
  });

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

      {/* 部署弹窗（外提至 app-deployments/DeploymentModals.tsx，页面体量棘轮） */}
      <DeployDeploymentModal
        open={deployModalOpen}
        applyMode={applyMode}
        applyDone={applyDone}
        confirmLoading={deploying}
        form={deployForm}
        selectableExecutors={selectableExecutors}
        availableExecutors={availableExecutors}
        pickerTruncated={pickerTruncated}
        onCancel={closeDeployModal}
        onOk={applyMode ? handleApply : handleDeploy}
      />

      {/* executor-owner-picker：普通用户自助申请绑定无主设备（外提至 DeploymentModals.tsx） */}
      <BindExecutorModal
        open={bindModalOpen}
        confirmLoading={bindSubmitting}
        bindTargetId={bindTargetId}
        bindableExecutors={bindableExecutors}
        bindReason={bindReason}
        hasPendingBinding={hasPendingBinding}
        onCancel={() => setBindModalOpen(false)}
        onOk={() => void handleBindSubmit()}
        onTargetChange={setBindTargetId}
        onReasonChange={setBindReason}
      />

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
