/**
 * R31 · 工作台审批预览（preview）、会话发起人（createdBy）与 StepCard 锚点。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网、不启浏览器）。
 * 覆盖：
 *  · 正常信封：取 args 格式化成 key: value 可读文本；
 *  · 截断信封（truncated=true）：展示「预览已截断」，不当完整命令；
 *  · 非 JSON / 非信封：原样展示；超长裁切加省略号；null 完全不渲染（不伪造「无参数」）；
 *  · preview 存在时优先于 argsDigest，摘要仍在可展开的 details 中且复制仍可用；
 *  · pending 与 resolved 卡都展示 preview；预览复制只复制预览文本、不触发裁决；
 *  · createdBy：剥 user: 前缀、超长截断、归入窄栏可隐藏的次要 chip；缺失不显示；
 *  · StepCard 根节点 data-step-seq 与 step.seq 对齐（Inspector 跳转锚点）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline, { parseApprovalPreview } from '../components/workbench/WorkbenchTimeline';
import WorkbenchCenter from '../pages/workbench/WorkbenchCenter';
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
} from '../pages/workbench/types-public';
import * as clipboard from '../utils/clipboard';
import { message } from '../utils/toast';

const BASE: WorkbenchSessionDetail = {
  sessionId: 's-r31-approval',
  kind: 'chat',
  status: 'waiting_approval',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

/** impl-plumb 并行落地的契约字段：测试侧先以本地扩展类型喂入。 */
type ApprovalFixture = WorkbenchApprovalItem & {
  preview?: string | null;
  callId?: string | null;
  decidedAt?: string | null;
};
type DetailFixture = WorkbenchSessionDetail & { createdBy?: string | null };

function approval(over: Partial<ApprovalFixture> = {}): ApprovalFixture {
  return {
    approvalKey: 'ap-r31-1',
    toolName: 'terminal_send',
    status: 'pending',
    reason: null,
    decidedBy: null,
    createdAt: '2026-12-21T00:00:00.000Z',
    argsDigest: null,
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    ...over,
  };
}

function renderTimeline(detail: WorkbenchSessionDetail, onDecide = vi.fn()) {
  return render(
    <WorkbenchTimeline
      detail={detail}
      live={false}
      actingKey={null}
      hideError
      onDecide={onDecide}
      onRetry={vi.fn()}
    />,
  );
}

function renderOne(item: ApprovalFixture) {
  return renderTimeline({ ...BASE, approvalItems: [item] });
}

/**
 * 真实后端形状（tool-executor.arg-parse.util.ts previewEnvelope）：
 * argsJson 已经是 JSON 字符串，外层信封的 args 字段再放这个字符串（双层编码）。
 * 旧夹具的「args 是对象」只是兼容形状，不再作为默认测试输入。
 */
function envelope(args: unknown, truncated = false, omittedBytes?: number): string {
  const argsJson = typeof args === 'string' ? args : JSON.stringify(args);
  return JSON.stringify({
    truncated,
    ...(omittedBytes === undefined ? {} : { omittedBytes }),
    args: argsJson,
  });
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await setLanguage('zh');
});

