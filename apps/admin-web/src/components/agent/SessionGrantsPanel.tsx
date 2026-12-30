/**
 * R296 / R298 · 审批 tab 内「本会话生效的免审授权」面板（自取数 + 撤销入口）。
 *
 * ## 背景
 * 批准时选 `scope=session` 会派生 `aprs-` 行，但审批列表刻意隐藏这些派生行，
 * 操作者看不到本会话有哪些免审在生效。后端 `GET /agent/sessions/:id/grants`
 * 返回当前生效授权（按 expiresAt 升序、上限 100）。
 *
 * R298：每行提供「撤销」入口。撤销只回收「下一次同参免审」的准入，
 * **不影响正在执行的调用**；409（对方已撤 / 单据已变）如实跟进并 reload，
 * 不当成错误重试。
 *
 * R299：「策略状态」列如实渲染当前策略下的可用性：current / stale / unknown。
 * 旧后端响应没有 `policyState` 字段时回落 unknown（不当成 current，也不当成 stale）；
 * `usable` 仅作辅助，不替代 `policyState` 判分支。撤销按钮不受策略状态影响——
 * stale / unknown 行仍可撤销（回收失效授权是合理的），只是不显示成「可用」。
 *
 * ## 口径约束
 * · 失败 / 方法缺失都落到面板自身的失败态 + 重试，**不抛到渲染层**，也不阻塞审批表；
 * · 卸载后不 setState：effect 用 AbortController，在途请求 abort 后不再落状态；
 * · 时间格式化复用 `utils/timeFormat` 的 `formatDateTime`，不裸调 toLocaleString。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { Button, Input, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { agentApi, type AgentSessionGrant } from '../../api/agent';
import { formatDateTime } from '../../utils/timeFormat';
import { showApiError } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';
import { message } from '../../utils/toast';

const { Text, Paragraph } = Typography;

interface SessionGrantsPanelProps {
  sessionId: string;
  /**
   * R301 · 审批处置后由页面传入的刷新信号（页面实际传 **pending 审批单计数**）。
   *
   * 为什么不是 `approvals.length`：后端 `listForSession` 的 where 只有
   * `{ sessionId, scope:'once' }`，不按 status 过滤——一张 pending 单被 grant/deny
   * 后仍在数组里，只是 status 变了，长度恒定 ⇒ 用它当信号不会触发重拉。
   *
   * 变化只重拉列表；**不把面板打回 loading**——在途请求 abort 后，旧表格保留到新数据回来。
   */
  refreshToken?: number;
  /**
   * R308 · 撤销动作已改变历史事实源时的通知（页面据此 bump 撤销历史面板的 refreshToken）。
   *
   * 调用时机（与「撤销是否真的发生」对齐，不谎报）：
   * · 单行撤销：HTTP 成功，或 409（对方已撤——历史同样多了一条，必须同步）；
   * · 批量撤销：HTTP 成功（`revokedCount` 为 0 也算，因为 skipped 可能已产生撤销行）；
   * · 其它失败（非 409 / 抛错）：不调用——历史没变，不制造无谓重拉。
   * 回调是**通知**：同步调用、不 await、不参与 toast / 本面板重拉逻辑；异常被吞掉，
   * 不允许它把撤销流程打成失败。
   */
  onRevocationChanged?: () => void;
}

type GrantsState =
  | { status: 'loading' }
  | { status: 'ready'; grants: AgentSessionGrant[] }
  | { status: 'error' };

/** 参数摘要短码：取前 8 位 + `…`；`null` / 空串回落占位符。 */
function digestShort(digest: string | null): string {
  if (!digest) return '—';
  return `${digest.slice(0, 8)}…`;
}

/**
 * R301 展示层排序权重：`stale` 排最前——策略已变，这些授权最需要撤销 / 重新审批，
 * 不该埋在列表底部；`unknown` 次之（无法判断可用性，需人工看）；`current` 垫底。
 */
const POLICY_RANK: Record<'stale' | 'unknown' | 'current', number> = { stale: 0, unknown: 1, current: 2 };

function policyRank(grant: AgentSessionGrant): number {
  const state = grant.policyState ?? 'unknown';
  return POLICY_RANK[state] ?? POLICY_RANK.unknown;
}

