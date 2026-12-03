/**
 * Round 13 · task-52（方向 2：表单校验与提交不一致）确定性回归。
 *
 * ## 缺陷（修复前）
 *
 * 澄清答复弹窗里，处置方式选「修订 SOP 并发新版本」（`sop_amended`）时，两个修订
 * 字段（front-matter / 正文）的 placeholder 明确写着「**与 front-matter 至少提供
 * 其一**」，但提交路径 `submitReply` 没有任何校验：
 *
 *   · 后端 `HumanReplyDto` 的 `amendedFrontMatterYaml` / `amendedBodyMarkdown` 都是
 *     `@IsOptional()` ⇒ 空串能过 DTO 校验；
 *   · 真正的判据在 `sop.service.ts::replyClarification`：
 *     `if (!amendedFrontMatterYaml && !amendedBodyMarkdown) throw
 *      SOP_CLARIFICATION_AMENDMENT_MISSING`（HTTP 400）。
 *
 * 于是「选了修订 → 只填了答复正文 → 点提交」这条路径**必然 400**：界面把「至少
 * 其一」写在 placeholder 里当提示，却不在提交前拦——用户白填一遍，拿到的是一条
 * 后端错误码文案（而同一弹窗里 `answer` 的 8000 上限是有 `maxLength` 硬拦的，
 * 两种字段两种待遇，属同一表单内的不一致）。
 *
 * ## 判据
 *
 * ① 选 `sop_amended`、两个修订字段都留空 ⇒ **不发请求**，弹窗保持打开（输入不丢），
 *    并给出可操作提示（词条 `sops.replyAmendmentRequired`，zh/en 同步）；
 * ② 只填正文 ⇒ 照常提交，载荷含 `amendedBodyMarkdown`（不得把合法路径一起拦掉）；
 * ③ 只填 front-matter ⇒ 同样放行（判据是「至少其一」，不是「两者都要」）。
 *
 * 反证（见汇报）：把 `planClarificationReply` 的 `amendmentMissing` 分支删掉 ⇒
 * ① 立刻红（请求被发出且断言 `not.toHaveBeenCalled` 失败）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import SopsPage from '../pages/SopsPage';
import { sopsApi } from '../api/sops';
import { message } from '../utils/toast';
import type { Sop, SopAssignment, SopClarification } from '../api/sops';

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(),
    get: vi.fn(),
    draft: vi.fn(),
    updateDraft: vi.fn(),
    publish: vi.fn(),
    deprecate: vi.fn(),
    restore: vi.fn(),
    cancelAssignments: vi.fn(),
    assign: vi.fn(),
    versions: vi.fn(),
    assignments: vi.fn(),
    assignment: vi.fn(),
    replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(),
    assignmentMedia: vi.fn(),
    viewMedia: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const sop: Sop = {
  id: 'sop-1', slug: 'demo', title: 'Demo SOP', status: 'published', currentVersion: '1.0.0',
  applicationId: null, frontMatterJson: {}, bodyMarkdown: 'body', createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

const assignment: SopAssignment = {
  id: 'asg-1', sopId: 'sop-1', sopVersion: '1.0.0', targetExecutorId: 'exec-1',
  targetAgentSessionId: null, status: 'in_progress', clarificationRound: 1, maxRounds: 5,
  resultJson: null, parentSessionId: null, pulledAt: '2026-01-01T01:00:00Z',
  lastProgressAt: null, progressJson: null, attempt: 1, lastReplyDeliveredAt: null,
  capabilitySnapshotJson: null, permissionProfileAtPull: null, assignedBy: 'tester',
  verificationStatus: null, verificationSessionId: null, verificationCheckedAt: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T02:00:00Z',
};

const clarification: SopClarification = {
  id: 'clr-1', clientClarificationId: null, assignmentId: 'asg-1', round: 1,
  question: '第 3 步弹窗点不动', questionContextJson: null, answer: null, resolution: null,
  newSopVersion: null, mediaRefsJson: null, reviewSessionId: null,
  createdAt: '2026-01-01T01:30:00Z', updatedAt: '2026-01-01T01:30:00Z',
};

/** 打开回复弹窗并切到「修订 SOP」：返回当前 Modal 内的文本域数组。 */
async function openAmendReply(): Promise<HTMLTextAreaElement[]> {
  render(<MemoryRouter><SopsPage /></MemoryRouter>);
  await screen.findByText('Demo SOP');
  fireEvent.click(screen.getByText('详 情'));
  await screen.findByText('指派与澄清');
  fireEvent.click(screen.getByText('指派与澄清'));
  await waitFor(() => expect(screen.getByText('回 复')).toBeTruthy());
  fireEvent.click(screen.getByText('回 复'));
  await waitFor(() => expect(screen.getByText('提交答复')).toBeTruthy());

  // antd v6 Select：mousedown 根节点展开下拉
  fireEvent.mouseDown(document.querySelector('.ant-modal .ant-select') as HTMLElement);
  fireEvent.click(await screen.findByText('修订 SOP 并发新版本'));
  await waitFor(() => expect(document.querySelectorAll('.ant-modal textarea').length).toBe(3));
  return Array.from(document.querySelectorAll('.ant-modal textarea')) as HTMLTextAreaElement[];
}

