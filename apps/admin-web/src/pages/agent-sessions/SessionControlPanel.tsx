/**
 * 会话控制：取消（cancel）+ 续发（steer）。
 *
 * 端点与语义（admin-api，ADMIN-only）：
 *   · POST /agent/sessions/:id/cancel —— 条件写把非终态会话置 aborted；终态会话
 *     不覆盖既有结论，响应 aborted=false（200）。因此**不能**只看 HTTP 成功就
 *     报「已取消」：aborted=false 必须如实提示「已是终态、状态未改变」。
 *   · POST /agent/sessions/:id/steer —— 仅 waiting_input 可入队；其它状态服务端
 *     200 回 `{ok:false,reason}`（不是异常）。前端只在 waiting_input 开放输入，
 *     并对 ok=false / parked=false 如实提示。
 *
 * 所有写动作：同步 ref 闸 + 按钮 loading/disabled（防同一拍连点发两次）；
 * 失败留在原地、保留输入与当前详情（不乐观改状态）；成功后由 onRefresh 重读
 * 详情与列表（服务端才是状态唯一事实源）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { agentApi, type AgentSession } from '../../api/agent';
import { agentStatusLabel } from '../../utils/agent-label';
import { showApiError } from '../../utils/error';
import { Modal as confirmModal } from '../../utils/modal';
import { message } from '../../utils/toast';
import SessionAssignModal from './SessionAssignModal';
import { readAssignedToUserId } from './sessionAssign';

const { Text } = Typography;

/** 与后端 TERMINAL_STATUSES 逐字一致：终态不可再取消（aborted 恒 false）。 */
const TERMINAL_STATUSES: readonly string[] = [
  'succeeded',
  'failed',
  'aborted',
  'budget_exceeded',
];

export interface SessionControlPanelProps {
  session: AgentSession;
  /** 详情已权威读完（loading 期间的列表快照不驱动写动作）。 */
  ready: boolean;
  /** 写动作成功/状态已变后重读详情与列表。 */
  onRefresh: (sessionId: string) => Promise<void> | void;
}

