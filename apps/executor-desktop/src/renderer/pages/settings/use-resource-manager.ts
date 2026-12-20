import { useCallback, useEffect, useRef, useState } from 'react';
import { bridgeFunction, callBridge, isBridgeReady, NEWER_CLIENT, type BridgeMethod } from './bridge';
import {
  needsTrustConfirmation,
  normalizeResourceList,
  resourcePayload,
  type ResourceItem,
  type ResourceKind,
  type SettingsTarget,
} from './extension-model';
import type { Translate } from './types';

interface ResourceMethods {
  list: BridgeMethod;
  save?: BridgeMethod;
  delete?: BridgeMethod;
  enable?: BridgeMethod;
}

/** 与任务书的可选 bridge 方法一一对应；远端没有写通道，恒只读。 */
export const RESOURCE_METHODS: Record<ResourceKind, ResourceMethods> = {
  mcp: { list: 'listMcpServers', save: 'saveMcpServer', delete: 'deleteMcpServer' },
  plugins: { list: 'listPlugins', enable: 'setPluginEnabled' },
  skills: { list: 'listSkills', save: 'saveSkill', delete: 'deleteSkill' },
  commands: { list: 'listCommands', save: 'saveCommand', delete: 'deleteCommand' },
  hooks: { list: 'listHooks', save: 'saveHook', delete: 'deleteHook' },
  remote: { list: 'listSettingsTargets' },
};

export type ResourceDraft = Record<string, string>;

const TRUST_STORAGE_KEY = 'acf:settings:trusted-workspace-hooks';

