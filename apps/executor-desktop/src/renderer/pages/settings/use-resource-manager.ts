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

export type ResourceNoticeKind = 'ok' | 'error' | 'warn';

/** 扩展分区操作提示：失败必须是 alert/危险 tone，不能沿用成功绿。 */
export interface ResourceNotice {
  kind: ResourceNoticeKind;
  text: string;
  /** 失败时保留原操作，供错误条上的「重试」按钮重放（成功提示不带）。 */
  retry?: () => void;
}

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
  const [notice, setNotice] = useState<ResourceNotice | null>(null);
  const [busy, setBusy] = useState<BridgeMethod | null>(null);
  const [editing, setEditing] = useState<ResourceItem | null>(null);
  /** 新增态：还没有任何条目可编辑，必须与「未打开表单」区分开。 */
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<ResourceDraft>({ name: '', description: '', config: '' });
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [trustedIds, setTrustedIds] = useState<string[]>(readTrustedIds);
  const tRef = useRef(t);
  tRef.current = t;
  const scopeId = scope?.id ?? '';
  const scopeKind = scope?.kind ?? '';
  const scopeLabel = scope?.label ?? '';
  /** 异步回调里判断「结果是否仍属于当前作用域」，避免 A 的响应写进 B。 */
  const scopeIdRef = useRef(scopeId);
  scopeIdRef.current = scopeId;
  /** 列表请求序号：作用域切换/重复刷新时让旧响应失效。 */
  const reloadSeqRef = useRef(0);
  const prevScopeIdRef = useRef(scopeId);
  /** 重试按钮要重放「当前草稿」而不是失败那一刻的旧闭包。 */
  const saveDraftRef = useRef<() => Promise<void>>(async () => {});

  // 作用域切换：A 的编辑草稿、删除确认与提示都不能带进 B（否则一保存就写错作用域）。
  useEffect(() => {
    if (prevScopeIdRef.current === scopeId) return;
    prevScopeIdRef.current = scopeId;
    reloadSeqRef.current += 1;
    setEditing(null);
    setAdding(false);
    setDraft({ name: '', description: '', config: '' });
    setConfirmId(null);
    setNotice(null);
  }, [scopeId]);

  const reload = useCallback(async () => {
    const seq = reloadSeqRef.current + 1;
    reloadSeqRef.current = seq;
    const targetScope = scopeId;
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
    const result = await callBridge<unknown>(methods.list, targetScope ? [targetScope] : []);
    // 作用域已切换（或有更新的列表请求）：旧响应不得覆盖新作用域的数据。
    if (seq !== reloadSeqRef.current || targetScope !== scopeIdRef.current) return;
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

  function report(result: { ok: boolean }, okKey: string, retry?: () => void): void {
    setNotice(result.ok
      ? { kind: 'ok', text: tRef.current(okKey) }
      : { kind: 'error', text: tRef.current('settings.ext.failed'), retry });
  }

  function openAdd(): void {
    setEditing(null);
    setAdding(true);
    setDraft({ name: '', description: '', config: '' });
    setNotice(null);
  }

  function openEdit(item: ResourceItem): void {
    if (needsTrust(item)) {
      setNotice({ kind: 'warn', text: tRef.current('settings.ext.trustRequired') });
      return;
    }
    setEditing(item);
    setAdding(false);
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
    const targetScope = scopeId;
    setBusy(save);
    const payload = resourcePayload(editing, draft);
    const result = await callBridge(save, targetScope ? [payload, targetScope] : [payload]);
    // 作用域已切走：草稿/结果都属于旧作用域，不能把成功/失败提示写到新页。
    if (scopeIdRef.current !== targetScope) { setBusy(null); return; }
    report(result, 'settings.ext.saved', () => { void saveDraftRef.current(); });
    setBusy(null);
    if (result.ok) {
      setEditing(null);
      setAdding(false);
      await reload();
    }
  }

  async function remove(item: ResourceItem): Promise<void> {
    const removeMethod = methods.delete;
    if (!removeMethod || needsTrust(item)) return;
    const targetScope = scopeId;
    setBusy(removeMethod);
    const result = await callBridge(removeMethod, targetScope ? [item.id, targetScope] : [item.id]);
    if (scopeIdRef.current !== targetScope) { setBusy(null); setConfirmId(null); return; }
    report(result, 'settings.ext.deleted', () => { void remove(item); });
    setBusy(null);
    // 失败时保留删除确认条：用户可直接重试，不必重新找到条目。
    if (result.ok) { setConfirmId(null); await reload(); }
  }

  saveDraftRef.current = saveDraft;

  async function toggle(item: ResourceItem, enabled: boolean): Promise<void> {
    if (needsTrust(item)) {
      setNotice({ kind: 'warn', text: tRef.current('settings.ext.trustRequired') });
      return;
    }
    const targetScope = scopeId;
    if (kind === 'plugins' && methods.enable) {
      setBusy(methods.enable);
      const result = await callBridge(methods.enable, targetScope ? [item.id, enabled, targetScope] : [item.id, enabled]);
      if (scopeIdRef.current !== targetScope) { setBusy(null); return; }
      report(result, 'settings.ext.updated', () => { void toggle(item, enabled); });
      setBusy(null);
      if (result.ok) await reload();
      return;
    }
    if (!methods.save || !canAdd) return;
    setBusy(methods.save);
    const result = await callBridge(methods.save, targetScope
      ? [resourcePayload({ ...item, enabled }, {}), targetScope]
      : [resourcePayload({ ...item, enabled }, {})]);
    if (scopeIdRef.current !== targetScope) { setBusy(null); return; }
    report(result, 'settings.ext.updated', () => { void toggle(item, enabled); });
    setBusy(null);
    if (result.ok) await reload();
  }

  async function trust(item: ResourceItem): Promise<void> {
    const targetScope = scopeId;
    if (kind === 'hooks' && bridgeFunction('setHookTrust')) {
      setBusy('setHookTrust');
      const result = await callBridge('setHookTrust', targetScope
        ? [targetScope, item.id, true]
        : [item.id, true]);
      setBusy(null);
      if (scopeIdRef.current !== targetScope) return;
      if (!result.ok) {
        setNotice({
          kind: 'error',
          text: tRef.current('settings.ext.failed'),
          retry: () => { void trust(item); },
        });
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
    setNotice({ kind: 'ok', text: tRef.current('settings.ext.trusted') });
  }

  return {
    items, loading, error, notice, busy, editing, adding, draft, setDraft, confirmId,
    setConfirmId, canAdd, canDelete, canToggle, readOnly,
    openAdd, openEdit, saveDraft, remove, toggle, trust, needsTrust, reload,
    closeForm: () => { setEditing(null); setAdding(false); },
    clearNotice: () => setNotice(null),
  };
}

export type ResourceManager = ReturnType<typeof useResourceManager>;