describe('R31 parseApprovalPreview 纯函数', () => {
  it('真实信封（args 是 JSON 字符串）：第二层解析后格式化成多行 key: value（字符串不加引号）', () => {
    const raw = envelope({ command: 'ls -la', cwd: '/tmp', retries: 2, nested: { a: 1 } });
    // 钉住真实形状：外层 args 是 string，不是 object。
    expect((JSON.parse(raw) as { args: unknown }).args).toBe('{"command":"ls -la","cwd":"/tmp","retries":2,"nested":{"a":1}}');
    const parsed = parseApprovalPreview(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.truncated).toBe(false);
    expect(parsed?.omittedBytes).toBeUndefined();
    expect(parsed?.copyText).toBe('command: ls -la\ncwd: /tmp\nretries: 2\nnested: {"a":1}');
    expect(parsed?.text).toBe(parsed?.copyText);
  });

  it('双层解析：args 字符串里是数组 / 嵌套转义的 JSON 字符串也能读', () => {
    expect(parseApprovalPreview(envelope(['ls', '-la']))?.copyText).toBe('[\n  "ls",\n  "-la"\n]');
    expect(parseApprovalPreview(envelope({ command: 'echo "hi"', env: { PATH: '/bin' } }))?.copyText)
      .toBe('command: echo "hi"\nenv: {"PATH":"/bin"}');
  });

  it('兼容旧形状 args 直接是对象：照常格式化', () => {
    const legacyObject = JSON.stringify({ truncated: false, args: { command: 'ls', cwd: '/tmp' } });
    expect(parseApprovalPreview(legacyObject)?.copyText).toBe('command: ls\ncwd: /tmp');
    expect(parseApprovalPreview(legacyObject)?.truncated).toBe(false);
  });

  it('args 字符串不是完整 JSON（被截断 / 纯文本）：原样保留片段，不吞内容', () => {
    const cut = '{"command":"npm run build","note":"截断';
    const parsed = parseApprovalPreview(envelope(cut, true, 512));
    expect(parsed?.copyText).toBe(cut);
    expect(parsed?.truncated).toBe(true);
    expect(parsed?.omittedBytes).toBe(512);
    expect(parseApprovalPreview(envelope('plain text arg'))?.copyText).toBe('plain text arg');
    // 第二次解析得到标量（不是对象/数组）：按原字符串展示，不臆造 key: value。
    expect(parseApprovalPreview(envelope('"just-a-string"'))?.copyText).toBe('"just-a-string"');
  });

  it('截断信封：truncated=true 单独标记，args 仍可读，并带 omittedBytes', () => {
    const parsed = parseApprovalPreview(envelope({ command: 'npm run build', note: 'x'.repeat(40) }, true, 1024));
    expect(parsed?.truncated).toBe(true);
    expect(parsed?.omittedBytes).toBe(1024);
    expect(parsed?.copyText).toContain('command: npm run build');
  });

  it('truncated 只认显式 true；omittedBytes 只保留有限非负数', () => {
    expect(parseApprovalPreview(envelope({ command: 'ls' }, 'true' as unknown as boolean))?.truncated).toBe(false);
    expect(parseApprovalPreview(envelope({ command: 'ls' }, 1 as unknown as boolean))?.truncated).toBe(false);
    const bogus = JSON.stringify({ truncated: true, omittedBytes: -1, args: '{"command":"ls"}' });
    expect(parseApprovalPreview(bogus)?.omittedBytes).toBeUndefined();
    const nan = JSON.stringify({ truncated: true, omittedBytes: '12', args: '{"command":"ls"}' });
    expect(parseApprovalPreview(nan)?.omittedBytes).toBeUndefined();
  });

  it('非 JSON / 非信封：原样展示，不当信封猜参数', () => {
    expect(parseApprovalPreview('rm -rf /tmp/demo && echo done')?.copyText)
      .toBe('rm -rf /tmp/demo && echo done');
    expect(parseApprovalPreview('{"command":"ls"}')?.copyText).toBe('{"command":"ls"}');
    expect(parseApprovalPreview('{"command":"ls"}')?.truncated).toBe(false);
  });

  it('超长原样文本展示裁切加省略号，复制保留全文', () => {
    const raw = 'x'.repeat(700);
    const parsed = parseApprovalPreview(raw);
    expect(parsed?.copyText).toBe(raw);
    expect(parsed?.text.length).toBeLessThanOrEqual(601);
    expect(parsed?.text.endsWith('…')).toBe(true);
  });

  it('null / undefined / 空白：返回 null（旧单语义，不伪造「无参数」）', () => {
    expect(parseApprovalPreview(null)).toBeNull();
    expect(parseApprovalPreview(undefined)).toBeNull();
    expect(parseApprovalPreview('   ')).toBeNull();
  });
});

