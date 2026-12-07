/**
 * 会话详情实时横幅「恢复实时」播报回归（a11y 缺口）。
 *
 * 缺陷：polling/reconnecting → live 时 `liveBannerModel` 只剩一枚 status chip；若此刻
 * body 为空，旧实现 `return null` 会把整条横幅（含 role="status" 播报区）从 DOM 卸载，
 * 「已恢复实时」永远播不出去。
 *
 * 修法：组件内常驻一个视觉隐藏的 role="status" aria-live="polite" 播报区，
 * 仅在 status **迁移**时写入 t(STREAM_STATUS_T[status])；首拍不播报、同状态不清空
 * （不用 setTimeout 清空，避免测试与竞态不稳定）。纯函数 `liveBannerModel` 的签名与
 * 返回形状 `{ chips, body }` 不变。
 *
 * 断言口径：
 *  (a) polling → live 且 body 为空：播报节点存在且为 dashboard.stream.live 译文；
 *  (b) 反证：上述状态下组件未被卸载（播报节点与状态 chip 都还在 DOM）；
 *  (c) 首拍（初始即 live）不播报；
 *  (d) 同 status 重复 rerender 不改播报文本（防刷屏）；
 *  (e) 既有纯函数口径回归：polling 只一枚 fallback chip、截断标记随语言切换、
 *      reconnecting 保留独立 fallback chip。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import i18n from '../i18n';
import {
  AgentSessionLiveBanner,
  liveBannerModel,
} from '../pages/agent-sessions/liveBannerModel';
import {
  EMPTY_AGENT_LIVE_STATE,
  type AgentLiveState,
} from '../hooks/useAgentSessionLiveSession';

const ANNOUNCEMENT_TESTID = 'agent-live-stream-announcement';
const T = i18n.t;

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function liveOf(patch: Partial<AgentLiveState> = {}): AgentLiveState {
  return { ...EMPTY_AGENT_LIVE_STATE, ...patch };
}

beforeEach(() => {
  void i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
  void i18n.changeLanguage('zh');
});

describe('恢复实时的播报（常驻 aria-live 区）', () => {
  it('(a) polling → live 且 body 为空：播报区存在且为 dashboard.stream.live 译文', () => {
    const { rerender } = render(
      <AgentSessionLiveBanner status="polling" live={liveOf()} t={T} />,
    );
    rerender(<AgentSessionLiveBanner status="live" live={liveOf()} t={T} />);

    const node = screen.getByTestId(ANNOUNCEMENT_TESTID);
    expect(node.getAttribute('role')).toBe('status');
    expect(node.getAttribute('aria-live')).toBe('polite');
    // 译文（不是裸 key）：zh 基线由 test-setup 钉住，中英切换见 (e)。
    expect(node.textContent).toBe(i18n.t('dashboard.stream.live'));
    expect(node.textContent).not.toBe('dashboard.stream.live');
    expect(node.textContent).toBe('实时');
  });

  it('(b) 反证：恢复 live 的同一拍组件未卸载，播报区与状态 chip 都在 DOM', () => {
    const { rerender } = render(
      <AgentSessionLiveBanner status="polling" live={liveOf({ truncated: true })} t={T} />,
    );
    // polling 有截断 chip ⇒ 横幅此前确实在 DOM 中（旧实现同样会渲染这一段）。
    expect(screen.getByText(i18n.t('agents.live.truncated'))).toBeTruthy();

    // 同一拍把 live 清空并把状态切回 live：chips 只剩 1 枚、body 为空。
    // 旧实现在这里 `return null` ⇒ 整个横幅连同播报区被卸载（缺陷形态）。
    rerender(<AgentSessionLiveBanner status="live" live={liveOf()} t={T} />);

    const announcement = screen.getByTestId(ANNOUNCEMENT_TESTID);
    expect(document.body.contains(announcement)).toBe(true);
    // 横幅本体（status chip，同样 role="status"）也还在：不是「播报区挪出去、内容仍卸载」。
    const statusNodes = screen.getAllByRole('status');
    expect(statusNodes).toHaveLength(2);
    expect(statusNodes).toContain(announcement);
    expect(announcement.textContent).toBe('实时');
  });

  it('(c) 首拍（初始即 live）不播报', () => {
    // c1：初始 live 且无正文 ⇒ 组件整体不渲染（无播报节点，也没有可播内容）。
    const empty = render(<AgentSessionLiveBanner status="live" live={liveOf()} t={T} />);
    expect(screen.queryByTestId(ANNOUNCEMENT_TESTID)).toBeNull();
    empty.unmount();

    // c2：初始 live 且有正文 ⇒ 横幅挂载，但播报区为空（首拍不算迁移）。
    render(<AgentSessionLiveBanner status="live" live={liveOf({ content: '增量正文' })} t={T} />);
    expect(screen.getByTestId(ANNOUNCEMENT_TESTID).textContent).toBe('');
  });

  it('(d) 同一 status 重复 rerender 不改播报文本（防刷屏）', () => {
    const { rerender } = render(
      <AgentSessionLiveBanner status="polling" live={liveOf()} t={T} />,
    );
    rerender(<AgentSessionLiveBanner status="live" live={liveOf()} t={T} />);
    const first = screen.getByTestId(ANNOUNCEMENT_TESTID);
    expect(first.textContent).toBe('实时');

    for (let i = 0; i < 3; i += 1) {
      rerender(<AgentSessionLiveBanner status="live" live={liveOf()} t={T} />);
      const node = screen.getByTestId(ANNOUNCEMENT_TESTID);
      // 同一 DOM 节点：未卸载/未重建；文本保持上次迁移值。
      expect(node).toBe(first);
      expect(node.textContent).toBe('实时');
    }
  });

  it('(d2) 迁移后再迁移（live → reconnecting → live）按迁移更新，而不是每拍刷新', () => {
    const { rerender } = render(
      <AgentSessionLiveBanner status="polling" live={liveOf()} t={T} />,
    );
    rerender(<AgentSessionLiveBanner status="live" live={liveOf()} t={T} />);
    expect(screen.getByTestId(ANNOUNCEMENT_TESTID).textContent).toBe('实时');

    rerender(<AgentSessionLiveBanner status="reconnecting" live={liveOf()} t={T} />);
    expect(screen.getByTestId(ANNOUNCEMENT_TESTID).textContent)
      .toBe(i18n.t('dashboard.stream.reconnecting'));

    rerender(<AgentSessionLiveBanner status="live" live={liveOf()} t={T} />);
    expect(screen.getByTestId(ANNOUNCEMENT_TESTID).textContent).toBe('实时');
  });
});

describe('既有纯函数口径回归（liveBannerModel 形状与 chips 不变）', () => {
  it('(e1) 返回形状仍是 { chips, body }；polling 只一枚 fallback chip', () => {
    const model = liveBannerModel('polling', liveOf(), T);
    expect(Object.keys(model).sort()).toEqual(['body', 'chips']);
    expect(Array.isArray(model.chips)).toBe(true);
    expect(model.body).toBe('');
    expect(model.chips.filter((c) => c.text === i18n.t('workbench.stream.fallback'))).toHaveLength(1);
  });

  it('(e2) 截断标记随语言切换；polling 仍只一枚 fallback chip', () => {
    const live = liveOf({ truncated: true });
    const fallbackText = i18n.t('workbench.stream.fallback');
    const zh = liveBannerModel('polling', live, T);
    expect(zh.chips.find((c) => c.key === 'truncated')?.text).toBe('已截断 · 还有更多');
    expect(zh.chips.filter((c) => c.text === fallbackText)).toHaveLength(1);

    void i18n.changeLanguage('en');
    const en = liveBannerModel('polling', live, T);
    expect(en.chips.find((c) => c.key === 'truncated')?.text).toBe('Truncated · has more');
    expect(en.chips.filter((c) => c.text === i18n.t('workbench.stream.fallback'))).toHaveLength(1);
  });

  it('(e3) reconnecting 仍保留独立 fallback chip（不与状态 chip 合并）', () => {
    const chips = liveBannerModel('reconnecting', liveOf(), T).chips;
    expect(chips.filter((c) => c.text === i18n.t('workbench.stream.fallback'))).toHaveLength(1);
  });
});