export default function SessionControlPanel({ session, ready, onRefresh }: SessionControlPanelProps) {
  const { t } = useTranslation();
  const [cancelling, setCancelling] = useState(false);
  const [steering, setSteering] = useState(false);
  const [steerText, setSteerText] = useState('');
  const [assignOpen, setAssignOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const steerRef = useRef(false);

  // 切换会话时丢弃上一会话的草稿与错误，避免误发给新会话。
  useEffect(() => {
    setSteerText('');
    setAssignOpen(false);
    setError(null);
  }, [session.id]);

  const assignedToUserId = readAssignedToUserId(session);

  const terminal = TERMINAL_STATUSES.includes(session.status);
  const waiting = session.status === 'waiting_input';
  const canSteer = ready && waiting;
  const trimmed = steerText.trim();
  const steerDisabled = !canSteer || steering || trimmed.length === 0;

  const doCancel = useCallback(async (): Promise<void> => {
    if (cancelRef.current || terminal || !ready) return;
    cancelRef.current = true;
    setCancelling(true);
    setError(null);
    try {
      const res = await agentApi.cancelSession(session.id);
      if (res.aborted) {
        message.success(t('agents.control.cancelOk'));
      } else {
        // 幂等二次调用 / 并发终态赢家：会话本来已是终态，状态未被本次改变。
        message.warning(t('agents.control.cancelNoop', {
          status: agentStatusLabel(res.status, t),
        }));
      }
      await onRefresh(session.id);
    } catch (err: unknown) {
      const text = t('agents.control.cancelFailed');
      setError(text);
      showApiError(err, text);
    } finally {
      cancelRef.current = false;
      setCancelling(false);
    }
  }, [session.id, terminal, ready, onRefresh, t]);

  const confirmCancel = useCallback(() => {
    if (cancelRef.current || terminal || !ready) return;
    confirmModal.confirm({
      title: t('agents.control.cancelConfirmTitle'),
      content: t('agents.control.cancelConfirmBody'),
      okText: t('agents.control.cancelConfirmOk'),
      cancelText: t('agents.control.cancelConfirmCancel'),
      okButtonProps: { danger: true },
      onOk: () => doCancel(),
    });
  }, [doCancel, terminal, ready, t]);

  const doSteer = useCallback(async (): Promise<void> => {
    if (steerRef.current || !canSteer) return;
    const content = steerText.trim();
    if (!content) return;
    steerRef.current = true;
    setSteering(true);
    setError(null);
    try {
      const res = await agentApi.steerSession(session.id, content);
      if (res.ok && res.parked) {
        message.success(t('agents.control.steerOk'));
        setSteerText('');
        await onRefresh(session.id);
      } else {
        // ok=false（状态已变，服务端 reason 可展示）或 parked=false（未真正入队）：
        // 都是「没入队」，不能报成功；保留输入让用户刷新后重试。
        const text = res.ok
          ? t('agents.control.steerNotParked')
          : (res.reason ?? t('agents.control.steerRejected'));
        setError(text);
        message.warning(text);
        await onRefresh(session.id);
      }
    } catch (err: unknown) {
      const text = t('agents.control.steerFailed');
      setError(text);
      showApiError(err, text);
    } finally {
      steerRef.current = false;
      setSteering(false);
    }
  }, [canSteer, steerText, session.id, onRefresh, t]);

  return (
    <section
      aria-label={t('agents.control.title')}
      data-testid="agent-session-control"
      style={{ marginBottom: 12 }}
    >
      <Text strong style={{ display: 'block', marginBottom: 6 }}>{t('agents.control.title')}</Text>
      <Space size={8} wrap>
        <Button
          danger
          size="small"
          data-testid="agent-session-cancel"
          disabled={terminal || !ready || cancelling}
          loading={cancelling}
          title={terminal ? t('agents.control.cancelTerminal') : undefined}
          onClick={confirmCancel}
        >
          {t('agents.control.cancel')}
        </Button>
        <Button
          size="small"
          data-testid="agent-session-assign"
          disabled={!ready}
          onClick={() => setAssignOpen(true)}
        >
          {assignedToUserId !== null
            ? t('agents.assign.changeButton')
            : t('agents.assign.button')}
        </Button>
        {assignedToUserId !== null && (
          <Tag color="cyan" data-testid="agent-session-assignee-badge">
            {t('agents.assign.badge', {
              userId: assignedToUserId,
            })}
          </Tag>
        )}
        <Text type="secondary" style={{ fontSize: 12 }}>
          {terminal ? t('agents.control.cancelTerminal') : t('agents.control.cancelHint')}
        </Text>
      </Space>
      <SessionAssignModal
        open={assignOpen}
        session={session}
        onClose={() => setAssignOpen(false)}
        onAssigned={onRefresh}
      />
      <div style={{ marginTop: 8 }}>
        <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
          {t('agents.control.steerLabel')}
        </Text>
        <Input.TextArea
          data-testid="agent-session-steer-input"
          aria-label={t('agents.control.steerLabel')}
          value={steerText}
          onChange={(e) => setSteerText(e.target.value)}
          placeholder={waiting
            ? t('agents.control.steerPlaceholder')
            : t('agents.control.steerDisabled', { status: agentStatusLabel(session.status, t) })}
          disabled={!canSteer || steering}
          maxLength={4000}
          showCount
          autoSize={{ minRows: 2, maxRows: 5 }}
        />
        <Space size={8} wrap style={{ marginTop: 4 }}>
          <Button
            size="small"
            type="primary"
            data-testid="agent-session-steer-submit"
            disabled={steerDisabled}
            loading={steering}
            onClick={() => void doSteer()}
          >
            {t('agents.control.steerSubmit')}
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {waiting
              ? t('agents.control.steerHint')
              : t('agents.control.steerDisabled', { status: agentStatusLabel(session.status, t) })}
          </Text>
        </Space>
      </div>
      {error && (
        <div
          role="alert"
          data-testid="agent-session-control-error"
          style={{ marginTop: 8, color: '#ff4d4f' }}
        >
          {error}
        </div>
      )}
    </section>
  );
}
