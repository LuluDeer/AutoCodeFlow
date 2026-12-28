import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigProvider } from 'antd';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContextBoundaryDivider,
} from '../components/workbench/ContextBoundaryDivider';
import {
  InlineGuardrailNoticeCard,
  type GuardrailSafeAlternative,
} from '../components/workbench/InlineGuardrailNoticeCard';
import {
  TurnBranchPicker,
  type TurnBranchSibling,
} from '../components/workbench/TurnBranchPicker';
import {
  TurnRegenerateMenu,
  type TurnRegenerateModelOption,
} from '../components/workbench/TurnRegenerateMenu';
import {
  classifyShellSegment,
  formatSemanticShellCommand,
  isBidiTrojanCodePoint,
  splitShellPipeline,
  tokenizeShellSafety,
} from '../components/workbench/semantic-shell-formatter.util';
import {
  FAVICON_BADGE_COLORS,
  buildBadgedFaviconDataUri,
  resolveFaviconBadgeStatus,
  useDynamicFaviconBadge,
  type UseDynamicFaviconBadgeOptions,
} from '../hooks/useDynamicFaviconBadge';
import { setLanguage } from '../i18n';
import { zh, en } from '../locales/merged';
import { formatDateTime } from '../utils/timeFormat';

function wrap(ui: React.ReactElement) {
  return <ConfigProvider>{ui}</ConfigProvider>;
}