describe('R31 审批卡 preview 展示', () => {
  it('pending 卡：正常信封展示可读参数预览与复制入口，不显示截断提示', () => {
    renderOne(approval({ preview: envelope({ command: 'ls -la', cwd: '/tmp' }) }));
    const card = screen.getByTestId('workbench-approval-card');
    const preview = within(card).getByTestId('workbench-approval-preview');

    expect(preview.textContent).toBe('command: ls -la\ncwd: /tmp');
    expect(within(card).queryByTestId('workbench-approval-preview-truncated')).toBeNull();
    expect(within(card).getByRole('button', { name: '复制预览' })).toBeTruthy();
    expect(within(card).getByTestId('workbench-approval-preview-copy')).toBeTruthy();
    // preview 不是命令：不出现旧 command 元素。
    expect(within(card).queryByTestId('workbench-approval-command')).toBeNull();
  });

  it('截断信封：显示「预览已截断」，不把预览当成完整命令', () => {
    renderOne(approval({
      preview: envelope({ command: 'npm run build', note: '截断内容' }, true, 2048),
    }));
    const card = screen.getByTestId('workbench-approval-card');
    expect(within(card).getByTestId('workbench-approval-preview-truncated').textContent).toBe('预览已截断');
    expect(within(card).getByTestId('workbench-approval-preview-omitted').textContent).toBe('2048 B');
    expect(within(card).getByTestId('workbench-approval-preview').textContent).toContain('command: npm run build');
    expect(within(card).queryByTestId('workbench-approval-command')).toBeNull();
    expect(within(card).getByRole('button', { name: '复制预览' })).toBeTruthy();
  });

  it('未截断信封即便带 omittedBytes 也不显示截断/省略提示；真实字符串形状可读', () => {
    renderOne(approval({
      preview: envelope({ command: 'ls -la', cwd: '/tmp' }, false, 1024),
    }));
    const card = screen.getByTestId('workbench-approval-card');
    expect(within(card).getByTestId('workbench-approval-preview').textContent).toBe('command: ls -la\ncwd: /tmp');
    expect(within(card).queryByTestId('workbench-approval-preview-truncated')).toBeNull();
    expect(within(card).queryByTestId('workbench-approval-preview-omitted')).toBeNull();
  });

  it('非 JSON 原样展示（不做 key: value 格式化），超长展示带省略号', () => {
    const raw = `echo ${'a'.repeat(680)}`;
    renderOne(approval({ preview: raw }));
    const preview = screen.getByTestId('workbench-approval-preview');
    expect(preview.textContent).toContain('echo ');
    expect(preview.textContent?.endsWith('…')).toBe(true);
    expect(preview.textContent?.length).toBeLessThanOrEqual(601);
    expect(screen.queryByTestId('workbench-approval-preview-truncated')).toBeNull();
  });

  it('preview=null：不渲染预览块、复制入口，也不显示「无参数」', () => {
    renderOne(approval({ preview: null }));
    const card = screen.getByTestId('workbench-approval-card');
    expect(within(card).queryByTestId('workbench-approval-preview')).toBeNull();
    expect(within(card).queryByTestId('workbench-approval-preview-copy')).toBeNull();
    expect(card.textContent).not.toContain('参数预览');
    expect(card.textContent).not.toContain('无参数');
    expect(card.textContent).not.toContain('预览已截断');
  });

  it('resolved 卡同样展示 preview（已批准回执下仍可读）', () => {
    renderOne(approval({
      status: 'granted',
      decidedBy: 'admin:alice',
      preview: envelope({ command: 'ls -la' }),
    }));
    const card = screen.getByTestId('workbench-approval-card');
    expect(within(card).getByTestId('workbench-approval-preview').textContent).toBe('command: ls -la');
    expect(within(card).getByRole('button', { name: '复制预览' })).toBeTruthy();
  });

  it('preview 优先于 argsDigest 作为主信息；摘要仍在可展开 details 中且复制可用', () => {
    const digest = 'd'.repeat(64);
    renderOne(approval({
      preview: envelope({ command: 'ls -la' }),
      argsDigest: digest,
    }));
    const card = screen.getByTestId('workbench-approval-card');
    expect(within(card).getByTestId('workbench-approval-preview').textContent).toBe('command: ls -la');

    const details = card.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(within(details as HTMLElement).getByText(digest)).toBeTruthy();
    fireEvent.click(details!.querySelector('summary')!);
    expect(details?.open).toBe(true);
    expect(within(details as HTMLElement).getByRole('button', { name: '复制参数摘要' })).toBeTruthy();
  });

  it('预览复制：复制解析后的完整预览文本，提示「预览已复制」，不触发裁决', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    const success = vi.spyOn(message, 'success').mockImplementation(vi.fn());
    const onDecide = vi.fn();
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ preview: envelope({ command: 'ls -la', cwd: '/tmp' }) })],
    }, onDecide);

    fireEvent.click(screen.getByTestId('workbench-approval-preview-copy'));
    expect(copy).toHaveBeenCalledExactlyOnceWith('command: ls -la\ncwd: /tmp');
    await waitFor(() => expect(success).toHaveBeenCalledExactlyOnceWith('预览已复制'));
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('预览复制失败：报复制失败，不报成功', async () => {
    vi.spyOn(clipboard, 'copyText').mockResolvedValue(false);
    const error = vi.spyOn(message, 'error').mockImplementation(vi.fn());
    const success = vi.spyOn(message, 'success').mockImplementation(vi.fn());
    renderOne(approval({ preview: 'echo hi' }));
    fireEvent.click(screen.getByTestId('workbench-approval-preview-copy'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('复制失败，请手动选择文本复制'));
    expect(success).not.toHaveBeenCalled();
  });

  it('英文界面：Argument preview / Preview truncated / Copy preview', async () => {
    await setLanguage('en');
    renderOne(approval({ preview: envelope({ command: 'ls -la' }, true, 10) }));
    expect(screen.getByText('Argument preview')).toBeTruthy();
    expect(screen.getByText('Preview truncated')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy preview' })).toBeTruthy();
    expect(screen.getByTestId('workbench-approval-preview').textContent).toBe('command: ls -la');
  });
});

