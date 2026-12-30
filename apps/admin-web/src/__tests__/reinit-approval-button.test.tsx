/**
 * 审批发起失败 → 管理员重新发起审批（R92 跨角色闭环最后一跳）。
 *
 * 组件级第 2 级：按钮渲染闸门、点击参数（bump 不传）、成功/400/403 toast、
 * loading 防重、onDone 刷新，以及审计详情 Footer 的 action + detail 判据。
 * HTTP 边界由 vi.mock 拦在 api/audit 层（内存替身，不触网、不落库）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  act,
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from '@testing-library/react';

import ReinitApprovalButton from '../components/audit/ReinitApprovalButton';
import AuditDetailFooter from '../components/audit/AuditDetailFooter';
import { auditApi } from '../api/audit';
import { Modal as confirmModal } from '../utils/modal';
import { message } from '../utils/toast';

vi.mock('../api/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/audit')>()),
  auditApi: { retryRelease: vi.fn(), requestReleaseRetry: vi.fn() },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const mockedAudit = vi.mocked(auditApi, true);
const mockedMessage = vi.mocked(message, true);

const SOP_ID = 'sop-e2e-reinit-0001';
const CARD_HASH = 'cardhash-e2e-reinit-0001';
const CONTENT_HASH = 'contenthash-e2e-reinit-0001';
const SUCCESS_TEXT = '审批已重新发起，主管可在收件箱看到发布审批卡';
const HASH_MISMATCH = 'contentHash 与服务端从 draft 重算的结果不一致（内容已变更或入参被篡改）';

const button = () =>
  screen.queryByTestId('reinit-approval-button') as HTMLButtonElement | null;

function renderButton(onDone: () => void = vi.fn()) {
  return render(
    <ReinitApprovalButton
      sopId={SOP_ID}
      cardHash={CARD_HASH}
      contentHash={CONTENT_HASH}
      onDone={onDone}
    />,
  );
}

/** 按钮先弹确认；直接驱动 onOk/onCancel 避免依赖 antd 静态弹层的 DOM 时序。 */
async function openConfirm() {
  const spy = vi.spyOn(confirmModal, 'confirm');
  fireEvent.click(button()!);
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  return spy;
}

async function clickConfirmed() {
  const spy = await openConfirm();
  await act(async () => {
    await spy.mock.calls[0][0].onOk?.();
  });
}

