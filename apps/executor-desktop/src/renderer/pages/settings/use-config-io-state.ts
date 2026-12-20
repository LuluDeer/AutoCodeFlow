import type { Dispatch, SetStateAction } from 'react';
import type { RendererLocale } from '../../i18n';
import { ltForLocale } from '../../local-agent/texts';
import { listText } from '../config/config-source';
import { useConfigIo } from '../config/use-config-io';
import type { ConfigRecord, Translate } from './types';

/** 配置导入/导出/诊断/更新这一组副作用从主状态里隔离，保持单文件体积。 */
export function useConfigIoState(input: {
  locale: RendererLocale;
  t: Translate;
  languageChanges: (before: unknown, after: unknown) => boolean;
  setAutoLaunch: Dispatch<SetStateAction<boolean>>;
  refreshPyEnv: () => void;
  setForm: Dispatch<SetStateAction<ConfigRecord>>;
  setSavedForm: Dispatch<SetStateAction<ConfigRecord>>;
  setAllowedAppsText: Dispatch<SetStateAction<string>>;
  setAllowedDomainsText: Dispatch<SetStateAction<string>>;
  setFieldErrors: Dispatch<SetStateAction<Record<string, string>>>;
  setClampNotice: Dispatch<SetStateAction<Record<string, string>>>;
  setTestResult: Dispatch<SetStateAction<{ ok: boolean; message: string } | null>>;
  savedUiLanguage: unknown;
  onReload: () => void;
}) {
  const { locale, t, onReload } = input;
  return useConfigIo({
    t,
    updateCheckTexts: {
      initiated: t('cfg.gen.checkInitiated'),
      upToDate: (version: string) => ltForLocale(locale, 'cfgx.checkUpToDate', version),
      unsupportedInstall: t('cfg.gen.updateUnsupportedInstall'),
      unsupportedSentinel: 'UPDATER_UNSUPPORTED_INSTALL',
      unsignedDarwin: t('cfg.gen.updateUnsignedDarwin'),
      unsignedSentinel: 'UPDATER_UNSIGNED_DARWIN',
    },
    setAutoLaunch: input.setAutoLaunch,
    refreshPyEnv: input.refreshPyEnv,
    applyImportedConfig: (cfg) => {
      input.setForm(cfg);
      input.setSavedForm(cfg);
      input.setAllowedAppsText(listText(cfg.agentAllowedApps));
      input.setAllowedDomainsText(listText(cfg.agentAllowedDomains));
      input.setFieldErrors({});
      input.setClampNotice({});
      input.setTestResult(null);
      if (input.languageChanges(input.savedUiLanguage, cfg.uiLanguage)) {
        onReload();
        return { kind: 'reload' };
      }
      return { kind: 'applied' };
    },
  });
}

export type ConfigIoState = ReturnType<typeof useConfigIoState>;
