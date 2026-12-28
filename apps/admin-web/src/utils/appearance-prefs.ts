/**
 * Wave 58 FE-10 — Workspace Appearance Ergonomics Preference Engine
 * (inspired by R7 + R14).
 *
 * Manages persisted UI ergonomics preferences (density, contrast, reduced
 * motion, and code font scale) with strict schema validation, SSR / private
 * browsing fallback, clean `document.documentElement` `data-*` projection
 * (never touching `data-theme`), startup hydration, and cross-tab `storage`
 * synchronization.
 */

export const APPEARANCE_PREFS_STORAGE_KEY = 'acf.workspace.appearance.v1';
export const APPEARANCE_PREFS_CHANGE_EVENT = 'acf:workspace-appearance-change';

export const APPEARANCE_DENSITIES = ['compact', 'comfortable', 'spacious'] as const;
export const APPEARANCE_CONTRASTS = ['standard', 'high'] as const;
export const APPEARANCE_REDUCED_MOTIONS = ['system', 'reduce'] as const;
export const APPEARANCE_CODE_SCALES = ['sm', 'md', 'lg'] as const;

export type AppearanceDensity = (typeof APPEARANCE_DENSITIES)[number];
export type AppearanceContrast = (typeof APPEARANCE_CONTRASTS)[number];
export type AppearanceReducedMotion = (typeof APPEARANCE_REDUCED_MOTIONS)[number];
export type AppearanceCodeFontScale = (typeof APPEARANCE_CODE_SCALES)[number];

export interface WorkspaceAppearancePrefs {
  density: AppearanceDensity;
  contrast: AppearanceContrast;
  reducedMotion: AppearanceReducedMotion;
  codeFontScale: AppearanceCodeFontScale;
}

export const CODE_FONT_SCALE_PX: Readonly<Record<AppearanceCodeFontScale, number>> = Object.freeze({
  sm: 12,
  md: 13,
  lg: 14,
});

export const DEFAULT_APPEARANCE_PREFS: Readonly<WorkspaceAppearancePrefs> = Object.freeze({
  density: 'comfortable',
  contrast: 'standard',
  reducedMotion: 'system',
  codeFontScale: 'md',
});

export interface AppearanceApplyOptions {
  storage?: Storage | null;
  doc?: Document | null;
  view?: Window | null;
}

export interface AppearanceSyncOptions {
  view?: Window | null;
  doc?: Document | null;
  storage?: Storage | null;
  /** Whether incoming cross-tab storage events should also update `documentElement`. Defaults to `true`. */
  applyToDocument?: boolean;
}

export function isValidDensity(value: unknown): value is AppearanceDensity {
  return value === 'compact' || value === 'comfortable' || value === 'spacious';
}

export function isValidContrast(value: unknown): value is AppearanceContrast {
  return value === 'standard' || value === 'high';
}

export function isValidReducedMotion(value: unknown): value is AppearanceReducedMotion {
  return value === 'system' || value === 'reduce';
}

export function isValidCodeFontScale(value: unknown): value is AppearanceCodeFontScale {
  return value === 'sm' || value === 'md' || value === 'lg';
}

/**
 * Validates and normalizes an untrusted preference payload into a complete
 * `WorkspaceAppearancePrefs` object, falling back per field to defaults.
 */
export function normalizeAppearancePrefs(raw: unknown): WorkspaceAppearancePrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_APPEARANCE_PREFS };
  }
  const record = raw as Record<string, unknown>;
  return {
    density: isValidDensity(record.density)
      ? record.density
      : DEFAULT_APPEARANCE_PREFS.density,
    contrast: isValidContrast(record.contrast)
      ? record.contrast
      : DEFAULT_APPEARANCE_PREFS.contrast,
    reducedMotion: isValidReducedMotion(record.reducedMotion)
      ? record.reducedMotion
      : DEFAULT_APPEARANCE_PREFS.reducedMotion,
    codeFontScale: isValidCodeFontScale(record.codeFontScale)
      ? record.codeFontScale
      : DEFAULT_APPEARANCE_PREFS.codeFontScale,
  };
}

