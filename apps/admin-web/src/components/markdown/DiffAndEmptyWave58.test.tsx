// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, type Declaration } from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../../i18n';
import * as clipboard from '../../utils/clipboard';
import { message as toastMessage } from '../../utils/toast';
import SideBySideDiffCard, {
  SideBySideDiffCard as NamedSideBySideDiffCard,
  extractPatchedCode,
  isDiffBlock,
  parseUnifiedDiff,
} from './SideBySideDiffCard';
import SmartEmptyStateCard, {
  SmartEmptyStateCard as NamedSmartEmptyStateCard,
} from '../common/SmartEmptyStateCard';

const SAMPLE_MULTI_HUNK_DIFF = [
  'diff --git a/src/retry.ts b/src/retry.ts',
  'index 1111111..2222222 100644',
  '--- a/src/retry.ts',
  '+++ b/src/retry.ts',
  '@@ -1,4 +1,5 @@ export function nextDelay',
  ' export function nextDelay(attempt: number): number {',
  '-  const base = 200;',
  '+  const base = 250;',
  '+  const cap = 5000;',
  '   return Math.min(base * 2 ** attempt, cap);',
  ' }',
  '@@ -14,3 +15,3 @@ export const DEFAULT_RETRIES',
  ' export const DEFAULT_RETRIES = 3;',
  '-export const JITTER_RATIO = 0.1;',
  '+export const JITTER_RATIO = 0.25;',
  '\\ No newline at end of file',
].join('\n');

const SAMPLE_MULTI_FILE_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,2 @@',
  '-export const a = 1;',
  '+export const a = 2;',
  ' export const keep = true;',
  'diff --git a/src/new.ts b/src/new.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/new.ts',
  '@@ -0,0 +1,2 @@',
  '+export const created = "yes";',
  '+export const version = 58;',
  'diff --git a/src/old.ts b/src/old.ts',
  'deleted file mode 100644',
  '--- a/src/old.ts',
  '+++ /dev/null',
  '@@ -1,1 +0,0 @@',
  '-export const legacy = true;',
].join('\n');

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
  vi.spyOn(toastMessage, 'success').mockImplementation(() => (() => {}) as never);
  vi.spyOn(toastMessage, 'error').mockImplementation(() => (() => {}) as never);
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* ============================================================================
 * 1. SideBySideDiffCard — Pure Parser & Patched Code Reconstruction
 * ============================================================================ */