beforeEach(() => {
  vi.mocked(sopsApi.list).mockReset().mockResolvedValue({ items: [sop], total: 1 });
  vi.mocked(sopsApi.versions).mockReset().mockResolvedValue([]);
  vi.mocked(sopsApi.assignments).mockReset().mockResolvedValue([assignment]);
  vi.mocked(sopsApi.assignment).mockReset().mockResolvedValue({ assignment, clarifications: [clarification] });
  vi.mocked(sopsApi.assignmentMedia).mockReset().mockResolvedValue([]);
  vi.mocked(sopsApi.replyClarification).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(message.warning).mockReset();
  vi.mocked(message.error).mockReset();
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe('Round13-B：sop_amended 的「至少其一」必须在提交前拦（后端必然 400）', () => {
  it('两个修订字段都空 ⇒ 不发请求、弹窗保持、给出可操作提示', async () => {
    const [answer, yaml, body] = await openAmendReply();
    // 用户只填了答复正文（placeholder 允许这样理解）
    fireEvent.change(answer, { target: { value: '修订说明：补充了弹窗步骤' } });
    expect(yaml.value).toBe('');
    expect(body.value).toBe('');

    fireEvent.click(screen.getByText('提交答复'));

    // 修复前：请求直接发出 → 后端 400 SOP_CLARIFICATION_AMENDMENT_MISSING
    await waitFor(() =>
      expect(message.warning, '未在提交前拦截：请求发出后必然被后端 400 拒绝').toHaveBeenCalled(),
    );
    expect(sopsApi.replyClarification).not.toHaveBeenCalled();
    // 弹窗不关、用户输入不丢（可以就地补填）
    expect(document.querySelectorAll('.ant-modal textarea').length).toBe(3);
    expect((document.querySelectorAll('.ant-modal textarea')[0] as HTMLTextAreaElement).value)
      .toBe('修订说明：补充了弹窗步骤');
  });

  it('只填修订正文 ⇒ 照常提交（判据是「至少其一」，不是「两者都要」）', async () => {
    const [answer, , body] = await openAmendReply();
    fireEvent.change(answer, { target: { value: '修订说明' } });
    fireEvent.change(body, { target: { value: '## 修订后的正文' } });
    fireEvent.click(screen.getByText('提交答复'));

    await waitFor(() => expect(sopsApi.replyClarification).toHaveBeenCalledTimes(1));
    expect(sopsApi.replyClarification).toHaveBeenCalledWith('asg-1', 'clr-1', {
      resolution: 'sop_amended',
      answer: '修订说明',
      amendedBodyMarkdown: '## 修订后的正文',
    });
    expect(message.warning).not.toHaveBeenCalled();
  });

  it('只填 front-matter ⇒ 同样放行', async () => {
    const [answer, yaml] = await openAmendReply();
    fireEvent.change(answer, { target: { value: '修订说明' } });
    fireEvent.change(yaml, { target: { value: 'sop:\n  constraints:\n    maxDurationSec: 900' } });
    fireEvent.click(screen.getByText('提交答复'));

    await waitFor(() => expect(sopsApi.replyClarification).toHaveBeenCalledTimes(1));
    expect(sopsApi.replyClarification).toHaveBeenCalledWith('asg-1', 'clr-1', {
      resolution: 'sop_amended',
      answer: '修订说明',
      amendedFrontMatterYaml: 'sop:\n  constraints:\n    maxDurationSec: 900',
    });
  });
});
