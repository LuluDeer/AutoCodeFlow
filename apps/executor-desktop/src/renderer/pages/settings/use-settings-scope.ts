import { useCallback, useEffect, useRef, useState } from 'react';
import { callBridge, isBridgeReady, NEWER_CLIENT } from './bridge';
import { DEFAULT_TARGETS, normalizeTargets, type SettingsTarget } from './extension-model';
import type { Translate } from './types';

export interface SettingsScopeState {
  targets: SettingsTarget[];
  scopeId: string;
  setScopeId: (id: string) => void;
  scope: SettingsTarget;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

/** 作用域列表可缺席：缺桥时保留本地用户 + 两个最近工作区 + 远程只读占位。 */
export function useSettingsScope(t: Translate): SettingsScopeState {
  const [targets, setTargets] = useState<SettingsTarget[]>(() => DEFAULT_TARGETS.map((item) => ({ ...item })));
  const [scopeId, setScopeId] = useState('local-user');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const reload = useCallback(async () => {
    if (!isBridgeReady(['listSettingsTargets'])) {
      setError(tRef.current('settings.scope.newerClient'));
      setTargets(DEFAULT_TARGETS.map((item) => ({ ...item })));
      return;
    }
    setLoading(true);
    setError(null);
    const result = await callBridge<unknown>('listSettingsTargets');
    if (!result.ok) {
      setError(result.error === NEWER_CLIENT
        ? tRef.current('settings.scope.newerClient')
        : tRef.current('settings.ext.failed'));
      setTargets(DEFAULT_TARGETS.map((item) => ({ ...item })));
    } else {
      setTargets(normalizeTargets(result.data));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const scope = targets.find((target) => target.id === scopeId) ?? targets[0] ?? DEFAULT_TARGETS[0];
  return { targets, scopeId, setScopeId, scope, loading, error, reload };
}