describe('Workbench R7/R8 Power-UX Primitives Suite', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  beforeEach(async () => {
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.querySelectorAll('link[rel~="icon"]').forEach((el) => el.remove());
  });

  // ── 1. TurnBranchPicker ──────────────────────────────────────────────────
  describe('TurnBranchPicker', () => {
    const siblings: TurnBranchSibling[] = [
      {
        id: 'branch-1',
        label: 'Main baseline',
        status: 'completed',
        branchKind: 'root',
        stepCount: 8,
        updatedAt: '2026-12-26T10:00:00Z',
        preview: 'Keep existing lock strategy',
      },
      {
        id: 'branch-2',
        label: 'Try Redis distributed lock',
        status: 'running',
        branchKind: 'fork',
        stepCount: 5,
        updatedAt: '2026-12-26T10:15:00Z',
        preview: 'Switch to Redlock with fencing token',
      },
      {
        id: 'branch-3',
        label: 'Retry after rewind',
        status: 'failed',
        branchKind: 'rewind',
        stepCount: 3,
        updatedAt: '2026-12-26T10:30:00Z',
        preview: 'Fallback to PG advisory lock',
      },
    ];

    it('returns null when there is at most one sibling', () => {
      const { container } = render(
        wrap(<TurnBranchPicker siblings={[siblings[0]]} activeId="branch-1" onSelect={vi.fn()} />),
      );
      expect(container.firstChild).toBeNull();
    });

    it('renders < 2 / 3 > counter with tabular-nums and switches on button click', () => {
      const onSelect = vi.fn();
      render(
        wrap(
          <TurnBranchPicker
            siblings={siblings}
            activeId="branch-2"
            stepSeq={4}
            onSelect={onSelect}
          />,
        ),
      );

      const picker = screen.getByTestId('turn-branch-picker');
      expect(picker.getAttribute('data-step-seq')).toBe('4');
      expect(picker.getAttribute('data-active-index')).toBe('1');
      expect(picker.getAttribute('data-total')).toBe('3');

      const counter = screen.getByTestId('turn-branch-counter');
      expect(counter.textContent).toContain('2 / 3');
      expect(counter.style.fontVariantNumeric).toBe('tabular-nums');

      fireEvent.click(screen.getByTestId('turn-branch-prev'));
      expect(onSelect).toHaveBeenLastCalledWith('branch-1', siblings[0]);

      fireEvent.click(screen.getByTestId('turn-branch-next'));
      expect(onSelect).toHaveBeenLastCalledWith('branch-3', siblings[2]);
    });

    it('disables boundary navigation unless wrap=true and supports ArrowLeft/ArrowRight/Home/End', () => {
      const onSelect = vi.fn();
      const { rerender } = render(
        wrap(<TurnBranchPicker siblings={siblings} activeId="branch-1" onSelect={onSelect} />),
      );

      expect((screen.getByTestId('turn-branch-prev') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('turn-branch-next') as HTMLButtonElement).disabled).toBe(false);

      const picker = screen.getByTestId('turn-branch-picker');
      fireEvent.keyDown(picker, { key: 'ArrowRight' });
      expect(onSelect).toHaveBeenLastCalledWith('branch-2', siblings[1]);

      fireEvent.keyDown(picker, { key: 'End' });
      expect(onSelect).toHaveBeenLastCalledWith('branch-3', siblings[2]);

      rerender(
        wrap(
          <TurnBranchPicker
            siblings={siblings}
            activeId="branch-1"
            wrap
            onSelect={onSelect}
          />,
        ),
      );
      expect((screen.getByTestId('turn-branch-prev') as HTMLButtonElement).disabled).toBe(false);
      fireEvent.keyDown(screen.getByTestId('turn-branch-picker'), { key: 'ArrowLeft' });
      expect(onSelect).toHaveBeenLastCalledWith('branch-3', siblings[2]);

      rerender(
        wrap(
          <TurnBranchPicker
            siblings={siblings}
            activeId="branch-3"
            onSelect={onSelect}
          />,
        ),
      );
      fireEvent.keyDown(screen.getByTestId('turn-branch-picker'), { key: 'Home' });
      expect(onSelect).toHaveBeenLastCalledWith('branch-1', siblings[0]);
    });

    it('opens branch list popover on counter click and jumps directly to selected sibling', async () => {
      await setLanguage('zh');
      const onSelect = vi.fn();
      render(
        wrap(<TurnBranchPicker siblings={siblings} activeId="branch-1" onSelect={onSelect} />),
      );

      fireEvent.click(screen.getByTestId('turn-branch-counter'));
      const popover = await screen.findByTestId('turn-branch-popover');
      expect(popover.textContent).toContain('此轮分叉分支');
      expect(popover.textContent).toContain('Try Redis distributed lock');
      expect(popover.textContent).toContain(formatDateTime('2026-12-26T10:15:00Z'));

      fireEvent.click(screen.getByTestId('turn-branch-option-branch-3'));
      expect(onSelect).toHaveBeenCalledWith('branch-3', siblings[2]);
    });
  });

  // ── 2. TurnRegenerateMenu ────────────────────────────────────────────────
  describe('TurnRegenerateMenu', () => {
    const models: TurnRegenerateModelOption[] = [
      { model: 'claude-sonnet-4-5', provider: 'anthropic', providerLabel: 'Anthropic', contextWindow: 200_000, healthy: true },
      { model: 'gpt-5', provider: 'openai', providerLabel: 'OpenAI', contextWindow: 128_000, healthy: true },
      { model: 'deepseek-r1', provider: 'deepseek', providerLabel: 'DeepSeek', contextWindow: 64_000, healthy: false },
      { model: 'gemini-2.5-pro', provider: 'google', providerLabel: 'Google', contextWindow: 1_000_000, healthy: true },
      { model: 'qwen3-coder', provider: 'qwen', providerLabel: 'Qwen', contextWindow: 256_000, healthy: true },
      { model: 'llama-4-maverick', provider: 'meta', providerLabel: 'Meta', contextWindow: 128_000, healthy: true },
    ];

    it('retries immediately with current model and default medium reasoning effort', () => {
      const onRegenerate = vi.fn();
      render(
        wrap(
          <TurnRegenerateMenu
            stepSeq={6}
            currentModelLabel="claude-sonnet-4-5"
            currentAlias="balanced"
            onRegenerate={onRegenerate}
          />,
        ),
      );

      fireEvent.click(screen.getByTestId('turn-regenerate-primary'));
      expect(onRegenerate).toHaveBeenCalledWith({
        mode: 'current',
        alias: 'balanced',
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'medium',
        stepSeq: 6,
      });
    });

    it('lets operator change reasoning effort and override by tier or specific model', async () => {
      const onRegenerate = vi.fn();
      render(
        wrap(
          <TurnRegenerateMenu
            stepSeq={9}
            currentModelLabel="claude-sonnet-4-5"
            models={models}
            tiers={[
              { alias: 'fast', targetModel: 'claude-haiku-4', configured: true, healthy: true },
              { alias: 'balanced', targetModel: 'claude-sonnet-4-5', configured: true, healthy: true },
              { alias: 'reasoning', targetModel: 'o3', configured: false, healthy: false },
            ]}
            onRegenerate={onRegenerate}
          />,
        ),
      );

      fireEvent.click(screen.getByTestId('turn-regenerate-trigger'));
      await screen.findByTestId('turn-regenerate-popover');

      // Keyboard arrow navigation across reasoning effort radiogroup: medium -> high
      fireEvent.keyDown(screen.getByTestId('turn-regenerate-effort-group'), { key: 'ArrowRight' });
      expect(
        screen.getByTestId('turn-regenerate-effort-high').getAttribute('aria-checked'),
      ).toBe('true');

      // Unconfigured tier is disabled
      expect(
        (screen.getByTestId('turn-regenerate-tier-reasoning') as HTMLButtonElement).disabled,
      ).toBe(true);

      // Select fast tier with high reasoning effort
      fireEvent.click(screen.getByTestId('turn-regenerate-tier-fast'));
      expect(onRegenerate).toHaveBeenLastCalledWith({
        mode: 'tier',
        alias: 'fast',
        model: 'claude-haiku-4',
        reasoningEffort: 'high',
        stepSeq: 9,
      });

      // Reopen popover, filter specific models (>5 models shows search input), and pick gpt-5
      fireEvent.click(screen.getByTestId('turn-regenerate-trigger'));
      await screen.findByTestId('turn-regenerate-popover');

      // Unhealthy model is disabled
      expect(
        (screen.getByTestId('turn-regenerate-model-deepseek-r1') as HTMLButtonElement).disabled,
      ).toBe(true);

      const searchInput = screen.getByTestId('turn-regenerate-model-search');
      fireEvent.change(searchInput, { target: { value: 'gpt-5' } });
      expect(screen.queryByTestId('turn-regenerate-model-qwen3-coder')).toBeNull();

      fireEvent.click(screen.getByTestId('turn-regenerate-effort-low'));
      fireEvent.click(screen.getByTestId('turn-regenerate-model-gpt-5'));
      expect(onRegenerate).toHaveBeenLastCalledWith({
        mode: 'model',
        provider: 'openai',
        model: 'gpt-5',
        reasoningEffort: 'low',
        stepSeq: 9,
      });
    });

    it('renders clean Chinese copy when locale is zh', async () => {
      await setLanguage('zh');
      render(
        wrap(<TurnRegenerateMenu currentModelLabel="gpt-5" onRegenerate={vi.fn()} />),
      );
      fireEvent.click(screen.getByTestId('turn-regenerate-trigger'));
      const popover = await screen.findByTestId('turn-regenerate-popover');
      expect(popover.textContent).toContain('重新生成回复');
      expect(popover.textContent).toContain('推理深度');
      expect(popover.textContent).toContain('使用当前模型重试');
    });
  });

  // ── 3. semantic-shell-formatter.util ─────────────────────────────────────
  describe('semantic-shell-formatter.util', () => {
    it('splits chained pipelines while keeping quoted operators, subshells, and 2>&1 intact', () => {
      const cmd =
        'grep -E "foo|bar;baz" app.log 2>&1 | jq ".items[]" && echo $(date +%s) || true; ls -la';
      const parts = splitShellPipeline(cmd);
      expect(parts).toEqual([
        { connector: null, raw: 'grep -E "foo|bar;baz" app.log 2>&1' },
        { connector: '|', raw: 'jq ".items[]"' },
        { connector: '&&', raw: 'echo $(date +%s)' },
        { connector: '||', raw: 'true' },
        { connector: ';', raw: 'ls -la' },
      ]);
    });

    it('classifies read, neutral, and mutating edit operations accurately', () => {
      expect(classifyShellSegment('ls -la /var/log 2>/dev/null').kind).toBe('read');
      expect(classifyShellSegment('git status --short').kind).toBe('read');
      expect(classifyShellSegment('kubectl -n prod get pods').kind).toBe('read');
      expect(classifyShellSegment('sed "s/foo/bar/g" notes.txt').kind).toBe('read');

      expect(classifyShellSegment('npm test').kind).toBe('neutral');
      expect(classifyShellSegment('cd apps/admin-web').kind).toBe('neutral');

      expect(classifyShellSegment('rm -rf dist/').kind).toBe('edit');
      expect(classifyShellSegment('sudo sed -i "s/a/b/g" /etc/app.conf').kind).toBe('edit');
      expect(classifyShellSegment('echo "token=1" > .env').kind).toBe('edit');
      expect(classifyShellSegment('kubectl delete pod api-0 -n prod').kind).toBe('edit');
      expect(classifyShellSegment('git push origin main --force').kind).toBe('edit');
      expect(classifyShellSegment('curl -X DELETE https://api.example.com/v1/items/1').kind).toBe('edit');
      expect(classifyShellSegment('sh -c "rm -f /tmp/stale"').kind).toBe('edit');
    });

    it('visibly escapes ANSI escape codes and Unicode Bidi Trojan-Source characters as \\uXXXX badges', () => {
      // Check Bidi range helper boundaries
      expect(isBidiTrojanCodePoint(0x202a)).toBe(true);
      expect(isBidiTrojanCodePoint(0x202e)).toBe(true);
      expect(isBidiTrojanCodePoint(0x2066)).toBe(true);
      expect(isBidiTrojanCodePoint(0x2069)).toBe(true);
      expect(isBidiTrojanCodePoint(0x0041)).toBe(false);

      const malicious =
        'cat log.txt && \u001b[31mrm\u001b[0m -rf \u202E/tmp/safe\u2066 && echo "\u001b]0;spoof\u0007ok"';
      const formatted = formatSemanticShellCommand(malicious);

      expect(formatted.segments).toHaveLength(3);
      expect(formatted.segments[0].kind).toBe('read');
      expect(formatted.segments[1].kind).toBe('edit');
      expect(formatted.segments[1].command).toBe('rm');
      expect(formatted.hasMutatingOps).toBe(true);
      expect(formatted.highestRisk).toBe('edit');
      expect(formatted.hasAnsiEscapes).toBe(true);
      expect(formatted.hasBidiOverrides).toBe(true);
      expect(formatted.securityFlags).toEqual(['ansi_escape', 'bidi_override']);

      // Escaped output contains visible \uXXXX markers and zero raw ESC or Bidi chars
      expect(formatted.segments[1].escaped).toContain('\\u001B[31m');
      expect(formatted.segments[1].escaped).toContain('\\u001B[0m');
      expect(formatted.segments[1].escaped).toContain('\\u202E');
      expect(formatted.segments[1].escaped).toContain('\\u2066');
      expect(formatted.formattedText).not.toContain('\u001b');
      expect(formatted.formattedText).not.toContain('\u202E');
      expect(formatted.formattedText).not.toContain('\u2066');

      const bidiTokens = formatted.segments[1].tokens.filter((tok) => tok.kind === 'bidi');
      expect(bidiTokens.map((tok) => tok.text)).toEqual(['\\u202E', '\\u2066']);
      expect(bidiTokens.map((tok) => tok.codePoint)).toEqual(['U+202E', 'U+2066']);

      const oscCheck = tokenizeShellSafety('\u001b]8;;https://evil.example\u0007click');
      expect(oscCheck.hasAnsiEscapes).toBe(true);
      expect(oscCheck.escaped).toContain('\\u001B]8;;https://evil.example\\u0007');
    });
  });

  // ── 4. InlineGuardrailNoticeCard ─────────────────────────────────────────
  describe('InlineGuardrailNoticeCard', () => {
    const alternatives: GuardrailSafeAlternative[] = [
      {
        id: 'dry-run',
        label: 'Run dry-run diff first',
        prompt: 'Run `kubectl diff -f deploy.yaml` to inspect changes without modifying prod.',
        description: 'Read-only preview',
      },
      {
        id: 'staging',
        label: 'Target staging namespace',
        prompt: 'Apply this change to the staging namespace first and verify pod health.',
      },
    ];

    it('renders calm amber shield card with policy pill, blocked tool, timestamp, and Try instead chips', () => {
      vi.useFakeTimers();
      const onSelectAlternative = vi.fn();
      const onViewPolicy = vi.fn();
      const onRequestException = vi.fn();

      render(
        wrap(
          <InlineGuardrailNoticeCard
            policyId="POL-PROD-MUTATION-04"
            policyName="Production write guard"
            reason="Direct deletion in production namespace requires dry-run verification first."
            blockedToolName="shell.exec"
            blockedAt="2026-12-26T12:00:00Z"
            alternatives={alternatives}
            onSelectAlternative={onSelectAlternative}
            onViewPolicy={onViewPolicy}
            onRequestException={onRequestException}
          />,
        ),
      );

      expect(screen.getByTestId('inline-guardrail-notice-card').getAttribute('role')).toBe('status');
      expect(screen.getByTestId('guardrail-policy-id').textContent).toContain('POL-PROD-MUTATION-04');
      expect(screen.getByTestId('guardrail-blocked-tool').textContent).toContain('shell.exec');
      expect(screen.getByTestId('guardrail-blocked-at').textContent).toBe(
        formatDateTime('2026-12-26T12:00:00Z'),
      );

      const chips = screen.getAllByTestId('guardrail-alternative-chip');
      expect(chips).toHaveLength(2);

      fireEvent.click(chips[0]);
      expect(onSelectAlternative).toHaveBeenCalledWith(alternatives[0].prompt, alternatives[0]);
      expect(chips[0].getAttribute('data-prefilled')).toBe('true');
      expect(chips[0].textContent).toContain('Prefilled');

      act(() => {
        vi.advanceTimersByTime(1700);
      });
      expect(chips[0].getAttribute('data-prefilled')).toBe('false');

      fireEvent.click(screen.getByTestId('guardrail-view-policy'));
      expect(onViewPolicy).toHaveBeenCalledWith('POL-PROD-MUTATION-04');

      fireEvent.click(screen.getByTestId('guardrail-request-exception'));
      expect(onRequestException).toHaveBeenCalledWith('POL-PROD-MUTATION-04');
    });

    it('honors disabled state and renders Chinese copy in zh locale', async () => {
      await setLanguage('zh');
      const onSelectAlternative = vi.fn();
      render(
        wrap(
          <InlineGuardrailNoticeCard
            policyId="POL-SEC-01"
            reason="禁止直接导出明文凭据。"
            alternatives={alternatives}
            onSelectAlternative={onSelectAlternative}
            disabled
          />,
        ),
      );

      expect(screen.getByTestId('inline-guardrail-notice-card').textContent).toContain(
        '改用以下安全方案',
      );
      const chips = screen.getAllByTestId('guardrail-alternative-chip');
      expect((chips[0] as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(chips[0]);
      expect(onSelectAlternative).not.toHaveBeenCalled();
    });
  });

  // ── 5. ContextBoundaryDivider ────────────────────────────────────────────
  describe('ContextBoundaryDivider', () => {
    it('renders dashed separator with preserved constraints count and delegates View Summary / Fork before cut', () => {
      const onViewSummary = vi.fn();
      const onForkBeforeCut = vi.fn();

      render(
        wrap(
          <ContextBoundaryDivider
            variant="compacted"
            cutBeforeStepSeq={14}
            foldedStepCount={12}
            preservedConstraintCount={3}
            savedTokens={18_450}
            onViewSummary={onViewSummary}
            onForkBeforeCut={onForkBeforeCut}
          />,
        ),
      );

      expect(screen.getByRole('separator')).toBeTruthy();
      const badge = screen.getByTestId('context-boundary-constraints-badge');
      expect(badge.textContent).toContain('3 constraints preserved');
      expect(badge.style.fontVariantNumeric).toBe('tabular-nums');
      expect(screen.getByTestId('context-boundary-folded-count').textContent).toContain('12 steps folded');
      expect(screen.getByTestId('context-boundary-saved-tokens').textContent).toContain('18,450 tokens saved');

      fireEvent.click(screen.getByTestId('context-boundary-view-summary'));
      expect(onViewSummary).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId('context-boundary-fork-before-cut'));
      expect(onForkBeforeCut).toHaveBeenCalledWith(14);
    });

    it('toggles inline summary panel when summaryText is provided without onViewSummary', async () => {
      await setLanguage('zh');
      render(
        wrap(
          <ContextBoundaryDivider
            variant="shadowed"
            preservedConstraintCount={2}
            preservedConstraints={['不得修改生产数据库', '保持 API 向后兼容']}
            summaryText="已归档前 10 轮日志排查记录，保留核心根因结论。"
            compactedAt="2026-12-26T14:20:00Z"
          />,
        ),
      );

      expect(screen.getByTestId('context-boundary-divider').textContent).toContain('上下文窗口已截断');
      expect(screen.getByTestId('context-boundary-constraints-badge').textContent).toContain('保留 2 项约束');
      expect(screen.queryByTestId('context-boundary-summary-panel')).toBeNull();

      const toggleBtn = screen.getByTestId('context-boundary-view-summary');
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');

      fireEvent.click(toggleBtn);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      const panel = screen.getByTestId('context-boundary-summary-panel');
      expect(panel.textContent).toContain('已归档前 10 轮日志排查记录');
      expect(panel.textContent).toContain('不得修改生产数据库');
      expect(panel.textContent).toContain(formatDateTime('2026-12-26T14:20:00Z'));

      fireEvent.click(toggleBtn);
      expect(screen.queryByTestId('context-boundary-summary-panel')).toBeNull();
    });
  });

  // ── 6. useDynamicFaviconBadge ────────────────────────────────────────────
  describe('useDynamicFaviconBadge', () => {
    function FaviconHarness(props: UseDynamicFaviconBadgeOptions) {
      const state = useDynamicFaviconBadge(props);
      return (
        <div
          data-testid="favicon-state"
          data-status={state.status}
          data-active={String(state.active)}
          data-color={state.badgeColor ?? ''}
        />
      );
    }

    it('resolves priority order waiting_approval > running > unread > idle', () => {
      expect(resolveFaviconBadgeStatus({ counts: { unread: 3 } })).toBe('unread');
      expect(resolveFaviconBadgeStatus({ counts: { running: 1, unread: 3 } })).toBe('running');
      expect(
        resolveFaviconBadgeStatus({ counts: { waitingApproval: 1, running: 2, unread: 3 } }),
      ).toBe('waiting_approval');
      expect(resolveFaviconBadgeStatus({ counts: { waitingApproval: 0, running: 0, unread: 0 } })).toBe('idle');
      expect(resolveFaviconBadgeStatus({ status: 'running', counts: { waitingApproval: 2 } })).toBe('running');
    });

    it('updates existing <link rel="icon"> with semantic SVG dot and restores original on idle and unmount', () => {
      const originalLink = document.createElement('link');
      originalLink.setAttribute('rel', 'icon');
      originalLink.setAttribute('type', 'image/svg+xml');
      originalLink.setAttribute('href', '/acf-fox.svg');
      document.head.appendChild(originalLink);

      const { rerender, unmount } = render(<FaviconHarness status="running" />);
      expect(originalLink.getAttribute('data-acf-badge-status')).toBe('running');
      expect(decodeURIComponent(originalLink.getAttribute('href') ?? '')).toContain(
        FAVICON_BADGE_COLORS.running,
      );

      rerender(<FaviconHarness status="waiting_approval" />);
      expect(originalLink.getAttribute('data-acf-badge-status')).toBe('waiting_approval');
      expect(decodeURIComponent(originalLink.getAttribute('href') ?? '')).toContain(
        FAVICON_BADGE_COLORS.waiting_approval,
      );

      rerender(<FaviconHarness status="unread" />);
      expect(originalLink.getAttribute('data-acf-badge-status')).toBe('unread');
      expect(decodeURIComponent(originalLink.getAttribute('href') ?? '')).toContain(
        FAVICON_BADGE_COLORS.unread,
      );

      // Returning to idle restores exact original href
      rerender(<FaviconHarness status="idle" />);
      expect(originalLink.getAttribute('href')).toBe('/acf-fox.svg');
      expect(originalLink.getAttribute('data-acf-badge-status')).toBeNull();

      // Re-activate then unmount -> restores exact original href
      rerender(<FaviconHarness counts={{ waitingApproval: 2 }} />);
      expect(originalLink.getAttribute('data-acf-badge-status')).toBe('waiting_approval');
      expect(originalLink.getAttribute('data-acf-badge-count')).toBe('2');

      unmount();
      expect(originalLink.getAttribute('href')).toBe('/acf-fox.svg');
      expect(originalLink.getAttribute('data-acf-badge-status')).toBeNull();
    });

    it('creates and removes temporary <link rel="icon"> cleanly when none existed initially', () => {
      expect(document.querySelector('link[rel~="icon"]')).toBeNull();
      const { rerender, unmount } = render(<FaviconHarness status="running" />);
      const created = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
      expect(created).not.toBeNull();
      expect(created?.getAttribute('href')).toBe(buildBadgedFaviconDataUri('running', 0));

      rerender(<FaviconHarness status="running" enabled={false} />);
      expect(document.querySelector('link[rel~="icon"]')).toBeNull();

      rerender(<FaviconHarness status="unread" enabled />);
      expect(document.querySelector('link[rel~="icon"]')).not.toBeNull();

      unmount();
      expect(document.querySelector('link[rel~="icon"]')).toBeNull();
    });
  });

  // ── 7. Static Guard Assertions across all 6 new files ────────────────────
  describe('Static design-system & guard invariants', () => {
    const SRC_ROOT = resolve(__dirname, '..');
    const COMPONENT_FILES = [
      'components/workbench/TurnBranchPicker.tsx',
      'components/workbench/TurnRegenerateMenu.tsx',
      'components/workbench/InlineGuardrailNoticeCard.tsx',
      'components/workbench/ContextBoundaryDivider.tsx',
    ];
    const ALL_NEW_FILES = [
      ...COMPONENT_FILES,
      'components/workbench/semantic-shell-formatter.util.ts',
      'hooks/useDynamicFaviconBadge.ts',
    ];

    it('contains zero transition: all declarations across all 6 files', () => {
      for (const rel of ALL_NEW_FILES) {
        const src = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
        expect(src, `${rel} must never use transition: all`).not.toMatch(/transition\s*[:=][^;\n]*\ball\b/i);
      }
    });

    it('contains zero bare toLocaleString/toLocaleDateString calls', () => {
      for (const rel of ALL_NEW_FILES) {
        const src = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
        expect(src, `${rel} must use utils/timeFormat instead of bare toLocale*`).not.toMatch(
          /toLocale(String|DateString)\(/,
        );
      }
    });

    it('contains zero undefined t() literal keys', () => {
      for (const rel of ALL_NEW_FILES) {
        const src = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
        for (const m of src.matchAll(/\bt\(\s*(['"])([^'"]+)\1/g)) {
          const key = m[2];
          expect(key in zh, `${rel}: missing zh key ${key}`).toBe(true);
          expect(key in en, `${rel}: missing en key ${key}`).toBe(true);
        }
      }
    });

    it('honors prefersReducedMotion and avoids hardcoded white/bright surface backgrounds in UI components', () => {
      for (const rel of COMPONENT_FILES) {
        const src = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
        expect(src, `${rel} must check prefersReducedMotion`).toContain('prefersReducedMotion');
        expect(src, `${rel} must use --acf- / --cx- tokens instead of hardcoded #fff`).not.toMatch(
          /['"]#fff(?:fff)?['"]/i,
        );
      }
    });
  });
});