/** 信任确认在 UI 侧持久化；后续 IPC 切片可改为服务端事实源，不影响本层契约。 */
function readTrustedIds(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(TRUST_STORAGE_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function targetItem(target: SettingsTarget): ResourceItem {
  return {
    id: target.id,
    name: target.label,
    description: '',
    enabled: true,
    status: 'active',
    error: '',
    source: target.kind,
    trusted: true,
    raw: { id: target.id, label: target.label, kind: target.kind },
  };
}

/** 单个扩展分区的全部列表/表单/删除确认/信任状态；桥缺失只降级不抛错。 */
export function useResourceManager(kind: ResourceKind, scope: SettingsTarget | null, t: Translate) {
  const methods = RESOURCE_METHODS[kind];
  const hasList = isBridgeReady([methods.list]);
  const canAdd = kind !== 'remote' && hasList && Boolean(methods.save);
  const canDelete = hasList && Boolean(methods.delete);
  const canToggle = kind === 'plugins'
    ? hasList && Boolean(methods.enable)
    : canAdd;
  const readOnly = kind === 'remote' || !hasList;

  const [items, setItems] = useState<ResourceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<BridgeMethod | null>(null);
  const [editing, setEditing] = useState<ResourceItem | null>(null);
  const [draft, setDraft] = useState<ResourceDraft>({ name: '', description: '', config: '' });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [trustedIds, setTrustedIds] = useState<string[]>(readTrustedIds);
  const tRef = useRef(t);
  tRef.current = t;
  const scopeId = scope?.id ?? '';
  const scopeKind = scope?.kind ?? '';
  const scopeLabel = scope?.label ?? '';

  const reload = useCallback(async () => {
    if (kind === 'remote') {
      setItems(scopeKind === 'remote' && scope ? [targetItem(scope)] : []);
      setError(null);
      return;
    }
    if (!hasList) {
      setError(tRef.current('settings.ext.newerClient'));
      setItems([]);
      return;
    }
    setLoading(true);
    setError(null);
    const result = await callBridge<unknown>(methods.list, scopeId ? [scopeId] : []);
    if (!result.ok) {
      setError(result.error === NEWER_CLIENT
        ? tRef.current('settings.ext.newerClient')
        : tRef.current('settings.ext.failed'));
      setItems([]);
    } else {
      setItems(normalizeResourceList(result.data));
    }
    setLoading(false);
  }, [kind, hasList, methods.list, scopeId, scopeKind, scopeLabel]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (kind !== 'hooks' || !bridgeFunction('listHookTrust')) return undefined;
    let alive = true;
    void callBridge<unknown>('listHookTrust', scopeId ? [scopeId] : []).then((result) => {
      if (!alive || !result.ok) return;
      setTrustedIds(Array.isArray(result.data) ? result.data.map(String) : []);
    });
    return () => { alive = false; };
  }, [kind, scopeId]);

  function needsTrust(item: ResourceItem): boolean {
    return needsTrustConfirmation(kind, scope, item) && !trustedIds.includes(item.id);
  }

  function report(result: { ok: boolean }, okKey: string): void {
    setNotice(tRef.current(result.ok ? okKey : 'settings.ext.failed'));
  }

  function openAdd(): void {
    setEditing(null);
    setDraft({ name: '', description: '', config: '' });
    setNotice(null);
  }

  function openEdit(item: ResourceItem): void {
    if (needsTrust(item)) {
      setNotice(tRef.current('settings.ext.trustRequired'));
      return;
    }
    setEditing(item);
    setDraft({
      name: item.name,
      description: item.description,
      config: typeof item.raw.config === 'string'
        ? item.raw.config
        : item.raw.config === undefined ? '' : JSON.stringify(item.raw.config),
    });
    setNotice(null);
  }

  async function saveDraft(): Promise<void> {
    const save = methods.save;
    if (!save || !canAdd) return;
    setBusy(save);
    const payload = resourcePayload(editing, draft);
    const result = await callBridge(save, scopeId ? [payload, scopeId] : [payload]);
    report(result, 'settings.ext.saved');
    setBusy(null);
    if (result.ok) {
      setEditing(null);
      await reload();
    }
  }

  async function remove(item: ResourceItem): Promise<void> {
    const removeMethod = methods.delete;
    if (!removeMethod || needsTrust(item)) return;
    setBusy(removeMethod);
    const result = await callBridge(removeMethod, scopeId ? [item.id, scopeId] : [item.id]);
    report(result, 'settings.ext.deleted');
    setBusy(null);
    setConfirmId(null);
    if (result.ok) await reload();
  }

  async function toggle(item: ResourceItem, enabled: boolean): Promise<void> {
    if (needsTrust(item)) {
      setNotice(tRef.current('settings.ext.trustRequired'));
      return;
    }
    if (kind === 'plugins' && methods.enable) {
      setBusy(methods.enable);
      const result = await callBridge(methods.enable, scopeId ? [item.id, enabled, scopeId] : [item.id, enabled]);
      report(result, 'settings.ext.updated');
      setBusy(null);
      if (result.ok) await reload();
      return;
    }
    if (!methods.save || !canAdd) return;
    setBusy(methods.save);
    const result = await callBridge(methods.save, scopeId
      ? [resourcePayload({ ...item, enabled }, {}), scopeId]
      : [resourcePayload({ ...item, enabled }, {})]);
    report(result, 'settings.ext.updated');
    setBusy(null);
    if (result.ok) await reload();
  }

  async function trust(item: ResourceItem): Promise<void> {
    if (kind === 'hooks' && bridgeFunction('setHookTrust')) {
      setBusy('setHookTrust');
      const result = await callBridge('setHookTrust', scopeId
        ? [scopeId, item.id, true]
        : [item.id, true]);
      setBusy(null);
      if (!result.ok) {
        setNotice(tRef.current('settings.ext.failed'));
        return;
      }
    }
    setTrustedIds((prev) => {
      if (prev.includes(item.id)) return prev;
      const next = [...prev, item.id];
      try {
        window.localStorage.setItem(TRUST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // 隐私模式/配额不足：本次会话内仍视为已信任。
      }
      return next;
    });
    setNotice(tRef.current('settings.ext.trusted'));
  }

  return {
    items, loading, error, notice, busy, editing, draft, setDraft, confirmId,
    setConfirmId, canAdd, canDelete, canToggle, readOnly,
    openAdd, openEdit, saveDraft, remove, toggle, trust, needsTrust, reload,
    closeForm: () => setEditing(null),
    clearNotice: () => setNotice(null),
  };
}

export type ResourceManager = ReturnType<typeof useResourceManager>;