/**
 * R307：撤销确认框内的可选原因输入（仅用于审计留痕）。
 *
 * `Modal.confirm` 的 content 挂载在命令式独立渲染树里：面板闭包捕获的 state 快照
 * 在弹窗打开时即定型，onOk 读不到后续键入值 ⇒ 受控 state 收在本子组件内，当前值
 * 同步写进 `reasonRef.current`，由面板 onOk 回读（trim 后空串视为未填）。
 */
function RevokeReasonField({ reasonRef }: { reasonRef: MutableRefObject<string> }) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  return (
    <div style={{ marginTop: 8 }}>
      <Text type="secondary">{t('agents.grants.revokeReasonLabel')}</Text>
      <Input.TextArea
        style={{ marginTop: 4 }}
        maxLength={200}
        showCount
        rows={2}
        aria-label={t('agents.grants.revokeReasonAria')}
        placeholder={t('agents.grants.revokeReasonPlaceholder')}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          reasonRef.current = e.target.value;
        }}
      />
      <Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
        {t('agents.grants.revokeReasonHint')}
      </Text>
    </div>
  );
}

export default function SessionGrantsPanel({
  sessionId,
  refreshToken,
  onRevocationChanged,
}: SessionGrantsPanelProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<GrantsState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      // 容错：测试替身常只 mock 页面用到的方法；方法缺失时降级为失败态，不让页面崩掉。
      const fn = agentApi.listSessionGrants;
      if (typeof fn !== 'function') throw new Error('listSessionGrants unavailable');
      const rows = await fn(sessionId);
      if (signal?.aborted) return;
      const grants = Array.isArray(rows) ? rows : [];
      setState({ status: 'ready', grants });
    } catch {
      if (signal?.aborted) return;
      // 不伪装成「没有授权」：失败态如实呈现，交操作者重试。
      setState({ status: 'error' });
    }
  }, [sessionId]);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
    // refreshToken 变化即重拉（审批处置后的自动刷新信号）；effect 重跑时 abort 上一次在途请求。
  }, [load, reloadToken, refreshToken]);

  /** 撤销在途的行键（防重入：在途期间该行按钮 loading + disabled）。 */
  const [revokingKey, setRevokingKey] = useState<string | null>(null);

  /** R303：批量撤销在途标记（防重入：在途期间批量按钮 loading + disabled）。 */
  const [revokingStale, setRevokingStale] = useState(false);

  /** R307：单行撤销原因输入值（命令式 Modal 独立渲染树，用 ref 把当前值回写给 onOk）。 */
  const revokeReasonRef = useRef<string>('');
  /** R307：批量撤销原因输入值（独立 ref，不与单行串味）。 */
  const revokeStaleReasonRef = useRef<string>('');

  /**
   * R308：通知页面「撤销已发生」。同步、不阻塞、异常吞掉——通知失败不能让撤销
   * 变失败，也不能打断本面板的 toast / 重拉。
   */
  const notifyRevocationChanged = (): void => {
    try {
      onRevocationChanged?.();
    } catch {
      // 页面侧通知异常与本面板无关：静默忽略，撤销结果照旧呈现。
    }
  };

  const handleRevoke = async (grant: AgentSessionGrant, reason?: string): Promise<void> => {
    if (revokingKey) return;
    // 方法缺失防御：测试替身常只 mock 面板读到的方法；不抛到渲染层，走失败提示。
    const fn = agentApi.revokeSessionGrant;
    if (typeof fn !== 'function') {
      message.error(t('agents.grants.revokeFailed'));
      return;
    }
    setRevokingKey(grant.approvalKey);
    try {
      await fn(sessionId, grant.approvalKey, reason);
      message.success(t('agents.grants.revokeOk', { tool: grant.toolName }));
      setReloadToken((n) => n + 1);
      // R308：撤销已落库 ⇒ 通知页面刷新撤销历史面板（历史事实源已变）。
      notifyRevocationChanged();
    } catch (err: unknown) {
      // 409 不能只看状态码：AGENT_APPROVAL_ALREADY_DECIDED 才是「对方已撤」；
      // SESSION_MISMATCH 等其它 409 是不同业务失败。无 errorCode 的旧响应按
      // 历史口径兼容，仍视为良性 409。
      const error = err as { __status?: unknown; errorCode?: unknown } | null;
      const status = error?.__status;
      const errorCode = error?.errorCode;
      const isAlreadyDecided =
        errorCode === undefined
          ? status === 409
          : errorCode === 'AGENT_APPROVAL_ALREADY_DECIDED';
      if (isAlreadyDecided) {
        message.warning(t('agents.grants.revokeAlready'));
        setReloadToken((n) => n + 1);
        // R308：他人已撤也是一条历史事实，历史面板同样需要同步。
        notifyRevocationChanged();
      } else {
        // 其它失败：有码走统一本地化链路；无码保留旧的通用失败文案，两者都不
        // 重拉、不通知历史，表格与按钮留着以便重试。
        if (errorCode !== undefined) {
          showApiError(err, t('agents.grants.revokeFailed'));
        } else {
          message.error(t('agents.grants.revokeFailed'));
        }
      }
    } finally {
      setRevokingKey(null);
    }
  };

  const askRevoke = (grant: AgentSessionGrant): void => {
    revokeReasonRef.current = '';
    void confirmDanger({
      title: t('agents.grants.revokeTitle'),
      content: (
        <div>
          <div>{t('agents.grants.revokeConfirm')}</div>
          <RevokeReasonField reasonRef={revokeReasonRef} />
        </div>
      ),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
    }).then((ok) => {
      if (ok) void handleRevoke(grant, revokeReasonRef.current.trim() || undefined);
    });
  };

  const handleRevokeStale = async (reason?: string): Promise<void> => {
    if (revokingStale) return;
    const fn = agentApi.revokeStaleSessionGrants;
    if (typeof fn !== 'function') {
      message.error(t('agents.grants.revokeStaleFailed'));
      return;
    }
    setRevokingStale(true);
    try {
      const res = await fn(sessionId, reason);
      // R308：HTTP 成功即通知（`revokedCount=0` 也算——调用成功本身就是一次收口尝试，
      // 历史面板按事实源重拉才不会停留在旧视图）。抛错走 catch，不通知。
      notifyRevocationChanged();
      const revoked = res.revokedCount ?? 0;
      const skipped = res.skippedCount ?? 0;
      message.success(t('agents.grants.revokeStaleResult', { revoked, skipped }));
      if (skipped > 0) {
        message.info(t('agents.grants.revokeStaleSkippedHint', { skipped }));
      }
      if (res.auditRecorded === false) {
        // 撤销已生效，只是审计未完整落库：warning 提示，不回滚、不谎报成功落账。
        message.warning(t('agents.grants.revokeStaleAuditWarning'));
      }
      if (res.truncated === true) {
        // 达到有界扫描上限：本次只收口了部分行，仍有未检查授权；提示再次批量撤销。
        message.warning(t('agents.grants.revokeStaleTruncatedHint'));
      }
    } catch {
      // 503（策略快照不可用）/ 404（会话不存在）/ 其它失败：如实报错，不谎报成功。
      message.error(t('agents.grants.revokeStaleFailed'));
    } finally {
      setRevokingStale(false);
      // 无论成败都重拉列表：并发收口 / TTL 变化可能已让本地面板过期。
      setReloadToken((n) => n + 1);
    }
  };

  const askRevokeStale = (): void => {
    revokeStaleReasonRef.current = '';
    void confirmDanger({
      title: t('agents.grants.revokeStaleConfirmTitle'),
      content: (
        <div>
          <div>{t('agents.grants.revokeStaleConfirmBody')}</div>
          <RevokeReasonField reasonRef={revokeStaleReasonRef} />
        </div>
      ),
      confirmText: t('agents.grants.revokeStaleOk'),
      cancelText: t('common.cancel'),
    }).then((ok) => {
      if (ok) void handleRevokeStale(revokeStaleReasonRef.current.trim() || undefined);
    });
  };

  // R303 · 批量入口计数：只数策略已变更（stale）的行；unknown / current 不计入。
  const staleCount = useMemo(
    () => state.status !== 'ready'
      ? 0
      : state.grants.filter((g) => (g.policyState ?? 'unknown') === 'stale').length,
    [state],
  );

  // R301 · 展示层稳定排序：stale → unknown → current；同状态内按 expiresAt 升序，null 视为最后。
  // 只影响渲染：不写回 state，也不改后端返回顺序契约（后端仍是 expiresAt ASC）。
  const sortedGrants = useMemo(() => {
    if (state.status !== 'ready') return [];
    return [...state.grants].sort((a, b) => {
      const byRank = policyRank(a) - policyRank(b);
      if (byRank !== 0) return byRank;
      const ea = a.expiresAt === null ? Number.POSITIVE_INFINITY : Date.parse(a.expiresAt);
      const eb = b.expiresAt === null ? Number.POSITIVE_INFINITY : Date.parse(b.expiresAt);
      // sort 稳定：同状态、同到期时间（含 null）保持原相对顺序。
      return ea - eb;
    });
  }, [state]);

  if (state.status === 'loading') {
    return <Paragraph><Text type="secondary">{t('agents.grants.loading')}</Text></Paragraph>;
  }

  if (state.status === 'error') {
    return (
      <Space size={8} wrap>
        <Text type="danger">{t('agents.grants.loadFailed')}</Text>
        <Button size="small" onClick={() => setReloadToken((n) => n + 1)}>
          {t('agents.grants.retry')}
        </Button>
      </Space>
    );
  }

  if (state.grants.length === 0) {
    return <Paragraph><Text type="secondary">{t('agents.grants.empty')}</Text></Paragraph>;
  }

  return (
    <div style={{ marginBottom: 12 }}>
      <Typography.Title level={5}>{t('agents.grants.title')}</Typography.Title>
      <Paragraph>
        <Text type="secondary">{t('agents.grants.hint')}</Text>
      </Paragraph>
      {staleCount > 0 && (
        <Space size={8} style={{ marginBottom: 8 }}>
          <Button
            danger
            loading={revokingStale}
            disabled={revokingStale}
            onClick={askRevokeStale}
          >
            {t('agents.grants.revokeStaleButton', { count: staleCount })}
          </Button>
        </Space>
      )}
      <Table<AgentSessionGrant>
        rowKey="approvalKey"
        size="small"
        pagination={false}
        dataSource={sortedGrants}
        // R306：390px 抽屉里 6 列（工具/摘要/批准人/到期/策略/操作）会把工具名
        // 压成逐字竖排——交给横向滚动，列宽按内容估 880（对齐本页审批表 scroll.x 先例）。
        scroll={{ x: 880 }}
        columns={[
          {
            title: t('agents.grants.col.tool'),
            dataIndex: 'toolName',
            render: (toolName: string) => <Text code>{toolName}</Text>,
          },
          {
            title: t('agents.grants.col.digest'),
            dataIndex: 'argsDigest',
            render: (digest: string | null) => digestShort(digest),
          },
          {
            title: t('agents.grants.col.decidedBy'),
            dataIndex: 'decidedBy',
            render: (decidedBy: string | null) => decidedBy ?? '—',
          },
          {
            title: t('agents.grants.col.expiresAt'),
            dataIndex: 'expiresAt',
            render: (expiresAt: string | null) => formatDateTime(expiresAt),
          },
          {
            title: t('agents.grants.col.policyState'),
            key: 'policyState',
            width: 150,
            render: (_, grant: AgentSessionGrant) => {
              // 旧后端响应无该字段时回落 unknown：既不当成 current，也不当成 stale；
              // usable 仅作辅助说明，不替代 policyState 判分支。
              const state = grant.policyState ?? 'unknown';
              if (state === 'current') {
                return <Tag color="green">{t('agents.grants.policy.current')}</Tag>;
              }
              if (state === 'stale') {
                return (
                  <Tooltip title={t('agents.grants.policy.staleHint')}>
                    <Tag color="orange">{t('agents.grants.policy.stale')}</Tag>
                  </Tooltip>
                );
              }
              return <Tag>{t('agents.grants.policy.unknown')}</Tag>;
            },
          },
          {
            title: t('agents.grants.col.actions'),
            key: 'actions',
            width: 110,
            render: (_, grant: AgentSessionGrant) => (
              <Button
                size="small"
                danger
                loading={revokingKey === grant.approvalKey}
                disabled={revokingKey !== null}
                onClick={() => askRevoke(grant)}
              >
                {t('agents.grants.revoke')}
              </Button>
            ),
          },
        ]}
      />
    </div>
  );
}
