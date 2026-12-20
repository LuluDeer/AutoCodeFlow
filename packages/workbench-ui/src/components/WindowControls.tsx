import type { CSSProperties } from 'react';

export type WindowPlatform = 'darwin' | 'win32' | 'linux' | 'web';

export interface WindowControlsLabels {
  group?: string;
  minimize?: string;
  maximize?: string;
  restore?: string;
  close?: string;
}

export interface WindowControlsProps {
  /** Target host platform; `'web'` renders nothing. */
  platform?: WindowPlatform;
  /** Whether the window is currently maximized (switches maximize/restore icon and label). */
  isMaximized?: boolean;
  /** Triggered when the minimize button is clicked. */
  onMinimize?: () => void;
  /** Triggered when the maximize / restore button is clicked. */
  onToggleMaximize?: () => void;
  /** Triggered when the close button is clicked. */
  onClose?: () => void;
  /** Accessible labels and tooltips for each control button. */
  labels?: WindowControlsLabels;
  /**
   * When true on macOS (`platform="darwin"`), renders nothing so the host's native
   * `hiddenInset` traffic lights remain unobstructed.
   */
  hideOnDarwin?: boolean;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

const DEFAULT_LABELS: Required<WindowControlsLabels> = {
  group: 'Window controls',
  minimize: 'Minimize',
  maximize: 'Maximize',
  restore: 'Restore',
  close: 'Close',
};

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function MinimizeIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1.15" />
    </svg>
  );
}

function MaximizeIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1.15" />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path
        d="M3 3V1.5H8.5V7H7"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="miter"
      />
      <rect x="1.5" y="3" width="5.5" height="5.5" stroke="currentColor" strokeWidth="1.15" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path
        d="M1.75 1.75L8.25 8.25M8.25 1.75L1.75 8.25"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function WindowControls({
  platform = 'win32',
  isMaximized = false,
  onMinimize,
  onToggleMaximize,
  onClose,
  labels,
  hideOnDarwin = false,
  className,
  style,
  testId,
}: WindowControlsProps) {
  if (platform === 'web' || (platform === 'darwin' && hideOnDarwin)) {
    return null;
  }

  const resolvedLabels: Required<WindowControlsLabels> = {
    group: labels?.group ?? DEFAULT_LABELS.group,
    minimize: labels?.minimize ?? DEFAULT_LABELS.minimize,
    maximize: labels?.maximize ?? DEFAULT_LABELS.maximize,
    restore: labels?.restore ?? DEFAULT_LABELS.restore,
    close: labels?.close ?? DEFAULT_LABELS.close,
  };

  const maximizeLabel = isMaximized ? resolvedLabels.restore : resolvedLabels.maximize;

  if (platform === 'darwin') {
    return (
      <div
        role="group"
        aria-label={resolvedLabels.group}
        data-platform="darwin"
        data-testid={testId}
        className={joinClasses('wb-window-controls', 'wb-window-controls--darwin', className)}
        style={style}
      >
        <button
          type="button"
          className="wb-window-control-dot wb-window-control-dot--close"
          aria-label={resolvedLabels.close}
          title={resolvedLabels.close}
          onClick={onClose}
        />
        <button
          type="button"
          className="wb-window-control-dot wb-window-control-dot--minimize"
          aria-label={resolvedLabels.minimize}
          title={resolvedLabels.minimize}
          onClick={onMinimize}
        />
        <button
          type="button"
          className="wb-window-control-dot wb-window-control-dot--maximize"
          aria-label={maximizeLabel}
          title={maximizeLabel}
          onClick={onToggleMaximize}
        />
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={resolvedLabels.group}
      data-platform={platform}
      data-testid={testId}
      className={joinClasses('wb-window-controls', className)}
      style={style}
    >
      <button
        type="button"
        className="wb-window-control-btn"
        aria-label={resolvedLabels.minimize}
        title={resolvedLabels.minimize}
        onClick={onMinimize}
      >
        <MinimizeIcon />
      </button>
      <button
        type="button"
        className="wb-window-control-btn"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={onToggleMaximize}
      >
        {isMaximized ? <RestoreIcon /> : <MaximizeIcon />}
      </button>
      <button
        type="button"
        className="wb-window-control-btn wb-window-control-btn--close"
        aria-label={resolvedLabels.close}
        title={resolvedLabels.close}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