beforeEach(() => {
  mockedAudit.requestReleaseRetry.mockReset().mockResolvedValue({
    approvalKey: 'apr-e2e-reinit-0001',
    sessionId: 'session-e2e-reinit-0001',
    retried: true,
  } as never);
  mockedMessage.success.mockReset();
  mockedMessage.error.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ReinitApprovalButton 点击路径', () => {
  it('① 渲染 data-testid 契约按钮', () => {
    renderButton();
    expect(button()).toBeTruthy();
    expect(button()!.getAttribute('data-testid')).toBe('reinit-approval-button');
    expect(button()!.textContent).toContain('重新发起审批');
  });

  it('② 取消确认不发请求；确认 ⇒ requestReleaseRetry({sopId, cardHash, contentHash})，不传 bump', async () => {
    renderButton();
    const spy = await openConfirm();
    expect(String(spy.mock.calls[0][0].title)).toMatch(/audit\.reinitApproval\.confirm|确认重新发起/);
    spy.mock.calls[0][0].onCancel?.();
    expect(mockedAudit.requestReleaseRetry).not.toHaveBeenCalled();

    // 真实弹窗只 settle 一次；再次点击是新的 confirm 实例（confirmDanger 单次 settle 契约）。
    fireEvent.click(button()!);
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    await act(async () => {
      await spy.mock.calls[1][0].onOk?.();
    });
    await waitFor(() => {
      expect(mockedAudit.requestReleaseRetry).toHaveBeenCalledTimes(1);
    });
    expect(mockedAudit.requestReleaseRetry).toHaveBeenCalledWith({
      sopId: SOP_ID,
      cardHash: CARD_HASH,
      contentHash: CONTENT_HASH,
    });
    expect(mockedAudit.requestReleaseRetry.mock.calls[0][0]).not.toHaveProperty('bump');
  });

  it('③ 成功 ⇒ success 文案 + onDone 刷新，不弹 error', async () => {
    const onDone = vi.fn();
    renderButton(onDone);
    await clickConfirmed();
    await waitFor(() => {
      expect(mockedMessage.success).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledTimes(1);
    });
    expect(mockedMessage.success).toHaveBeenCalledWith(SUCCESS_TEXT);
    expect(mockedMessage.error).not.toHaveBeenCalled();
  });

  it('④ 400（contentHash 不符）⇒ 显示后端 detail，不误报成功、不刷新', async () => {
    const onDone = vi.fn();
    mockedAudit.requestReleaseRetry.mockRejectedValue({
      response: { status: 400, data: { detail: HASH_MISMATCH } },
    });
    renderButton(onDone);
    await clickConfirmed();
    await waitFor(() => expect(mockedMessage.error).toHaveBeenCalledTimes(1));
    expect(mockedMessage.error).toHaveBeenCalledWith(HASH_MISMATCH);
    expect(mockedMessage.success).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('⑤ 403 ⇒ 显示无权限提示，不暴露框架样板串', async () => {
    const onDone = vi.fn();
    mockedAudit.requestReleaseRetry.mockRejectedValue({
      response: { status: 403, data: { message: 'Forbidden resource' } },
    });
    renderButton(onDone);
    await clickConfirmed();
    await waitFor(() => expect(mockedMessage.error).toHaveBeenCalledTimes(1));
    expect(mockedMessage.error).toHaveBeenCalledWith(expect.stringContaining('无权限'));
    expect(mockedMessage.success).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('⑤b 反证：client 拦截器真实 reject 形态（.response 已剥、挂 __status）也走 403 专用提示', async () => {
    const onDone = vi.fn();
    // api/client.ts 的响应拦截器 reject 的是 `err.response?.data || err`——
    // 原始 error 的 .response 已剥掉，并在该对象上挂数字型 `__status`。
    // ⑤ 只覆盖了「直接传 axios 原始 error」的形态；这里补真实路径的反证：
    // 若 isForbidden 只读 response.status / response.data.statusCode，
    // 本用例会退化成 getErrMsg 透传 'Forbidden resource'（正是组件注释要挡的框架样板串）。
    mockedAudit.requestReleaseRetry.mockRejectedValue({
      statusCode: 403,
      message: 'Forbidden resource',
      error: 'Forbidden',
      __status: 403,
      __toastedByClient: true,
    });
    renderButton(onDone);
    await clickConfirmed();
    await waitFor(() => expect(mockedMessage.error).toHaveBeenCalledTimes(1));
    expect(mockedMessage.error).toHaveBeenCalledWith(expect.stringContaining('无权限'));
    expect(mockedMessage.error).not.toHaveBeenCalledWith(
      expect.stringContaining('Forbidden resource'),
    );
    expect(mockedMessage.success).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('⑥ loading 中按钮禁用，重复点击不再发第二个请求', async () => {
    let resolve!: (value: unknown) => void;
    mockedAudit.requestReleaseRetry.mockImplementation(
      () => new Promise((r) => { resolve = r; }) as never,
    );
    const onDone = vi.fn();
    renderButton(onDone);
    const spy = await openConfirm();
    void spy.mock.calls[0][0].onOk?.();
    await waitFor(() => {
      expect(mockedAudit.requestReleaseRetry).toHaveBeenCalledTimes(1);
      expect(button()!.disabled).toBe(true);
    });
    fireEvent.click(button()!);
    await waitFor(() => expect(confirmModal.confirm).toHaveBeenCalledTimes(1));
    expect(mockedAudit.requestReleaseRetry).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();

    await act(async () => {
      resolve({ approvalKey: 'apr-1', sessionId: 's-1', retried: true });
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(button()!.disabled).toBe(false);
  });
});

describe('审计详情 Footer 挂载闸门', () => {
  const detail = {
    sopId: SOP_ID,
    cardHash: CARD_HASH,
    contentHash: CONTENT_HASH,
    requestedBy: 'root',
    attempt: 'initial',
  };

  it('⑦ approval_request_failed + 三字段齐全 ⇒ 挂重新发起按钮', () => {
    render(
      <AuditDetailFooter
        action="sop_publish.approval_request_failed"
        detail={detail}
        onRetryDone={vi.fn()}
      />,
    );
    expect(button()).toBeTruthy();
  });

  it('⑧ 非 approval_request_failed（即便 detail 齐全）⇒ 不挂按钮', () => {
    render(<AuditDetailFooter action="sop.publish" detail={detail} onRetryDone={vi.fn()} />);
    expect(button()).toBeNull();
  });

  it('⑨ detail 缺 contentHash（非 string）⇒ 不挂按钮', () => {
    render(
      <AuditDetailFooter
        action="sop_publish.approval_request_failed"
        detail={{ sopId: SOP_ID, cardHash: CARD_HASH, contentHash: 42 }}
        onRetryDone={vi.fn()}
      />,
    );
    expect(button()).toBeNull();
  });

  it('⑩ 既有 release_failed 分支仍挂旧重试按钮，不受影响', () => {
    render(
      <AuditDetailFooter
        action="sop_publish.release_failed"
        detail={{ approvalKey: 'apr-1', reason: 'content_changed' }}
        onRetryDone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('retry-release-button')).toBeTruthy();
    expect(button()).toBeNull();
  });
});