export function areAppearancePrefsEqual(
  a: WorkspaceAppearancePrefs,
  b: WorkspaceAppearancePrefs,
): boolean {
  return (
    a.density === b.density &&
    a.contrast === b.contrast &&
    a.reducedMotion === b.reducedMotion &&
    a.codeFontScale === b.codeFontScale
  );
}

export function isDefaultAppearancePrefs(prefs: WorkspaceAppearancePrefs): boolean {
  return areAppearancePrefsEqual(prefs, DEFAULT_APPEARANCE_PREFS);
}

export function countCustomizedAppearancePrefs(prefs: WorkspaceAppearancePrefs): number {
  let count = 0;
  if (prefs.density !== DEFAULT_APPEARANCE_PREFS.density) count += 1;
  if (prefs.contrast !== DEFAULT_APPEARANCE_PREFS.contrast) count += 1;
  if (prefs.reducedMotion !== DEFAULT_APPEARANCE_PREFS.reducedMotion) count += 1;
  if (prefs.codeFontScale !== DEFAULT_APPEARANCE_PREFS.codeFontScale) count += 1;
  return count;
}

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveDocument(explicit?: Document | null): Document | null {
  if (explicit !== undefined) return explicit;
  if (typeof document === 'undefined') return null;
  return document;
}

function resolveWindow(explicit?: Window | null): Window | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === 'undefined') return null;
  return window;
}

function parseRawAppearanceJson(raw: string | null): WorkspaceAppearancePrefs {
  if (!raw) return { ...DEFAULT_APPEARANCE_PREFS };
  try {
    return normalizeAppearancePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_APPEARANCE_PREFS };
  }
}

/**
 * Safely reads persisted workspace appearance preferences from `localStorage`.
 * Returns defaults in SSR, private-browsing SecurityError, or malformed JSON cases.
 */