describe('R31 会话发起人 chip', () => {
  function renderCenter(detail: DetailFixture) {
    return render(
      <WorkbenchCenter
        detail={detail}
        live={false}
        running={false}
        sending={false}
        actingKey={null}
        starterPrompt=""
        starterCadence="once"
        seedToken={0}
        onSend={vi.fn()}
        onCancel={vi.fn()}
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
  }

  it('createdBy 存在时显示「发起人：alice」chip，剥掉 user: 内部前缀', async () => {
    renderCenter({ ...BASE, createdBy: 'user:alice' });
    // V2 Zen header: session initiator lives cleanly inside Session Config Popover (not cluttering the 48px bar).
    expect(screen.queryByTestId('workbench-center-initiator')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-config-popover-btn'));
    const chip = await screen.findByTestId('workbench-center-initiator');
    expect(chip.textContent).toBe('发起人：alice');
    expect(chip.textContent).not.toContain('user:');
  });

  it('createdBy 缺失不显示 chip（不伪造发起人）', () => {
    renderCenter({ ...BASE });
    fireEvent.click(screen.getByTestId('workbench-config-popover-btn'));
    expect(screen.queryByTestId('workbench-center-initiator')).toBeNull();
    expect(screen.queryByText(/发起人/)).toBeNull();
  });

  it('createdBy 超长时截断并带省略号', async () => {
    renderCenter({ ...BASE, createdBy: `user:${'a'.repeat(80)}` });
    fireEvent.click(screen.getByTestId('workbench-config-popover-btn'));
    const chip = await screen.findByTestId('workbench-center-initiator');
    expect(chip.textContent).toBe(`发起人：${'a'.repeat(40)}…`);
  });

  it('英文界面显示 Started by: alice；system: 值原样保留', async () => {
    await setLanguage('en');
    renderCenter({ ...BASE, createdBy: 'user:alice' });
    fireEvent.click(screen.getByTestId('workbench-config-popover-btn'));
    expect((await screen.findByTestId('workbench-center-initiator')).textContent).toBe('Started by: alice');

    cleanup();
    renderCenter({ ...BASE, createdBy: 'system:cron:daily' });
    fireEvent.click(screen.getByTestId('workbench-config-popover-btn'));
    expect((await screen.findByTestId('workbench-center-initiator')).textContent).toBe('Started by: system:cron:daily');
  });
});

describe('R31 StepCard 跳转锚点', () => {
  it('StepCard 根节点 data-step-seq 与 step.seq 对齐（含折叠区的工具步）', () => {
    renderTimeline({
      ...BASE,
      steps: [
        { seq: 4, role: 'user', content: '第一问' },
        { seq: 7, role: 'assistant', content: '第一答' },
        { seq: 9, role: 'tool', content: '工具步骤' },
      ],
    });
    const visible = screen.getAllByTestId('workbench-step');
    expect(visible.map((node) => node.getAttribute('data-step-seq'))).toEqual(['4', '7']);

    // 过程折叠默认收起：展开后 tool step 也应带同一个锚点。
    fireEvent.click(screen.getByText('执行过程'));
    const all = screen.getAllByTestId('workbench-step');
    expect(all.map((node) => node.getAttribute('data-step-seq'))).toEqual(['4', '7', '9']);
  });
});