describe('SideBySideDiffCard — isDiffBlock, parseUnifiedDiff & extractPatchedCode', () => {
  it('recognizes diff, patch, and udiff language tags regardless of case or whitespace', () => {
    expect(isDiffBlock('diff')).toBe(true);
    expect(isDiffBlock('patch')).toBe(true);
    expect(isDiffBlock('udiff')).toBe(true);
    expect(isDiffBlock('  UDIFF ')).toBe(true);
    expect(isDiffBlock('PATCH')).toBe(true);
    expect(isDiffBlock('typescript')).toBe(false);
    expect(isDiffBlock('chart')).toBe(false);
    expect(isDiffBlock('')).toBe(false);
  });

  it('exports both named and default component references', () => {
    expect(NamedSideBySideDiffCard).toBe(SideBySideDiffCard);
    expect(NamedSmartEmptyStateCard).toBe(SmartEmptyStateCard);
  });

  it('parses headers, multiple hunks, dual line numbers, and stats accurately', () => {
    const parsed = parseUnifiedDiff(SAMPLE_MULTI_HUNK_DIFF);
    expect(parsed.isMalformed).toBe(false);
    expect(parsed.stats).toEqual({
      additions: 3,
      deletions: 2,
      filesCount: 1,
    });
    expect(parsed.files).toHaveLength(1);

    const file = parsed.files[0];
    expect(file.displayPath).toBe('src/retry.ts');
    expect(file.changeType).toBe('modified');
    expect(file.hunks).toHaveLength(2);

    const h0 = file.hunks[0];
    expect(h0.oldStart).toBe(1);
    expect(h0.newStart).toBe(1);
    expect(h0.sectionHeading).toBe('export function nextDelay');
    expect(h0.lines[0]).toMatchObject({ kind: 'context', oldLine: 1, newLine: 1 });
    expect(h0.lines[1]).toMatchObject({ kind: 'remove', oldLine: 2, newLine: null });
    expect(h0.lines[2]).toMatchObject({ kind: 'add', oldLine: null, newLine: 2 });
    expect(h0.lines[3]).toMatchObject({ kind: 'add', oldLine: null, newLine: 3 });
    expect(h0.lines[4]).toMatchObject({ kind: 'context', oldLine: 3, newLine: 4 });

    const h1 = file.hunks[1];
    expect(h1.oldStart).toBe(14);
    expect(h1.newStart).toBe(15);
    expect(h1.lines[h1.lines.length - 1]).toMatchObject({
      kind: 'meta',
      content: '\\ No newline at end of file',
    });
  });

  it('parses multi-file diffs with added, modified, and deleted files', () => {
    const parsed = parseUnifiedDiff(SAMPLE_MULTI_FILE_DIFF);
    expect(parsed.isMalformed).toBe(false);
    expect(parsed.stats).toEqual({
      additions: 3,
      deletions: 2,
      filesCount: 3,
    });
    expect(parsed.files.map((f) => [f.displayPath, f.changeType])).toEqual([
      ['src/a.ts', 'modified'],
      ['src/new.ts', 'added'],
      ['src/old.ts', 'deleted'],
    ]);
  });

  it('supports bare hunkless +/- patches and keeps ---flag removals inside active hunks', () => {
    const bare = parseUnifiedDiff('const x = 1;\n-const y = 2;\n+const y = 3;\nconst z = 4;');
    expect(bare.isMalformed).toBe(false);
    expect(bare.stats).toEqual({ additions: 1, deletions: 1, filesCount: 1 });
    expect(extractPatchedCode(bare)).toBe('const x = 1;\nconst y = 3;\nconst z = 4;');

    const tripleDashRemoval = parseUnifiedDiff(
      [
        '--- a/args.txt',
        '+++ b/args.txt',
        '@@ -1,2 +1,2 @@',
        '--- legacy-flag',
        '+--modern-flag',
        ' keep',
      ].join('\n'),
    );
    expect(tripleDashRemoval.isMalformed).toBe(false);
    expect(tripleDashRemoval.stats).toEqual({ additions: 1, deletions: 1, filesCount: 1 });
    expect(extractPatchedCode(tripleDashRemoval)).toBe('--modern-flag\nkeep');
  });

  it('gracefully flags empty or malformed non-diff text without throwing', () => {
    const empty = parseUnifiedDiff('   \n  ');
    expect(empty.isMalformed).toBe(true);
    expect(empty.fallbackReason).toBe('empty');
    expect(empty.stats).toEqual({ additions: 0, deletions: 0, filesCount: 0 });
    expect(extractPatchedCode(empty)).toBe('');

    const prose = parseUnifiedDiff('Just a plain paragraph\nwith no diff headers or markers.');
    expect(prose.isMalformed).toBe(true);
    expect(prose.fallbackReason).toBe('no_diff_markers');
    expect(prose.files).toEqual([]);
    expect(extractPatchedCode(prose)).toBe('');

    const brokenHunk = parseUnifiedDiff('@@ broken hunk @@\nplain line');
    expect(brokenHunk.isMalformed).toBe(true);
    expect(brokenHunk.fallbackReason).toBe('invalid_hunk');
  });

  it('reconstructs clean post-patch code without +/- prefixes or headers', () => {
    const parsed = parseUnifiedDiff(SAMPLE_MULTI_HUNK_DIFF);
    expect(extractPatchedCode(parsed)).toBe(
      [
        'export function nextDelay(attempt: number): number {',
        '  const base = 250;',
        '  const cap = 5000;',
        '  return Math.min(base * 2 ** attempt, cap);',
        '}',
        'export const DEFAULT_RETRIES = 3;',
        'export const JITTER_RATIO = 0.25;',
      ].join('\n'),
    );

    const multi = parseUnifiedDiff(SAMPLE_MULTI_FILE_DIFF);
    const multiPatched = extractPatchedCode(multi);
    expect(multiPatched).toBe(
      [
        'export const a = 2;',
        'export const keep = true;',
        '',
        'export const created = "yes";',
        'export const version = 58;',
      ].join('\n'),
    );
    expect(multiPatched).not.toContain('legacy');
  });
});

/* ============================================================================
 * 2. SideBySideDiffCard — Interactive UI, Keyboard Toggles & Clipboard
 * ============================================================================ */