export function readAppearancePrefs(storage?: Storage | null): WorkspaceAppearancePrefs {
  const store = resolveStorage(storage);
  if (!store) return { ...DEFAULT_APPEARANCE_PREFS };
  try {
    return parseRawAppearanceJson(store.getItem(APPEARANCE_PREFS_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_APPEARANCE_PREFS };
  }
}

/**
 * Safely writes validated appearance preferences to `localStorage`.
 * Returns `true` when persisted, `false` when storage is unavailable or throws.
 */
export function writeAppearancePrefs(
  prefs: WorkspaceAppearancePrefs,
  storage?: Storage | null,
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  const normalized = normalizeAppearancePrefs(prefs);
  try {
    store.setItem(APPEARANCE_PREFS_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

/**
 * Safely removes persisted appearance preferences from `localStorage`.
 */
export function clearAppearancePrefs(storage?: Storage | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.removeItem(APPEARANCE_PREFS_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Projects validated preferences onto `document.documentElement` via scoped
 * `data-*` attributes without touching `data-theme` or `colorScheme`.
 */
export function applyAppearancePrefsToDocument(
  prefs: WorkspaceAppearancePrefs,
  doc?: Document | null,
): WorkspaceAppearancePrefs {
  const normalized = normalizeAppearancePrefs(prefs);
  const targetDoc = resolveDocument(doc);
  const root = targetDoc?.documentElement;
  if (!root) return normalized;

  root.setAttribute('data-density', normalized.density);
  root.setAttribute('data-contrast', normalized.contrast);
  root.setAttribute(
    'data-reduced-motion',
    normalized.reducedMotion === 'reduce' ? 'true' : 'false',
  );
  root.setAttribute('data-code-scale', normalized.codeFontScale);

  return normalized;
}

function dispatchIntraTabChange(
  prefs: WorkspaceAppearancePrefs,
  explicitView?: Window | null,
): void {
  const view = resolveWindow(explicitView);
  if (!view || typeof view.dispatchEvent !== 'function') return;
  try {
    const viewWithCustomEvent = view as Window & {
      CustomEvent?: typeof CustomEvent;
    };
    const EventCtor =
      typeof viewWithCustomEvent.CustomEvent === 'function'
        ? viewWithCustomEvent.CustomEvent
        : typeof CustomEvent === 'function'
          ? CustomEvent
          : null;
    if (!EventCtor) return;
    view.dispatchEvent(new EventCtor(APPEARANCE_PREFS_CHANGE_EVENT, { detail: prefs }));
  } catch {
    /* Non-DOM / restricted test view — ignore broadcast failure */
  }
}

/**
 * Persists, applies to `documentElement`, and broadcasts appearance preferences
 * within the current tab.
 */
export function setAppearancePrefs(
  next: WorkspaceAppearancePrefs,
  opts?: AppearanceApplyOptions,
): WorkspaceAppearancePrefs {
  const normalized = normalizeAppearancePrefs(next);
  writeAppearancePrefs(normalized, opts?.storage);
  applyAppearancePrefsToDocument(normalized, opts?.doc);
  dispatchIntraTabChange(normalized, opts?.view);
  return normalized;
}

/**
 * Clears stored overrides, restores defaults on `documentElement`, and notifies
 * same-tab subscribers.
 */
export function resetAppearancePrefs(opts?: AppearanceApplyOptions): WorkspaceAppearancePrefs {
  const defaults = { ...DEFAULT_APPEARANCE_PREFS };
  clearAppearancePrefs(opts?.storage);
  applyAppearancePrefsToDocument(defaults, opts?.doc);
  dispatchIntraTabChange(defaults, opts?.view);
  return defaults;
}

/**
 * Startup hydration helper — call once in `main.tsx` right alongside
 * `wireThemeSync()` to apply persisted ergonomic attributes before first render.
 */
export function hydrateAppearancePrefsOnBoot(opts?: {
  storage?: Storage | null;
  doc?: Document | null;
}): WorkspaceAppearancePrefs {
  const prefs = readAppearancePrefs(opts?.storage);
  return applyAppearancePrefsToDocument(prefs, opts?.doc);
}

/**
 * Subscribes to cross-tab `storage` events AND same-tab custom appearance
 * updates so all tabs and mounted surfaces stay in lockstep.
 * Returns an idempotent unsubscribe callback.
 */
export function subscribeAppearancePrefsSync(
  onChange: (prefs: WorkspaceAppearancePrefs) => void,
  opts?: AppearanceSyncOptions,
): () => void {
  const view = resolveWindow(opts?.view);
  if (!view || typeof view.addEventListener !== 'function') {
    return () => undefined;
  }

  const shouldApply = opts?.applyToDocument !== false;

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== APPEARANCE_PREFS_STORAGE_KEY) {
      return;
    }
    const next =
      event.key === null
        ? readAppearancePrefs(opts?.storage)
        : parseRawAppearanceJson(event.newValue);
    if (shouldApply) {
      applyAppearancePrefsToDocument(next, opts?.doc);
    }
    onChange(next);
  };

  const handleIntraTab = (event: Event) => {
    const custom = event as CustomEvent<unknown>;
    const next = normalizeAppearancePrefs(custom.detail);
    onChange(next);
  };

  view.addEventListener('storage', handleStorage);
  view.addEventListener(APPEARANCE_PREFS_CHANGE_EVENT, handleIntraTab);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    view.removeEventListener('storage', handleStorage);
    view.removeEventListener(APPEARANCE_PREFS_CHANGE_EVENT, handleIntraTab);
  };
}

/**
 * Bootstraps appearance hydration + background cross-tab `storage` syncing.
 * Mirrors `wireThemeSync()` for clean one-line integration in `main.tsx`.
 */
export function wireAppearanceSync(opts?: AppearanceApplyOptions): () => void {
  hydrateAppearancePrefsOnBoot({ storage: opts?.storage, doc: opts?.doc });
  return subscribeAppearancePrefsSync(() => undefined, {
    view: opts?.view,
    doc: opts?.doc,
    storage: opts?.storage,
    applyToDocument: true,
  });
}
