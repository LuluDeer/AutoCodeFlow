import React from 'react';
import { createRoot } from 'react-dom/client';
import { UI_LANGUAGE_DEFAULT } from '../main/ui-language';
import { resolveRendererLocale, setRendererLanguageSetting } from './i18n';
import {
  THEME_STORAGE_KEY,
  applyThemeAttribute,
  parseThemeMode,
  readStoredModeOrFallback,
  resolveTheme,
} from './theme/theme-mode';
import { applyStoredUiFontSize } from './theme/ui-font-size';
import { ipcErrorMessage } from './ipc-error';
import './styles/globals.css';
import './styles/desktop-motion-polish.css';
import './styles/needs-you.css';

// 启动即恢复界面字号：在 React 挂载与任何异步 IPC 之前同步写入根元素，
// 避免重启后先以 14px 默认值渲染、进设置页才生效的闪动。
applyStoredUiFontSize();

async function bootstrap(): Promise<void> {
  const container = document.getElementById('root')!;

  if (import.meta.env.DEV && !window.electronAPI) {
    const { installDevMockElectronApi } = await import('./dev-mock-api');
    installDevMockElectronApi();
  }

  let cfgTheme: unknown;
  try {
    const cfg = await window.electronAPI?.getConfig?.();
    setRendererLanguageSetting(cfg?.uiLanguage ?? UI_LANGUAGE_DEFAULT);
    cfgTheme = cfg?.theme;
  } catch {
    setRendererLanguageSetting(UI_LANGUAGE_DEFAULT);
  }

  const locale = resolveRendererLocale(() => navigator.language);
  document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';

  let themeStorage: Storage | null = null;
  try {
    themeStorage = window.localStorage;
  } catch {
    themeStorage = null;
  }
  const themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
  const applyTheme = (): void => {
    const mode = readStoredModeOrFallback(themeStorage, parseThemeMode(cfgTheme));
    const resolved = resolveTheme(mode, themeMedia.matches);
    applyThemeAttribute(document.documentElement, resolved);
    window.electronAPI?.applyTheme?.(resolved);
  };
  applyTheme();
  themeMedia.addEventListener('change', applyTheme);
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    applyTheme();
  });

  const [{ default: App }, { default: ErrorBoundary }] = await Promise.all([
    import('./App'),
    import('./components/ErrorBoundary'),
  ]);

  createRoot(container).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
}

void bootstrap().catch((err: unknown) => {
  const container = document.getElementById('root');
  if (container) {
    container.textContent = `Failed to load UI: ${ipcErrorMessage(err)}`;
  }
});