describe('SideBySideDiffCard — rendering, Unified/Split toggle, hunks & copy actions', () => {
  it('renders stats pills, dual gutters, toggles Unified/Split via click and arrow keys, and highlights inline changes', () => {
    render(<SideBySideDiffCard text={SAMPLE_MULTI_HUNK_DIFF} lang="patch" />);

    const card = screen.getByTestId('side-by-side-diff-card');
    expect(card.getAttribute('data-view-mode')).toBe('unified');
    expect(card.getAttribute('data-wrapped')).toBe('false');
    expect(screen.getByTestId('diff-stats-additions').textContent).toBe('+3');
    expect(screen.getByTestId('diff-stats-deletions').textContent).toBe('-2');
    expect(screen.getByTestId('diff-primary-title').textContent).toBe('src/retry.ts');
    expect(screen.getAllByTestId('diff-unified-table')).toHaveLength(2);

    // Toggle to Split via click
    const splitBtn = screen.getByTestId('diff-mode-split');
    fireEvent.click(splitBtn);
    expect(card.getAttribute('data-view-mode')).toBe('split');
    expect(splitBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('diff-split-table')).toHaveLength(2);

    // Inline character-level <mark> highlights modified substring (200 -> 250)
    const marks = card.querySelectorAll('mark');
    expect(marks.length).toBeGreaterThanOrEqual(2);

    // Toggle back to Unified via keyboard ArrowLeft
    fireEvent.keyDown(splitBtn, { key: 'ArrowLeft' });
    expect(card.getAttribute('data-view-mode')).toBe('unified');
    expect(screen.getByTestId('diff-mode-unified').getAttribute('aria-pressed')).toBe('true');

    // Toggle to Split via keyboard ArrowRight
    fireEvent.keyDown(screen.getByTestId('diff-mode-unified'), { key: 'ArrowRight' });
    expect(card.getAttribute('data-view-mode')).toBe('split');
  });

  it('supports collapsing/expanding individual hunks and toggling soft wrap', () => {
    render(<SideBySideDiffCard text={SAMPLE_MULTI_HUNK_DIFF} />);

    const firstHunkToggle = screen.getByTestId('diff-hunk-toggle-diff-f0-h0');
    expect(firstHunkToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId('diff-unified-table')).toHaveLength(2);

    // Collapse first hunk
    fireEvent.click(firstHunkToggle);
    expect(firstHunkToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('diff-hunk-summary-diff-f0-h0').textContent).toContain('+2 / -1');
    expect(screen.getAllByTestId('diff-unified-table')).toHaveLength(1);

    // Expand again
    fireEvent.click(firstHunkToggle);
    expect(firstHunkToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId('diff-unified-table')).toHaveLength(2);

    // Toggle soft wrap
    const wrapBtn = screen.getByTestId('diff-wrap-toggle');
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(wrapBtn);
    expect(wrapBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('side-by-side-diff-card').getAttribute('data-wrapped')).toBe('true');
  });

  it('copies raw patch and reconstructed patched code via copyText, handling clipboard failures', async () => {
    render(<SideBySideDiffCard text={SAMPLE_MULTI_HUNK_DIFF} />);

    fireEvent.click(screen.getByTestId('diff-copy-patch-btn'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith(SAMPLE_MULTI_HUNK_DIFF);
      expect(toastMessage.success).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByTestId('diff-copy-patched-btn'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenLastCalledWith(
        extractPatchedCode(parseUnifiedDiff(SAMPLE_MULTI_HUNK_DIFF)),
      );
    });

    vi.spyOn(clipboard, 'copyText').mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('diff-copy-patch-btn'));
    await waitFor(() => {
      expect(toastMessage.error).toHaveBeenCalled();
    });
  });

  it('renders graceful fallback on malformed diffs and renders bilingual zh/en copy cleanly', async () => {
    const { rerender } = render(<SideBySideDiffCard text="Not a unified diff at all" locale="en" />);
    const card = screen.getByTestId('side-by-side-diff-card');
    expect(card.getAttribute('data-malformed')).toBe('true');
    expect(screen.getByTestId('diff-malformed-fallback').textContent).toContain('Could not parse');
    expect(card.textContent).not.toMatch(/[：（）【】，。、；！？]/);

    // Copy raw fallback works
    fireEvent.click(screen.getByTestId('diff-copy-patch-btn'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith('Not a unified diff at all');
    });

    // Switch to zh locale on valid diff
    rerender(<SideBySideDiffCard text={SAMPLE_MULTI_HUNK_DIFF} locale="zh" />);
    expect(screen.getByTestId('diff-mode-unified').textContent).toBe('单栏');
    expect(screen.getByTestId('diff-mode-split').textContent).toBe('分栏');
    expect(screen.getByTestId('diff-copy-patched-btn').textContent).toBe('复制新代码');
  });
});

/* ============================================================================
 * 3. SmartEmptyStateCard — Action-Oriented Enterprise Empty State
 * ============================================================================ */

