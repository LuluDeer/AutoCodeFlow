import { useState } from 'react';
import { Button } from 'antd';
import { useTranslation } from 'react-i18next';
import { auditApi } from '../../api/audit';
import { getErrMsg } from '../../utils/error';
import { confirmDanger } from '../../utils/confirmDanger';
import { message } from '../../utils/toast';

export interface ReinitApprovalButtonProps {
  sopId: string;
  cardHash: string;
  contentHash: string;
  onDone?: () => void | Promise<void>;
}

/** 400（contentHash 不符）时后端 detail 是唯一有用的信息，原样透出。 */
function responseDetail(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const obj = err as Record<string, unknown>;
  const response = obj['response'];
  const body =
    response && typeof response === 'object'
      ? (response as Record<string, unknown>)['data']
      : undefined;
  const detail =
    obj['detail'] ??
    (body && typeof body === 'object'
      ? (body as Record<string, unknown>)['detail']
      : undefined);
  if (typeof detail === 'string') return detail.trim() || null;
  if (Array.isArray(detail)) {
    const joined = detail
      .filter((x): x is string => typeof x === 'string' && !!x.trim())
      .join('; ');
    return joined || null;
  }
  return null;
}

/** 403 走专用提示，不把框架样板串（Forbidden resource）暴露给用户。 */
function isForbidden(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as Record<string, unknown>;
  // api/client.ts 的响应拦截器 reject 的是 `err.response?.data || err`：原始
  // error 的 .response 已剥掉，数字状态码改挂在 reject 值顶层的 `__status`
  // （与 utils/error.isNotFoundError 同一约定，见 client.ts 的 P1-3 注释）。
  // requestReleaseRetry 走的就是这个 client，所以真实 403 的形态是
  // `{ statusCode: 403, message: 'Forbidden resource', __status: 403 }`——
  // 若只读下方的 .response.status / .response.data.statusCode，分支恒 false，
  // 用户会看到框架样板串 'Forbidden resource'（正是本函数要挡的东西）。
  // 顶层 statusCode/errorCode 覆盖响应体即 reject 值的形态；旧 axios 原路径保留。
  if (obj['__status'] === 403 || obj['statusCode'] === 403) return true;
  if (String(obj['errorCode'] ?? '').toUpperCase() === 'FORBIDDEN') return true;
  const response = obj['response'];
  if (response && typeof response === 'object') {
    const meta = response as Record<string, unknown>;
    if (meta['status'] === 403) return true;
    const data = meta['data'];
    if (data && typeof data === 'object') {
      const body = data as Record<string, unknown>;
      if (body['statusCode'] === 403) return true;
      if (String(body['errorCode'] ?? '').toUpperCase() === 'FORBIDDEN') return true;
    }
  }
  return false;
}

/**
 * 审批发起失败审计行的管理员恢复入口（R92 跨角色闭环最后一跳）。
 *
 * 只负责「重新建单」：不 decide / consume / publish，仍需主管四眼批准。
 * success 后由 onDone 刷新审计列表。bump 不传——失败审计 detail 没有该字段。
 */
export default function ReinitApprovalButton({
  sopId,
  cardHash,
  contentHash,
  onDone,
}: ReinitApprovalButtonProps) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);

  const handleReinit = async (): Promise<void> => {
    if (loading) return;
    setLoading(true);
    try {
      await auditApi.requestReleaseRetry({ sopId, cardHash, contentHash });
      message.success(t('audit.reinitApproval.success'));
      await onDone?.();
    } catch (err: unknown) {
      if (isForbidden(err)) {
        message.error(t('audit.reinitApproval.noPermission'));
      } else {
        message.error(responseDetail(err) ?? getErrMsg(err, t('audit.reinitApproval.failed')));
      }
    } finally {
      setLoading(false);
    }
  };

  const askReinit = async (): Promise<void> => {
    const ok = await confirmDanger({
      title: t('audit.reinitApproval.confirm', { sopId }),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
      danger: false,
    });
    if (!ok) return;
    await handleReinit();
  };

  return (
    <Button
      type="primary"
      size="small"
      loading={loading}
      disabled={loading}
      data-testid="reinit-approval-button"
      onClick={() => void askReinit()}
    >
      {t('audit.reinitApproval.button')}
    </Button>
  );
}
