/**
 * R30 shared workbench-ui primitives — render + contract assertions.
 *
 * Level: unit / jsdom (no real browser, no real CSS cascade). tokens.css is
 * asserted by reading the source file because jsdom does not load app CSS.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  WorkbenchEmptyState,
  WorkbenchKbd,
  WorkbenchSessionMeta,
  WorkbenchStatusDot,
} from '@autocodeflow/workbench-ui';
import ShortcutHelpModal from '../components/ShortcutHelpModal';

const REPO_ROOT = join(__dirname, '../../../..');
const COMPONENT_DIR = join(REPO_ROOT, 'packages/workbench-ui/src/components');
const TOKENS_CSS = readFileSync(
  join(REPO_ROOT, 'packages/workbench-ui/src/styles/tokens.css'),
  'utf-8',
);
const INDEX_TS = readFileSync(
  join(REPO_ROOT, 'packages/workbench-ui/src/index.ts'),
  'utf-8',
);

const R30_MARKER = 'R30 Shared Workbench Primitives';
const NEW_PRIMITIVE_FILES = [
  'WorkbenchStatusDot.tsx',
  'WorkbenchSessionMeta.tsx',
  'WorkbenchKbd.tsx',
  'WorkbenchEmptyState.tsx',
] as const;
const DOT_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;

afterEach(() => cleanup());

describe('WorkbenchStatusDot', () => {
  it('renders data-slot/data-tone/data-pulse/data-size with safe defaults', () => {
    const { container } = render(<WorkbenchStatusDot />);
    const dot = container.querySelector('[data-slot="wb-status-dot"]');
    expect(dot).toBeTruthy();
    expect(dot?.getAttribute('data-tone')).toBe('neutral');
    expect(dot?.getAttribute('data-pulse')).toBe('false');
    expect(dot?.getAttribute('data-size')).toBe('md');
    expect(dot?.getAttribute('aria-hidden')).toBe('true');
    expect(dot?.classList.contains('wb-status-dot')).toBe(true);
    expect(dot?.querySelector('.wb-status-dot-core')).toBeTruthy();
    expect(dot?.querySelector('.wb-status-dot-pulse')).toBeNull();
  });

  it('exposes each supported tone through data-tone', () => {
    for (const tone of DOT_TONES) {
      const { container, unmount } = render(<WorkbenchStatusDot tone={tone} />);
      expect(
        container.querySelector('[data-slot="wb-status-dot"]')?.getAttribute('data-tone'),
      ).toBe(tone);
      unmount();
    }
  });

  it('maps pulse and size to data attributes plus semantic layers', () => {
    const { container } = render(
      <WorkbenchStatusDot tone="danger" pulse size="lg" className="extra" data-testid="dot" />,
    );
    const dot = container.querySelector('[data-testid="dot"]');
    expect(dot?.getAttribute('data-pulse')).toBe('true');
    expect(dot?.getAttribute('data-size')).toBe('lg');
    expect(dot?.classList.contains('wb-status-dot')).toBe(true);
    expect(dot?.classList.contains('extra')).toBe(true);
    expect(dot?.querySelector('.wb-status-dot-pulse')).toBeTruthy();
    expect(dot?.querySelector('.wb-status-dot-core')).toBeTruthy();
  });
});

describe('WorkbenchSessionMeta', () => {
  it('renders the four structural slots in order', () => {
    const { container } = render(
      <WorkbenchSessionMeta
        dot={<WorkbenchStatusDot tone="success" />}
        statusText="Running"
        time="12:34"
        trailing={<span>3</span>}
        className="extra"
      />,
    );
    const meta = container.querySelector('[data-slot="wb-session-meta"]');
    expect(meta).toBeTruthy();
    expect(meta?.classList.contains('wb-session-meta')).toBe(true);
    expect(meta?.classList.contains('extra')).toBe(true);
    const slots = Array.from(meta?.querySelectorAll('[data-slot^="wb-session-meta-"]') ?? []).map(
      (el) => el.getAttribute('data-slot'),
    );
    expect(slots).toEqual([
      'wb-session-meta-dot',
      'wb-session-meta-status',
      'wb-session-meta-time',
      'wb-session-meta-trailing',
    ]);
    expect(meta?.textContent).toBe('Running12:343');
    expect(
      meta?.querySelector('[data-slot="wb-session-meta-dot"] [data-slot="wb-status-dot"]'),
    ).toBeTruthy();
  });

  it('omits absent slots', () => {
    const { container } = render(<WorkbenchSessionMeta time="12:34" />);
    const meta = container.querySelector('[data-slot="wb-session-meta"]');
    expect(meta?.textContent).toBe('12:34');
    expect(meta?.querySelector('[data-slot="wb-session-meta-dot"]')).toBeNull();
    expect(meta?.querySelector('[data-slot="wb-session-meta-status"]')).toBeNull();
    expect(meta?.querySelector('[data-slot="wb-session-meta-trailing"]')).toBeNull();
  });

  it('declares tabular numerals on .wb-session-meta', () => {
    expect(TOKENS_CSS).toMatch(/\.wb-session-meta\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
  });
});

describe('WorkbenchKbd', () => {
  it('renders a kbd element with data-slot="wb-kbd" and forwards props', () => {
    const { container } = render(
      <WorkbenchKbd className="extra" aria-label="shortcut">
        Ctrl K
      </WorkbenchKbd>,
    );
    const kbd = container.querySelector('kbd[data-slot="wb-kbd"]');
    expect(kbd).toBeTruthy();
    expect(kbd?.textContent).toBe('Ctrl K');
    expect(kbd?.classList.contains('wb-kbd')).toBe(true);
    expect(kbd?.classList.contains('extra')).toBe(true);
    expect(kbd?.getAttribute('aria-label')).toBe('shortcut');
  });
});

describe('WorkbenchEmptyState', () => {
  it('renders icon/title/description/action slots', () => {
    const { container } = render(
      <WorkbenchEmptyState
        icon={<svg data-testid="glyph" />}
        title="Nothing here"
        description="Pick another session."
        action={<button type="button">Retry</button>}
        className="extra"
      />,
    );
    const root = container.querySelector('[data-slot="wb-empty-state"]');
    expect(root).toBeTruthy();
    expect(root?.classList.contains('wb-empty-state')).toBe(true);
    expect(root?.classList.contains('extra')).toBe(true);
    const slots = Array.from(root?.querySelectorAll('[data-slot^="wb-empty-state-"]') ?? []).map(
      (el) => el.getAttribute('data-slot'),
    );
    expect(slots).toEqual([
      'wb-empty-state-icon',
      'wb-empty-state-title',
      'wb-empty-state-description',
      'wb-empty-state-action',
    ]);
    expect(root?.querySelector('[data-slot="wb-empty-state-icon"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('renders an empty structural shell with no built-in copy', () => {
    const { container } = render(<WorkbenchEmptyState />);
    const root = container.querySelector('[data-slot="wb-empty-state"]');
    expect(root?.textContent).toBe('');
    expect(root?.children.length).toBe(0);
  });
});

describe('ShortcutHelpModal uses the shared WorkbenchKbd', () => {
  it('renders every keycap as <kbd data-slot="wb-kbd"> with the original keycap style', () => {
    render(<ShortcutHelpModal open onOpenChange={vi.fn()} />);
    const kbds = document.querySelectorAll('kbd[data-slot="wb-kbd"]');
    expect(kbds.length).toBe(17);
    const ctrlK = screen.getByText('Ctrl K');
    expect(ctrlK.tagName).toBe('KBD');
    expect(ctrlK.getAttribute('data-slot')).toBe('wb-kbd');
    expect(ctrlK.classList.contains('wb-kbd')).toBe(true);
    // Style parity: tokens.css is route-scoped, so the antd-token keycap style stays inline.
    const style = (ctrlK as HTMLElement).style;
    expect(style.display).toBe('inline-block');
    expect(style.minWidth).toBe('38px');
    expect(style.padding).toBe('1px 8px');
    expect(style.textAlign).toBe('center');
    expect(style.fontSize).toBe('12px');
    expect(style.lineHeight).toBe('20px');
    expect(style.borderRadius).toBe('6px');
    expect(style.borderBottomWidth).toBe('2px');
    expect(document.querySelectorAll('kbd').length).toBe(kbds.length);
  });
});

describe('tokens.css new primitive namespaces', () => {
  const appended = TOKENS_CSS.slice(TOKENS_CSS.indexOf(R30_MARKER));

  it('appends a dedicated section defining all four namespaces in both themes', () => {
    expect(TOKENS_CSS.indexOf(R30_MARKER)).toBeGreaterThan(-1);
    expect(appended).toContain(':root {');
    expect(appended).toContain('[data-theme="dark"] {');
    for (const prefix of ['--wb-dot-', '--wb-session-meta-', '--wb-kbd-', '--wb-empty-']) {
      expect(appended).toContain(prefix);
    }
    for (const token of [
      '--wb-dot-neutral:',
      '--wb-dot-info:',
      '--wb-dot-success:',
      '--wb-dot-warning:',
      '--wb-dot-danger:',
      '--wb-session-meta-fg:',
      '--wb-kbd-border:',
      '--wb-kbd-bg:',
      '--wb-kbd-fg:',
      '--wb-empty-title-fg:',
      '--wb-empty-description-fg:',
    ]) {
      expect(appended.split(token).length - 1, `${token} should be defined in light and dark`).toBe(
        2,
      );
    }
  });

  it('new primitives depend only on the new namespaces (no legacy token pollution)', () => {
    const refs = Array.from(appended.matchAll(/var\((--[a-z0-9-]+)/g), (match) => match[1]);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref, `unexpected legacy token dependency ${ref}`).toMatch(
        /^--wb-(dot|session-meta|kbd|empty)-/,
      );
    }
    expect(appended).not.toMatch(
      /(?:^|[\s{;])--(?:(?:surface|text|border|status|accent|ui-text|divider|window-control|wb-space|wb-radius|wb-shadow|wb-motion|wb-easing|wb-leading|wb-font)-[a-z0-9-]+|focus-ring|ui-font-size)\s*:/,
    );
  });

  it('leaves the legacy token declarations intact', () => {
    expect(TOKENS_CSS.split('--surface-card:').length - 1).toBe(2);
    expect(TOKENS_CSS.split('--accent-soft:').length - 1).toBe(2);
    expect(TOKENS_CSS.split('--focus-ring:').length - 1).toBe(2);
    expect(TOKENS_CSS.split('--status-info-solid-bg:').length - 1).toBe(2);
    expect(TOKENS_CSS).toContain('--accent-soft: rgba(79, 70, 229, 0.09);');
    expect(TOKENS_CSS).toContain('--surface-card: #ffffff;');
    expect(TOKENS_CSS).toContain('--focus-ring: #4f46e5;');
    expect(TOKENS_CSS).toContain('--focus-ring: #818cf8;');
  });

  it('defines semantic rules for all four primitives', () => {
    for (const selector of [
      '.wb-status-dot {',
      '.wb-session-meta {',
      '.wb-kbd {',
      '.wb-empty-state {',
    ]) {
      expect(TOKENS_CSS).toContain(selector);
    }
    expect(TOKENS_CSS).toMatch(/\.wb-status-dot\[data-tone="info"\]/);
    expect(TOKENS_CSS).toMatch(/\.wb-status-dot\[data-size="lg"\]/);
    expect(TOKENS_CSS).toContain('.wb-status-dot-pulse');
    expect(TOKENS_CSS).toMatch(/prefers-reduced-motion/);
  });
});

describe('workbench-ui export surface stays append-only', () => {
  it('keeps every pre-existing export line and adds the four new primitives', () => {
    for (const legacyLine of [
      "export { ResizableHandle } from './components/ResizableHandle';",
      "export { WindowControls } from './components/WindowControls';",
      "export { WorkspaceBadge } from './components/WorkspaceBadge';",
    ]) {
      expect(INDEX_TS).toContain(legacyLine);
    }
    for (const name of [
      'WorkbenchStatusDot',
      'WorkbenchSessionMeta',
      'WorkbenchKbd',
      'WorkbenchEmptyState',
    ]) {
      expect(INDEX_TS).toContain(`export { ${name} } from './components/${name}';`);
    }
    const firstNewExport = Math.min(
      ...['WorkbenchStatusDot', 'WorkbenchSessionMeta', 'WorkbenchKbd', 'WorkbenchEmptyState'].map(
        (name) => INDEX_TS.indexOf(`export { ${name} }`),
      ),
    );
    expect(INDEX_TS.indexOf("export { WorkspaceBadge }")).toBeLessThan(firstNewExport);
  });
});

describe('shared primitive sources stay framework-light', () => {
  it('imports only react (no lucide, no Tailwind/CSS framework) and never touches ResizableHandle', () => {
    for (const file of NEW_PRIMITIVE_FILES) {
      const source = readFileSync(join(COMPONENT_DIR, file), 'utf-8');
      const imports = Array.from(source.matchAll(/from\s+['"]([^'"]+)['"]/g), (match) => match[1]);
      expect(imports, file).toEqual(['react']);
      expect(source, file).not.toContain('ResizableHandle');
      expect(source, file).not.toContain('@apply');
      expect(source, file).not.toContain('lucide-react');
      for (const match of source.matchAll(/className="([^"]+)"/g)) {
        expect(match[1], `${file} static className should be semantic wb-*`).toMatch(/^wb-/);
      }
    }
  });

  it('contains no CJK business copy', () => {
    for (const file of NEW_PRIMITIVE_FILES) {
      const source = readFileSync(join(COMPONENT_DIR, file), 'utf-8');
      expect(source, file).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });
});