describe('SmartEmptyStateCard — actions, quickTips, compact mode & bilingual copy', () => {
  it('renders icon, title, description, primary/secondary actions, and string + clickable quickTips', () => {
    const onCreate = vi.fn();
    const onImport = vi.fn();
    const onDocs = vi.fn();
    const onTipClick = vi.fn();

    render(
      <SmartEmptyStateCard
        icon={<span data-testid="custom-empty-icon">*</span>}
        title="No workflows yet"
        description="Create your first automated pipeline or start from a verified template."
        primaryAction={{
          label: 'New Workflow',
          shortcutHint: 'N',
          onClick: onCreate,
        }}
        secondaryActions={[
          { label: 'Import YAML', onClick: onImport },
          { label: 'Read Guide', onClick: onDocs, disabled: true },
        ]}
        quickTips={[
          'Press Cmd+K to open the command palette anywhere.',
          {
            label: 'Try a sample pipeline',
            description: 'Pre-filled CI check with zero external secrets.',
            onClick: onTipClick,
          },
        ]}
        testId="workflows-empty"
      />,
    );

    const card = screen.getByTestId('workflows-empty');
    expect(card.getAttribute('data-compact')).toBe('false');
    expect(screen.getByTestId('custom-empty-icon')).toBeTruthy();
    expect(screen.getByTestId('workflows-empty-title').textContent).toBe('No workflows yet');
    expect(screen.getByTestId('workflows-empty-description').textContent).toContain(
      'verified template',
    );
    expect(card.textContent).not.toMatch(/[：（）【】，。、；！？]/);

    fireEvent.click(screen.getByTestId('workflows-empty-primary-action'));
    expect(onCreate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('workflows-empty-secondary-action-0'));
    expect(onImport).toHaveBeenCalledTimes(1);

    const disabledBtn = screen.getByTestId('workflows-empty-secondary-action-1') as HTMLButtonElement;
    expect(disabledBtn.disabled).toBe(true);
    fireEvent.click(disabledBtn);
    expect(onDocs).not.toHaveBeenCalled();

    // Plain tip + interactive tip
    expect(screen.getByTestId('workflows-empty-tip-0').textContent).toContain('Cmd+K');
    fireEvent.click(screen.getByTestId('workflows-empty-tip-1'));
    expect(onTipClick).toHaveBeenCalledTimes(1);
  });

  it('supports compact density, loading primary action, tone, and zh locale defaults', async () => {
    await setLanguage('zh');
    const onRetry = vi.fn();

    render(
      <SmartEmptyStateCard
        title="暂无运行记录"
        description="连接执行器并触发任务后，此处将实时展示执行轨迹。"
        primaryAction={{
          label: '正在同步',
          loading: true,
          onClick: onRetry,
        }}
        quickTips={['检查本地执行器心跳是否在线']}
        compact
        tone="warning"
      />,
    );

    const card = screen.getByTestId('smart-empty-state-card');
    expect(card.getAttribute('data-compact')).toBe('true');
    expect(card.getAttribute('data-tone')).toBe('warning');

    const primaryBtn = screen.getByTestId('smart-empty-state-card-primary-action') as HTMLButtonElement;
    expect(primaryBtn.disabled).toBe(true);
    expect(primaryBtn.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(primaryBtn);
    expect(onRetry).not.toHaveBeenCalled();

    expect(screen.getByTestId('smart-empty-state-card-tips').textContent).toContain('快速提示');
  });
});

/* ============================================================================
 * 4. Wave 58 Design System & Static Guard Compliance
 * ============================================================================ */

describe('Wave 58 FE-11 — CSS, Zero-Dep & Source Guardrail Invariants', () => {
  it('diff-and-empty-wave58.css has zero transition: all, explicit transition-property, dark tokens, and reduced-motion', () => {
    const cssPath = resolve(__dirname, 'diff-and-empty-wave58.css');
    const css = readFileSync(cssPath, 'utf-8');
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(withoutComments).not.toMatch(/transition\s*:\s*all\b/i);
    expect(withoutComments).not.toMatch(/transition-property\s*:\s*all\b/i);
    expect(css).toContain("html[data-theme='dark']");
    expect(css).toContain("[data-theme='dark']");
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('--acf-color-');

    const root = parse(css, { from: 'diff-and-empty-wave58.css' });
    const timingProps = new Set([
      'transition-duration',
      'transition-timing-function',
      'transition-delay',
    ]);
    const offenders: string[] = [];
    root.walkRules((rule) => {
      const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');
      const hasTiming = decls.some((d) => timingProps.has(d.prop.toLowerCase()));
      if (!hasTiming) return;
      const hasProperty = decls.some((d) => d.prop.toLowerCase() === 'transition-property');
      if (!hasProperty) offenders.push(rule.selector);
    });
    expect(offenders).toEqual([]);
  });

  it('Wave 58 components have zero bare toLocaleString/toLocaleDateString calls and zero external diff deps', () => {
    const files = [
      resolve(__dirname, 'SideBySideDiffCard.tsx'),
      resolve(__dirname, '../common/SmartEmptyStateCard.tsx'),
    ];
    for (const file of files) {
      const src = readFileSync(file, 'utf-8');
      expect(src, `${file} must not call toLocaleString/toLocaleDateString`).not.toMatch(
        /toLocale(String|DateString)\(/,
      );
      expect(src, `${file} must remain zero external diff dependency`).not.toMatch(
        /from\s+['"](?:diff|diff2html|jsdiff|react-diff-viewer[^'"]*|@git-diff-view[^'"]*)['"]/,
      );
    }
  });
});
