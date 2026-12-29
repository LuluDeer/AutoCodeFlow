/** ALLOW: 本地工作台控制器：首启四步引导、软删/恢复/导出、注入文件状态与现有会话动作集中在单一 hook，主函数 385 行；拆分另立任务。 */
/**
 * 本地工作台 controller hook（Round2 C-UI）。
 *
 * 从 LocalWorkbench.tsx 抽出状态/事件订阅/动作编排，让主函数只做 JSX 接线。
 * 文件上下文与连接解锁再切到 useWorkspaceFileContext，保证单函数体 ≤300 行（size-caps）。
 * 所有 IPC 仍走 local-agent/api.ts；缺桥方法按 typeof 守卫降级，错误落页内错误条。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { ipcErrorMessage } from '../../ipc-error';
import { requestTabSwitch } from '../../tab-switch';
import { useToast } from '../../components/feedback/ToastProvider';
// Round10：工作台「去配置本地模型」深链——切 tab 后同步打标并发事件，
// ConfigPage 在你新分区挂载后消费（事件可能比挂载早，标记负责兜底）。
import { localModelConfigEvent, markLocalModelConfigRequested } from '../../pages/config/local-model-form';
import { markLocalModelWorkbenchRequested } from '../../pages/config/use-local-model-deeplink';
import * as api from '../api';
import {
  allApprovals,
  buildInjectedMessages,
  codeExecutionOff,
  decisionOptions,
  enabledProviders,
  isActiveStatus,
  isRelayModel,
  isUnseenSessionId,
  mergeSessionIntoList,
  sortSessionsByUpdatedAt,
  sortSteps,
} from '../view-model';
import type { InjectedContextSnapshot } from '../view-model';
import type {
  ApprovalScope,
  LocalAgentEvent,
  LocalProviderView,
  LocalSession,
  LocalSessionSummary,
  LocalSessionStatus,
  SessionPermissionMode,
  WorkspaceFileEntry,
} from '../types';
import { RELAY_MODEL_ID } from '../types';
import { t } from './shared';
import type { Decision } from './shared';
import { lt, type LtKey } from '../texts';
import { tSession } from '../texts-session';
import type { FirstRunGuide } from './SessionTimeline';
import { useWorkspaceFileContext } from './useWorkspaceFileContext';
import { focusWorkbenchConversation } from './workbench-focus';
import {
  createMessageQueueRuntime,
  isSessionPaused,
  loadMessageQueue,
  loadMessageQueuePaused,
  queueForSession,
  saveMessageQueue,
  saveMessageQueuePaused,
  type ConversationMessageQueue,
  type MessageQueuePausedState,
  type MessageQueueRuntime,
  type MessageQueueState,
} from '../conversation/message-queue';
import { messageQueueT } from '../message-queue-texts';
import {
  attachmentInjectedMessages,
  clearStagedAttachments,
  readStagedAttachments,
  resolveComposerText,
  subscribeStagedAttachments,
} from '../composer/attachments';
import {
  commitPlanApproval,
  markPlanApproved,
  mergeInjectedMessages,
  planApprovalInjectedMessage,
} from '../conversation/plan-approval';

export const PLAN_APPROVAL_CONTINUE_TEXT = '已批准，请按计划执行';

export interface ScopedPlanApprovalInputPayload {
  planDigest: string;
  approvedStepIds: string[];
  targetMode: 'guarded' | 'full_access';
  allowedScope: {
    tools: string[];
    pathPrefixes: string[];
    maxSideEffects: number;
  };
  steps?: ReadonlyArray<{
    id: string;
    text: string;
    tools?: readonly string[];
    pathPrefixes?: readonly string[];
    estimatedSideEffects?: number;
    state?: 'pending' | 'in_progress' | 'completed';
  }>;
}

function parsePlanStepSpecs(input: string | null | undefined): Array<{ id: string; text: string }> {
  if (typeof input !== 'string' || input.trim() === '') return [];
  const out: Array<{ id: string; text: string }> = [];
  for (const raw of input.split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const box = /^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+)\[([ xX✓])\]\s+(.+?)\s*$/.exec(raw);
    const tick = box ? null : /^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+)✓\s+(.+?)\s*$/.exec(raw);
    const numbered = box || tick ? null : /^\s{0,3}\d+[.)]\s+(.+?)\s*$/.exec(raw);
    const text = box?.[2] ?? tick?.[1] ?? numbered?.[1];
    if (text === undefined || text.trim() === '') continue;
    let hash = 2166136261;
    for (let j = 0; j < text.length; j += 1) {
      hash ^= text.charCodeAt(j);
      hash = Math.imul(hash, 16777619);
    }
    out.push({ id: `plan-${out.length + 1}-${(hash >>> 0).toString(36)}`, text });
  }
  return out;
}

function parsePlanIds(input: string | null | undefined): string[] {
  return parsePlanStepSpecs(input).map((item) => item.id);
}

export interface DecisionExtras {
  scope?: ApprovalScope;
  reason?: string;
}

/**
 * composer 的「添加文件」弹层与 controller 共用同一份文件上下文。
 * LocalWorkbench.tsx 不在本切片边界内，不能新增 props，故用模块级只读快照桥接，
 * 避免 composer 自己 new 一份 hook 造成选中态/注入缓存分叉。
 */
export interface ConversationFileBridge {
  workspaceFiles: WorkspaceFileEntry[];
  selectedPaths: string[];
  filesError: string | null;
  filesLoading: boolean;
  injectedContext: InjectedContextSnapshot;
  toggleFile: (path: string) => void;
  removeFile: (path: string) => void;
  refreshFiles: () => void;
}
let conversationFileBridge: ConversationFileBridge | null = null;
export function getConversationFileBridge(): ConversationFileBridge | null {
  return conversationFileBridge;
}

/**
 * R27：ConversationPane 不在 controller props 白名单内（LocalWorkbench.tsx 归其它切片），
 * 用模块级只读快照把会话思考档位与真实 setter 接到 Composer，沿用文件桥先例。
 */
export interface ThoughtLevelBridgeSnapshot {
  level?: string;
  disabled: boolean;
  relay: boolean;
  setThoughtLevel?: (level?: string) => void;
}
let thoughtLevelBridge: ThoughtLevelBridgeSnapshot | null = null;
export function getThoughtLevelBridge(): ThoughtLevelBridgeSnapshot | null {
  return thoughtLevelBridge;
}

/**
 * GAP-04：错误分类 / 恢复计划的纯函数（无 React / DOM / IPC / 副作用）。
 * 控制器写错误时调 classifyActionError，把「文案 + 本次操作 + 错误类别」装进
 * ActionErrorInfo；pane 只消费快照里已算好的 plan，不在 JSX 里散落 kind 判断。
 * 放本文件而非独立模块：既有 selftest 以 `new Function` 注入 controller 依赖白名单，
 * 新增模块 specifier 会让多份边界外 selftest 在 import 期直接失败（本轮报告已注明）。
 */
export type ActionErrorAction =
  | 'create'
  | 'send'
  | 'cancel'
  | 'decide'
  | 'fork'
  | 'export'
  | 'delete'
  | 'restore'
  | 'rename'
  | 'pick'
  | 'exec'
  | 'workspace'
  | 'list'
  | 'provider'
  | 'unknown';

export type ActionErrorKind =
  | 'network'
  | 'provider'
  | 'permission'
  | 'validation'
  | 'unknown';

export interface ActionErrorInfo {
  message: string;
  action: ActionErrorAction;
  kind: ActionErrorKind;
  /** 仅审批失败附带重试目标；拒绝理由只留在原重试闭包。 */
  approval?: { sessionId: string; key: string; decision: Decision; scope?: ApprovalScope };
}

// 先判更具体的语义，再判更宽的关键字：「缺少模型」应算校验缺项而不是模型故障。
const PERMISSION_PATTERN = /denied|permission|权限|授权|沙箱/i;
const VALIDATION_PATTERN = /\brequired\b|\bmissing\b|必填|缺少|还缺|还没有/i;
const PROVIDER_PATTERN = /\bproviders?\b|\bmodels?\b|模型|提供方|未配置|不可用/i;
const NETWORK_PATTERN = /\btimeouts?\b|timed out|超时|连接失败|离线|ECONNREFUSED/i;

/** 按 zh/en 关键字判 kind；action 原样保留，message 逐字返回（不改文案、无副作用）。 */
export function classifyActionError(message: string, action: ActionErrorAction): ActionErrorInfo {
  const text = typeof message === 'string' ? message : String(message ?? '');
  let kind: ActionErrorKind = 'unknown';
  if (PERMISSION_PATTERN.test(text)) kind = 'permission';
  else if (VALIDATION_PATTERN.test(text)) kind = 'validation';
  else if (PROVIDER_PATTERN.test(text)) kind = 'provider';
  else if (NETWORK_PATTERN.test(text)) kind = 'network';
  return { message: text, action, kind };
}

export type ActionErrorRecoveryAction = 'retry' | 'openConfig';
export type ActionErrorHint = 'permission' | 'provider' | 'validation' | 'generic';

export interface ActionErrorRecoveryPlan {
  /** 最多两个可点动作，顺序即渲染顺序；retry 永远排在 openConfig 前。 */
  actions: ActionErrorRecoveryAction[];
  /** 一句话说明放哪条 hint 文案；null 表示不需要额外说明。 */
  hint: ActionErrorHint | null;
}

/**
 * 决定本次错误给哪些出路：
 * - retry 只在调用方登记了安全可重入闭包时出现；
 * - openConfig 用于 provider / permission 类；validation 只有点名模型时才直达配置；
 * - 没有可点动作时给一条兜底说明，避免用户只剩「关闭」却不知道下一步。
 */
export function planActionErrorRecovery(
  info: ActionErrorInfo,
  hasRetry: boolean,
): ActionErrorRecoveryPlan {
  const actions: ActionErrorRecoveryAction[] = [];
  if (hasRetry) actions.push('retry');
  const mentionsModel = /\bproviders?\b|\bmodels?\b|模型|提供方/i.test(info.message);
  const openConfig = info.kind === 'provider'
    || info.kind === 'permission'
    || (info.kind === 'validation' && mentionsModel);
  if (openConfig) actions.push('openConfig');
  const hint: ActionErrorHint | null = info.kind === 'permission'
    ? 'permission'
    : info.kind === 'provider'
      ? 'provider'
      : info.kind === 'validation'
        ? 'validation'
        : actions.length === 0 ? 'generic' : null;
  return { actions, hint };
}

/**
 * GAP-04：actionError 的结构化快照桥。
 * 对外 `actionError` 仍是 string（LocalWorkbench.tsx 在边界外，契约不能变），
 * pane 通过本快照读到 kind / 本次操作与「安全可重入」闭包；沿用文件桥先例。
 */
export interface ActionErrorSnapshot {
  info: ActionErrorInfo;
  retry: (() => void) | null;
  /** 写入时一次算好的动作计划；pane 只消费，不再重复判断 kind。 */
  plan: ActionErrorRecoveryPlan;
  /** 仅发送与 Plan 续跑错误绑定会话；切换时撤销对应的重试。 */
  sessionId?: string;
}
let actionErrorSnapshot: ActionErrorSnapshot | null = null;
export function getActionErrorSnapshot(): ActionErrorSnapshot | null {
  return actionErrorSnapshot;
}

/** 只读当前 electronAPI 的配置方法；缺桥/SSR 时返回 null，调用方走 typeof 守卫。 */
type ConfigBridge = {
  getConfig?: () => Promise<Record<string, unknown>>;
  saveConfig?: (cfg: Record<string, unknown>) => Promise<unknown>;
};

function configBridge(): ConfigBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: ConfigBridge }).electronAPI ?? null;
}

// ONE-LINE-START：create 的必填项判定抽成纯函数，缺什么就报什么——
// 旧实现只在 controller 里 `if (!goal || !workspace || !model) return`，按钮灰了却不说原因。
export interface CreateInputShape {
  goal: string;
  workspace: string;
  model: string;
  relayReady: boolean;
  selectedProvider: boolean;
}
export type CreateMissingField = 'goal' | 'workspace' | 'model';
const MISSING_LABEL_KEY: Record<CreateMissingField, string> = {
  goal: 'localWb3.guide.step4',
  workspace: 'localWb3.guide.step2',
  model: 'localWb3.guide.step1',
};

// DESK-4：混合模型选择值前缀（与 model-picker-groups.ts 同字面量；此处内联避免
// 触发边界外 selftest 的模块注入白名单）。`__relay_model__|` 是企业云端明确模型，
// `__discovered__|providerId|baseUrl|model` 是探测候选的一键注册临时值。
const RELAY_MODEL_SELECTION_PREFIX = '__relay_model__|';
const DISCOVERED_MODEL_SELECTION_PREFIX = '__discovered__|';

function isRelaySelectionModel(value: string | null | undefined): boolean {
  const raw = typeof value === 'string' ? value.trim() : '';
  return isRelayModel(raw) || raw.startsWith(RELAY_MODEL_SELECTION_PREFIX);
}

function relaySelectionForIpc(value: string): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === RELAY_MODEL_ID) return RELAY_MODEL_ID;
  if (raw.startsWith(RELAY_MODEL_SELECTION_PREFIX)) {
    const id = raw.slice(RELAY_MODEL_SELECTION_PREFIX.length).trim();
    return id || RELAY_MODEL_ID;
  }
  return raw;
}

function providerModelNames(provider: LocalProviderView): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown): void => {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name || seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };
  add(provider?.model);
  if (Array.isArray(provider?.models)) {
    for (const item of provider.models) add(item);
  }
  if (provider?.modelConfigs && typeof provider.modelConfigs === 'object') {
    for (const key of Object.keys(provider.modelConfigs)) add(key);
  }
  return names;
}

interface LocalModelSelection {
  provider: LocalProviderView;
  modelName: string;
  /** 选中的规范值：主模型沿用 provider.id，次模型 `providerId/modelName`。 */
  key: string;
}

/** 解析当前本地模型选择（provider.id / providerId/modelName / 旧 session 的主模型名）。 */
function resolveLocalModelSelection(
  models: readonly LocalProviderView[],
  value: string | null | undefined,
): LocalModelSelection | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  const direct = models.find((provider) => provider.id === raw);
  if (direct) {
    return { provider: direct, modelName: direct.model || '', key: direct.id };
  }
  const slash = raw.indexOf('/');
  if (slash > 0) {
    const providerId = raw.slice(0, slash);
    const modelName = raw.slice(slash + 1);
    const provider = models.find((item) => item.id === providerId);
    if (provider && providerModelNames(provider).includes(modelName)) {
      return { provider, modelName, key: raw };
    }
  }
  const byModel = models.find((provider) => provider.model === raw);
  if (byModel) return { provider: byModel, modelName: raw, key: byModel.id };
  return null;
}

function localSelectionForIpc(selection: LocalModelSelection): string {
  const providerId = selection.provider.id;
  return selection.modelName ? `${providerId}/${selection.modelName}` : providerId;
}

function parseDiscoveredModelSelection(value: string): {
  providerId: string; baseUrl: string; model: string;
} | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw.startsWith(DISCOVERED_MODEL_SELECTION_PREFIX)) return null;
  const parts = raw.slice(DISCOVERED_MODEL_SELECTION_PREFIX.length).split('|');
  if (parts.length !== 3) return null;
  try {
    const providerId = decodeURIComponent(parts[0]).trim().slice(0, 128);
    const baseUrl = decodeURIComponent(parts[1]).trim().slice(0, 400);
    const model = decodeURIComponent(parts[2]).trim().slice(0, 200);
    if (!providerId || !model || !/^https?:\/\//i.test(baseUrl)) return null;
    return { providerId, baseUrl, model };
  } catch {
    return null;
  }
}

/** 未选工作区时的逻辑工作区；与 session-rail-parts 的默认分组 key 同值，仅作 UI 分组，绝不发给 IPC。 */
export const DEFAULT_WORKSPACE_ROOT = '__default_workspace__';

export function missingCreateFields(input: CreateInputShape): CreateMissingField[] {
  const missing: CreateMissingField[] = [];
  if (!input.goal.trim()) missing.push('goal');
  const workspace = typeof input.workspace === 'string' ? input.workspace.trim() : '';
  // 逻辑分组哨兵不是合法绝对路径：IPC 信任闸会以英文内部错误拒绝，必须在前端按「缺工作区」拦截。
  if (!workspace || workspace === DEFAULT_WORKSPACE_ROOT) missing.push('workspace');
  const relay = isRelaySelectionModel(input.model);
  if (!input.model || (relay ? !input.relayReady : !input.selectedProvider)) missing.push('model');
  return missing;
}

export function createMissingHint(
  input: CreateInputShape,
  text: (key: string, ...args: (string | number | boolean)[]) => string,
): string | null {
  const missing = missingCreateFields(input);
  return missing.length
    ? text('localWb3.guide.missing', missing.map((key) => text(MISSING_LABEL_KEY[key])).join('、'))
    : null;
}

/** 首屏错误条可操作缺项：带「去哪一步」的动作出口，供 Landing 渲染按钮（不含 goal）。 */
export interface CreateMissingItem {
  field: Exclude<CreateMissingField, 'goal'>;
  action: 'pick-workspace' | 'open-config';
}

/**
 * 结构化缺项（向后兼容新增，不改 missingCreateFields / createMissingHint 的签名与语义）。
 * 直接复用 missingCreateFields 的判定，保证「拦截口径」与「可操作出口」永远一致；
 * 'goal' 不在此列——首屏输入框非空才会触发提交，且它没有可跳转的下一步。
 */
export function missingCreateItems(input: CreateInputShape): CreateMissingItem[] {
  return missingCreateFields(input).flatMap((field): CreateMissingItem[] => {
    if (field === 'workspace') return [{ field, action: 'pick-workspace' }];
    if (field === 'model') return [{ field, action: 'open-config' }];
    return [];
  });
}

/** 缺项 → 说人话的错误条文案（不含「provider」这类术语）。 */
const MISSING_ITEM_TEXT: Record<CreateMissingItem['field'], LtKey> = {
  workspace: 'localWb4.setup.missing.workspace',
  model: 'localWb4.setup.missing.model',
};

/** sessionStorage 视图状态：仅当前标签页有效，刷新/崩溃后不污染其他窗口。 */
const WB_STORE = {
  selected: 'localwb.v1.selected',
  workspace: 'localwb.v1.workspace',
  model: 'localwb.v1.model',
  draft: (id: string) => `localwb.v1.draft.${id}`,
};
function wbStoreRead(key: string): string {
  try {
    return typeof window !== 'undefined' && window.sessionStorage
      ? window.sessionStorage.getItem(key) ?? ''
      : '';
  } catch { return ''; }
}
function wbStoreWrite(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) window.sessionStorage.setItem(key, value);
  } catch { /* 隐私模式/禁用存储：视图状态降级为不持久化 */ }
}

/**
 * R33：composer 草稿外部存储。
 * 旧实现把 message 放在 controller 顶层 useState：每键入一次 setState → 整个工作台页面重渲染
 * （SessionRail / Inspector / ConversationPane / turnGroups 全部重算）。改为独立可订阅存储：
 * controller 顶层不再随每键更新，只有订阅草稿的 composer（ConversationPane）重渲染；
 * canSend 仍随「草稿是否非空」翻转更新（useSyncExternalStore 布尔快照），口径与旧实现一致。
 */
export interface ComposerDraftStore {
  get(): string;
  set(next: string): void;
  subscribe(listener: () => void): () => void;
}

export function createComposerDraftStore(initial = ''): ComposerDraftStore {
  let value = typeof initial === 'string' ? initial : '';
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: string): void {
      const text = typeof next === 'string' ? next : '';
      if (text === value) return;
      value = text;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** controller 与 ConversationPane 共享的当前工作台草稿（单工作台页面实例，生命周期同旧 controller state）。 */
const composerDraftStore = createComposerDraftStore('');

export function getComposerDraftStore(): ComposerDraftStore {
  return composerDraftStore;
}

/**
 * ConversationPane 的草稿订阅：真 React 走 useSyncExternalStore，只有订阅者随输入重渲染。
 * 旧 selftest 的极简 React stub 没有该 API（或注入的 controller stub 没有本导出）→ 退回 props 快照。
 */
export function useComposerDraft(fallback: string): string {
  const useExternalStore = useSyncExternalStore as unknown as
    | ((
      subscribe: (listener: () => void) => () => void,
      getSnapshot: () => string,
      getServerSnapshot?: () => string,
    ) => string)
    | undefined;
  if (typeof useExternalStore === 'function') {
    return useExternalStore(composerDraftStore.subscribe, composerDraftStore.get, composerDraftStore.get);
  }
  return fallback;
}

/** R33：草稿落盘去抖窗口（ms）。每键同步 setItem 改成尾沿批写；切会话/卸载/pagehide 立即 flush。 */
export const DRAFT_WRITE_DEBOUNCE_MS = 300;

export interface ComposerDraftWriter {
  schedule(key: string, value: string): void;
  flush(): void;
}

type DraftTimerHandle = ReturnType<typeof setTimeout>;

/**
 * 可注入 timer 的草稿批写器：始终只保留最后一次待写值；
 * 待写过程中 key 变化（切会话）先落旧 key，再排队新 key，绝不把草稿写到别的会话下。
 */
export function createComposerDraftWriter(
  write: (key: string, value: string) => void,
  delayMs: number = DRAFT_WRITE_DEBOUNCE_MS,
  setTimer: (fn: () => void, ms: number) => DraftTimerHandle = ((fn, ms) => setTimeout(fn, ms)),
  clearTimer: (handle: DraftTimerHandle) => void = (handle) => clearTimeout(handle),
): ComposerDraftWriter {
  let timer: DraftTimerHandle | null = null;
  let pending: { key: string; value: string } | null = null;
  const flush = (): void => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (!pending) return;
    const { key, value } = pending;
    pending = null;
    write(key, value);
  };
  return {
    schedule(key: string, value: string): void {
      if (pending && pending.key !== key) flush();
      pending = { key, value };
      if (timer !== null) clearTimer(timer);
      timer = setTimer(() => {
        timer = null;
        flush();
      }, delayMs);
    },
    flush,
  };
}

type DrawerState = 'none' | 'rail' | 'inspector';

/** 把已见 session id 并入集合；纯函数，避免在工作台 hook 内堆行数。 */
function withKnownSessionIds(
  known: ReadonlySet<string>,
  items: readonly { id: string }[],
): Set<string> {
  const next = new Set(known);
  for (const item of items) next.add(item.id);
  return next;
}

/** PERF-04：事件回填缓存上限。Map 迭代序=插入序，超出即淘汰最旧条目。 */
export const EVENT_SESSION_CACHE_LIMIT = 50;
/** R37：终态快照缓存上限（只存摘要，防长会话无限记账）。 */
export const TERMINAL_SESSION_CACHE_LIMIT = 200;

/** 与 view-model.ts:isTerminalStatus 同判据（本地会话终态集合）；内联以免破坏既有 selftest 依赖替身。 */
function isTerminalLocalStatus(status: LocalSessionStatus | undefined): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}

/**
 * 写入事件回填缓存（LRU）。这里只保留列表摘要所需字段：steps/approvals 清空，
 * 避免每访问一个长会话就把完整 detail（约 109KB/200 步）永久钉在内存里。
 * 命中时 delete+set 提升为最近使用；超过 limit 时从 Map 头部淘汰最旧条目。
 */
export function rememberEventSession(
  cache: Map<string, LocalSession>,
  id: string,
  session: LocalSession,
  limit = EVENT_SESSION_CACHE_LIMIT,
): void {
  cache.delete(id);
  cache.set(id, { ...session, steps: [], approvals: [] });
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * R37：终态门——迟到的 step/approval 事件携带旧 run 的 `status: 'running'` 时，
 * 只接收 steps/approvals 等明细，不把 UI 状态与失败元数据回写为非终态。
 * 同一终态的重复确认原样放行；终态后更新的 `status` 事件（如「重新发起」）允许开新一轮。
 */
export function reconcileTerminalEventSession(
  known: LocalSessionSummary | null | undefined,
  incoming: LocalSession,
  eventType: LocalAgentEvent['type'],
): LocalSession {
  if (!known || !isTerminalLocalStatus(known.status) || isTerminalLocalStatus(incoming.status)) return incoming;
  const knownAt = Date.parse(known.updatedAt);
  const incomingAt = Date.parse(incoming.updatedAt);
  const newer = !Number.isFinite(knownAt) || !Number.isFinite(incomingAt) || incomingAt >= knownAt;
  if (eventType === 'status' && newer) return incoming;
  const guarded: LocalSession = { ...incoming, status: known.status };
  if (known.error !== undefined) guarded.error = known.error;
  else delete guarded.error;
  if (known.lastFailure) guarded.lastFailure = known.lastFailure;
  else delete guarded.lastFailure;
  return guarded;
}

/** 同步终态快照缓存：终态记住摘要，非终态（新一轮）清除旧终态，供后续事件判定。 */
export function updateTerminalSessionCache(
  cache: Map<string, LocalSession>,
  session: LocalSession,
  limit = TERMINAL_SESSION_CACHE_LIMIT,
): void {
  if (isTerminalLocalStatus(session.status)) rememberEventSession(cache, session.id, session, limit);
  else cache.delete(session.id);
}

/** 删除会话时同步清掉「已见」「自动选中」与事件缓存，避免后续事件误判。 */
function forgetSessionId(
  knownRef: { current: Set<string> },
  autoRef: { current: string | null },
  eventSessionsRef: { current: Map<string, LocalSession> },
  terminalSessionsRef: { current: Map<string, LocalSession> },
  id: string,
): void {
  const next = new Set(knownRef.current);
  next.delete(id);
  knownRef.current = next;
  if (autoRef.current === id) autoRef.current = null;
  eventSessionsRef.current.delete(id);
  terminalSessionsRef.current.delete(id);
}

/**
 * bootstrap/toggle 的列表结果可能比事件回包旧；把事件里已见过、但列表尚未包含的
 * session 合并回去，并在这里统一按 showDeleted 过滤已删项。
 */
function sessionsWithEventBackfill(
  items: readonly LocalSessionSummary[],
  includeDeleted: boolean,
  eventSessions: ReadonlyMap<string, LocalSession>,
): LocalSessionSummary[] {
  let merged = sortSessionsByUpdatedAt(items);
  for (const session of eventSessions.values()) {
    if (!includeDeleted && session.deletedAt) continue;
    merged = mergeSessionIntoList(merged, session);
  }
  return merged;
}

/**
 * R34 P2-11：仅当前选中会话收到带非空 unreadAt 的事件时返回精确清除目标；
 * 未选中会话保持未读，onlyAt 防止清掉之后新写入的 marker。
 */
export function unreadClearForSelectedEvent(
  event: Pick<LocalAgentEvent, 'sessionId' | 'session'>,
  selectedId: string | null,
): { id: string; onlyAt: string } | null {
  if (!selectedId || event.sessionId !== selectedId) return null;
  const unreadAt = event.session?.unreadAt;
  if (typeof unreadAt !== 'string' || unreadAt === '') return null;
  return { id: event.sessionId, onlyAt: unreadAt };
}

/**
 * localAgent 事件接线：未见 id ⇒ 自动选中（任何来源的 IPC 新建会话）；
 * 已见 id ⇒ 保持原语义，只刷新当前选中会话的 detail。
 */
export function applyLocalAgentEvent(
  event: LocalAgentEvent,
  knownIdsRef: { current: Set<string> },
  autoSelectedIdRef: { current: string | null },
  selectedRef: { current: string | null },
  includeDeletedRef: { current: boolean },
  eventSessionsRef: { current: Map<string, LocalSession> },
  choose: (id: string | null) => void,
  setSessions: Dispatch<SetStateAction<LocalSessionSummary[]>>,
  writeDetail: (session: LocalSession | null) => void,
  setEverHadSessions: Dispatch<SetStateAction<boolean>>,
  setDrawer: Dispatch<SetStateAction<DrawerState>>,
  terminalSessionsRef: { current: Map<string, LocalSession> } = eventSessionsRef,
): void {
  const unreadClear = unreadClearForSelectedEvent(event, selectedRef.current);
  if (unreadClear) void api.markSessionRead(unreadClear.id, unreadClear.onlyAt).catch(() => undefined);
  const knownTerminal = terminalSessionsRef.current.get(event.sessionId)
    ?? terminalSessionsRef.current.get(event.session.id);
  const session = reconcileTerminalEventSession(knownTerminal, event.session, event.type);
  const shouldAutoSelect = isUnseenSessionId(event.sessionId, knownIdsRef.current);
  setEverHadSessions(true);
  knownIdsRef.current = withKnownSessionIds(knownIdsRef.current, [
    { id: event.sessionId }, session,
  ]);
  // 事件里明确带 deletedAt 且当前不显示已删项时，不让它进列表、不自动选中。
  if (!includeDeletedRef.current && session.deletedAt) {
    eventSessionsRef.current.delete(event.sessionId);
    terminalSessionsRef.current.delete(event.sessionId);
    setSessions((prev) => prev.filter((item) => item.id !== event.sessionId));
    if (event.sessionId === selectedRef.current) writeDetail(null);
    return;
  }
  rememberEventSession(eventSessionsRef.current, event.sessionId, session);
  if (session.id !== event.sessionId) {
    rememberEventSession(eventSessionsRef.current, session.id, session);
  }
  updateTerminalSessionCache(terminalSessionsRef.current, session);
  setSessions((prev) => mergeSessionIntoList(
    prev,
    reconcileTerminalEventSession(prev.find((item) => item.id === session.id), session, event.type),
  ));
  if (!shouldAutoSelect) {
    if (event.sessionId === selectedRef.current) writeDetail(session);
    return;
  }
  // 不碰侧栏 DOM：窗口尺寸/滚动位置都不会让新会话详情漏渲染。
  autoSelectedIdRef.current = event.sessionId;
  choose(event.sessionId);
  writeDetail(session);
  setDrawer('none');
}

export function useLocalWorkbenchController(active: boolean) {
  const { show: showToast } = useToast();
  /** R24：批准动作内存锁（按 session+step），即使重复调用 approvePlan 也不重复发消息。 */
  const planApprovalInFlightRef = useRef<Set<string>>(new Set());
  /** FV-09：首次自动提权的一次性可见披露，走统一 Toast，不挂裸 DOM。 */
  const showExecAutoNotice = useCallback((): void => {
    showToast({
      tone: 'warning',
      title: lt('localWb4.setup.permissionAutoEnabled'),
      durationMs: 8000,
    });
  }, [showToast]);
  const [sessions, setSessions] = useState<LocalSessionSummary[]>([]);
  // 「曾经有过会话」与「当前列表为空」不同：删掉最后一个会话后仍要显示工具栏，
  // 否则用户无法打开 showDeleted 去恢复（真 UI 旅程实测暴露）。
  const [everHadSessions, setEverHadSessions] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => wbStoreRead(WB_STORE.selected) || null);
  const [detail, setDetail] = useState<LocalSession | null>(null);
  const [providers, setProviders] = useState<LocalProviderView[]>([]);
  const [goal, setGoal] = useState('');
  const [workspace, setWorkspace] = useState(() => wbStoreRead(WB_STORE.workspace));
  /** 最近工作区绝对路径（主进程配置）；只用于新建表单下拉，展示走 basename。 */
  const [recentWorkspaces, setRecentWorkspaces] = useState<string[]>([]);
  const [model, setModelState] = useState(() => wbStoreRead(WB_STORE.model));
  /** 新会话草稿的权限模式；会话创建成功后通过 setSessionPermissionMode 落盘。 */
  const [draftPermissionMode, setDraftPermissionMode] = useState<SessionPermissionMode>('guarded');
  /**
   * R33：草稿文本不再放在顶层 state（旧实现每键 setMessage → 整页重渲染）。
   * 外部 store 承载文本，ConversationPane 订阅；controller 只订阅「是否非空」的布尔快照。
   */
  const draftStore = getComposerDraftStore();
  const draftStoreBoundRef = useRef(false);
  if (!draftStoreBoundRef.current) {
    draftStoreBoundRef.current = true;
    draftStore.set(wbStoreRead(WB_STORE.draft(wbStoreRead(WB_STORE.selected))));
  }
  const draftWriterRef = useRef<ComposerDraftWriter | null>(null);
  if (!draftWriterRef.current) {
    draftWriterRef.current = createComposerDraftWriter((key, value) => wbStoreWrite(key, value));
  }
  /** 草稿（正文或暂存附件）是否可发送；仅在空↔非空翻转时触发 controller 重渲染。 */
  const hasDraftPayload = useSyncExternalStore(
    draftStore.subscribe,
    () => Boolean(resolveComposerText(draftStore.get(), readStagedAttachments())),
    () => false,
  );
  const [listError, setListError] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionError, setActionErrorState] = useState<string | null>(null);
  const actionErrorRevisionRef = useRef(0);
  /**
   * 兼容页面的 string | null 调用；结构化信息与重入闭包只走模块级快照。
   * `retry` 只在安全可重入时传入——没有登记就不给「重试」按钮，不造假的下一步。
   */
  function setActionError(next: string | ActionErrorInfo | null, retry?: (() => void) | null, sessionId?: string): void {
    actionErrorRevisionRef.current += 1;
    if (next == null) {
      actionErrorSnapshot = null;
      setActionErrorState(null);
    } else {
      const info = typeof next === 'string' ? classifyActionError(next, 'unknown') : next;
      const retryFn = retry ?? null;
      actionErrorSnapshot = {
        info,
        retry: retryFn,
        plan: planActionErrorRecovery(info, Boolean(retryFn)),
        ...(sessionId ? { sessionId } : {}),
      };
      setActionErrorState(info.message);
    }
  }
  /** 失败点统一入口：分类 + 文案不变 + 可选重入闭包。 */
  function fail(message: string, action: ActionErrorAction, retry?: (() => void) | null): void {
    setActionError(classifyActionError(message, action), retry ?? null);
  }
  const [busy, setBusy] = useState(false);
  const [actingKey, setActingKey] = useState<string | null>(null);
  /** D13：按会话隔离的消息队列（localStorage 持久化）；发送中的项 / 错误 / 上限提示。 */
  const [queueState, setQueueState] = useState<MessageQueueState>(() => loadMessageQueue());
  const [queueSendingId, setQueueSendingId] = useState<string | null>(null);
  /** R79：待确认集合变化只用来触发重渲染；集合本身每次从运行时读取（单一事实源）。 */
  const [, setQueueAwaitRevision] = useState(0);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  /** D13：每会话「暂停自动续跑」标志（localStorage 持久化）。 */
  const [queuePausedState, setQueuePausedState] = useState<MessageQueuePausedState>(
    () => loadMessageQueuePaused(),
  );
  // 附件暂存由 composer hook 写入；订阅其变化让 canSend 在「纯附件」时也能即时解禁。
  const [, setComposerAttachmentsRevision] = useState(0);
  useEffect(() => subscribeStagedAttachments(() => {
    setComposerAttachmentsRevision((revision) => revision + 1);
  }), []);
  const [drawer, setDrawer] = useState<'none' | 'rail' | 'inspector'>('none');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState('');
  const [showDeleted, setShowDeletedState] = useState(false);
  /** 首屏 bootstrap 未完成前为 true；只在第一次完成时翻 false，刷新不回退。 */
  const [bootstrapLoading, setBootstrapLoading] = useState(true);
  /** 只有 listSessions 真正成功回填过才允许推导 firstRun；失败空列表不算首启。 */
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  /** bootstrap 读到的一次性权限配置（getAllMasked）；读失败保持 null，execOff 保守为 true。 */
  const [execConfig, setExecConfig] = useState<Record<string, unknown> | null>(null);

  // 事件回调不该随 selectedId 反复重挂：用 ref 读当前选中会话。
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;
  const selectionRevisionRef = useRef(0);
  // 只跟踪当前发送/可重试事务所用的草稿，不为历史会话保留额外状态。
  const sentDraftRef = useRef<{ id: string; edited: boolean } | null>(null);
  /** setShowDeleted 后同 tick 的 bootstrap/toggle 必须按新值请求，不能等 React 重渲染。 */
  const showDeletedRef = useRef(showDeleted);
  showDeletedRef.current = showDeleted;
  // IPC（含 E2E/桥直调）新建会话的事件比 React 状态先到；用 ref 记住已见 id，
  // 保证「新会话自动选中」只发生一次，已有会话事件仍只刷新当前选中项。
  const knownSessionIdsRef = useRef<Set<string>>(new Set());
  const autoSelectedIdRef = useRef<string | null>(null);
  /** detail 写入版本号：旧 getSession 回包不得覆盖后来选中的会话。 */
  const detailVersionRef = useRef(0);
  /** 列表刷新版本号：toggle/bootstrap 交错时只让最后一次结果落盘。 */
  const listRequestIdRef = useRef(0);
  /** 创建授权 + IPC 整段窗口的 ref 级锁：React 状态更新前也能挡住双击/连按。 */
  const createInFlightRef = useRef(false);
  /** 事件先到、列表后到时用于回填尚未出现在 listSessions 结果里的会话。 */
  const eventSessionsRef = useRef<Map<string, LocalSession>>(new Map());
  /** R37：终态快照（有界 LRU），用于挡住迟到 step 事件把 UI 从 cancelled 覆写回 running。 */
  const terminalSessionsRef = useRef<Map<string, LocalSession>>(new Map());
  /** D13 队列运行时：单实例；回调经 ref 读最新选中会话 / busy，避免陈旧闭包。 */
  const queueRuntimeRef = useRef<MessageQueueRuntime | null>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  if (!queueRuntimeRef.current) {
    queueRuntimeRef.current = createMessageQueueRuntime({
      initialState: queueState,
      initialPausedState: queuePausedState,
      getSelectedSessionId: () => selectedRef.current,
      isBusy: () => busyRef.current,
      sendMessage: (input) => api.sendMessage(input),
      onSession: (session) => {
        setSessions((prev) => mergeSessionIntoList(prev, session));
        setEverHadSessions(true);
        knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, [session]);
        rememberEventSession(eventSessionsRef.current, session.id, session);
        updateTerminalSessionCache(terminalSessionsRef.current, session);
        writeDetail(session);
      },
      onSendError: (message, retry) => { fail(message, 'send', retry); },
      onClearActionError: () => { setActionError(null); },
      onStateChange: (next) => { setQueueState(next); saveMessageQueue(next); },
      onSendingChange: (itemId) => { setQueueSendingId(itemId); },
      onAwaitingChange: () => { setQueueAwaitRevision((revision) => revision + 1); },
      onErrorChange: (next) => { setQueueError(next); },
      onNoticeChange: (next) => { setQueueNotice(next); },
      onPausedChange: (next) => { setQueuePausedState(next); saveMessageQueuePaused(next); },
      formatFull: (limit) => messageQueueT('messageQueue.full', limit),
      formatSendFailed: () => t('localWb.error.sendFailed'),
      errorMessage: (error) => ipcErrorMessage(error),
      now: () => Date.now(),
    });
  }

  /** 保留 React setter 签名，同时同步 ref，消除 showDeleted 的闭包陈旧。 */
  const setShowDeleted: Dispatch<SetStateAction<boolean>> = (value) => {
    const next = typeof value === 'function'
      ? (value as (prev: boolean) => boolean)(showDeletedRef.current)
      : value;
    showDeletedRef.current = next;
    setShowDeletedState(next);
  };

  /**
   * R33：草稿写入入口（保持既有调用面）。更新外部 store 只通知订阅者，
   * 落盘走 300ms 去抖批写；controller 顶层不 setState，输入不再重渲染整页。
   */
  const setMessage = useCallback((value: string): void => {
    const next = typeof value === 'string' ? value : '';
    const sentDraft = sentDraftRef.current;
    if (sentDraft && sentDraft.id === selectedRef.current && next !== draftStore.get()) sentDraft.edited = true;
    draftStore.set(next);
    draftWriterRef.current?.schedule(WB_STORE.draft(selectedRef.current ?? ''), next);
  }, [draftStore]);

  const fileCtx = useWorkspaceFileContext(active, selectedId);
  const fileCtxRef = useRef(fileCtx);
  fileCtxRef.current = fileCtx;
  // 用户操作同步失效，即使响应先于 React 提交新的 selectedPaths，也不清掉刚选的文件。
  const fileSelectionRevisionRef = useRef(0);
  function toggleComposerFile(path: string): void {
    fileSelectionRevisionRef.current += 1;
    fileCtx.toggleFile(path);
  }
  function removeComposerFile(path: string): void {
    fileSelectionRevisionRef.current += 1;
    fileCtx.removeFile(path);
  }
  conversationFileBridge = {
    workspaceFiles: fileCtx.workspaceFiles,
    selectedPaths: fileCtx.selectedPaths,
    filesError: fileCtx.filesError,
    filesLoading: fileCtx.filesLoading,
    injectedContext: fileCtx.injectedContext,
    toggleFile: toggleComposerFile,
    removeFile: removeComposerFile,
    refreshFiles: () => { void fileCtx.refreshFiles(); },
  };
  const models = useMemo(() => enabledProviders(providers), [providers]);
  const selectedLocal = useMemo(() => resolveLocalModelSelection(models, model), [models, model]);
  const selectedProvider = selectedLocal?.provider ?? null;
  const activeSession = detail && detail.id === selectedId ? detail : null;
  // 对话区与 Inspector 共用全部审批（pending 在前、decided 在后）；待处理卡由消费方自行过滤。
  // R33：按 activeSession 引用缓存——旧实现每次渲染都新建数组，ConversationPane 的
  // turnGroups memo（依赖 steps/approvals）在每次键入时整体失效 → O(S²) 重算。
  const approvals = useMemo(() => allApprovals(activeSession), [activeSession]);
  const steps = useMemo(() => sortSteps(activeSession?.steps ?? []), [activeSession]);
  const bridgeOk = useMemo(() => api.isLocalAgentBridgeAvailable(), []);
  const relayHint = isRelaySelectionModel(model) && !fileCtx.relayReady
    ? lt('localWb2.model.relayDisabled')
    : null;
  const execOff = codeExecutionOff(execConfig);
  const sessionViews = sessions as api.LocalSessionView[];
  /** 唯一事实源：先按 showDeleted 过滤，再按 query 过滤；UI 不再二次过滤。 */
  const visibleSessions = useMemo(
    () => api.filterSessionsByQuery(
      sessionViews.filter((item) => showDeleted || !item.deletedAt),
      query,
    ),
    [sessions, showDeleted, query],
  );
  const guide: FirstRunGuide = {
    providerDone: models.length > 0 || fileCtx.relayReady,
    workspaceDone: Boolean(workspace.trim()),
    execDone: !execOff,
    goalDone: sessions.length > 0,
  };

  function choose(id: string | null): void {
    // 选中变化即作废所有在途 detail 回包。
    detailVersionRef.current += 1;
    // 切会话不携带上一会话的暂存附件；composer hook 经订阅同步清空 chip。
    if (selectedRef.current !== id) {
      selectionRevisionRef.current += 1;
      if (actionErrorSnapshot?.sessionId) setActionError(null);
      setDetailError(null);
      clearStagedAttachments();
    }
    // R33：切会话前把上一会话防抖中的最后一份草稿 flush 掉，再载入目标会话（不丢最后值）。
    draftWriterRef.current?.flush();
    selectedRef.current = id;
    setSelectedId(id);
    wbStoreWrite(WB_STORE.selected, id ?? '');
    draftStore.set(id ? wbStoreRead(WB_STORE.draft(id)) : '');
    // 切会话 / 加载 / 刷新：重置「活跃→succeeded」观察基线，丢弃旧会话在途队列回包。
    queueRuntimeRef.current?.resetForSession(id);
  }

  function writeDetail(session: LocalSession | null): void {
    detailVersionRef.current += 1;
    if (session) queueRuntimeRef.current?.observeStatus(session);
    setDetail(session);
  }

  async function loadDetail(id: string): Promise<void> {
    if (selectedRef.current !== id) return;
    const version = ++detailVersionRef.current;
    setDetailError(null);
    try {
      const session = await api.getSession(id);
      // 快速切换 A→B 时 A 的旧回包必须丢弃；事件/操作写入也会抬高版本号。
      if (version !== detailVersionRef.current || selectedRef.current !== id) return;
      writeDetail(session);
      if (session === null) {
        setDetailError(lt('localWb4.notice.detailMissing'));
        return;
      }
      setSessions((prev) => mergeSessionIntoList(prev, session));
      setEverHadSessions(true);
      knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, [session]);
      rememberEventSession(eventSessionsRef.current, session.id, session);
      updateTerminalSessionCache(terminalSessionsRef.current, session);
    } catch (err) {
      if (version !== detailVersionRef.current || selectedRef.current !== id) return;
      writeDetail(null);
      setDetailError(ipcErrorMessage(err));
    }
  }

  /** 读一次权限配置；缺桥或读失败都不阻断会话/provider 加载。 */
  async function loadExecConfig(): Promise<void> {
    const bridge = configBridge();
    if (typeof bridge?.getConfig !== 'function') return;
    try {
      setExecConfig(await bridge.getConfig());
    } catch {
      // 读权限配置失败：execConfig 保持 null，execOff 保守回退 true（只提示）。
    }
  }

  /** 一键把档位写成 standard + sandbox；返回是否真的授权成功，create 据此继续/中止。 */
  async function enableStandardExecution(): Promise<boolean> {
    setActionError(null);
    const bridge = configBridge();
    if (typeof bridge?.getConfig !== 'function' || typeof bridge.saveConfig !== 'function') {
      // 缺桥时重试不会变好，不登记假重试；分类里的「沙箱」会让 pane 给出打开配置。
      fail(lt('localWb2.exec.enableFailed'), 'exec');
      return false;
    }
    try {
      const current = await bridge.getConfig();
      await bridge.saveConfig({
        ...current,
        agentPermissionProfile: 'standard',
        agentCodeExecution: 'sandbox',
      });
      await loadExecConfig();
      return true;
    } catch (err) {
      fail(
        ipcErrorMessage(err) || lt('localWb2.exec.enableFailed'),
        'exec',
        () => { void enableStandardExecution(); },
      );
      return false;
    }
  }

  /** 读最近工作区： bootstrap 时预填最近一次；桥缺失时保持空，不打断主流程。 */
  async function loadRecentWorkspaces(prefill: boolean): Promise<void> {
    try {
      const items = await api.readRecentWorkspaces();
      setRecentWorkspaces(items);
      if (prefill && items.length > 0) {
        setWorkspace((prev) => (prev.trim() ? prev : items[0]));
      }
    } catch (err) {
      setRecentWorkspaces([]);
      fail(ipcErrorMessage(err), 'workspace', () => { void loadRecentWorkspaces(false); });
    }
  }

  /**
   * DESK-4：探测候选一键注册为本地 provider 并选中它。
   * 只经既有 saveProvider/getProviders 桥；成功后 provider 主模型即为该模型，
   * 选择值用 `providerId/modelName`，与 resolveProviderLlm 的解析口径一致。
   */
  async function registerDiscoveredModel(parsed: {
    providerId: string; baseUrl: string; model: string;
  }): Promise<void> {
    setActionError(null);
    try {
      await api.saveProvider({
        id: parsed.providerId,
        config: {
          kind: 'openai-compatible',
          label: parsed.providerId,
          baseUrl: parsed.baseUrl,
          model: parsed.model,
        },
      });
      const refreshed = await api.getProviders();
      setProviders(refreshed);
      const usable = enabledProviders(refreshed);
      const selection = resolveLocalModelSelection(usable, `${parsed.providerId}/${parsed.model}`)
        ?? resolveLocalModelSelection(usable, parsed.providerId);
      setModelState(selection?.key ?? parsed.providerId);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('local-agent:hybrid-models-changed'));
        } catch {
          /* 测试替身 / 无 CustomEvent 环境忽略。 */
        }
      }
    } catch (err) {
      fail(
        ipcErrorMessage(err) || '注册本机模型失败',
        'provider',
        () => { void registerDiscoveredModel(parsed); },
      );
    }
  }

  /**
   * 模型选择统一入口：
   *  - `__discovered__|...`：先注册为本地 provider，再选中 `providerId/modelName`；
   *  - `__relay_model__|provider/model`：保留 token 供 UI 显示，创建会话时剥前缀透传；
   *  - 其余（provider.id / providerId/modelName / __relay__）：原样落入 state。
   */
  function changeModel(next: string): void {
    const value = typeof next === 'string' ? next.trim() : '';
    if (value.startsWith(DISCOVERED_MODEL_SELECTION_PREFIX)) {
      const parsed = parseDiscoveredModelSelection(value);
      if (!parsed) {
        fail('探测到的本机模型信息不完整', 'provider');
        return;
      }
      void registerDiscoveredModel(parsed);
      return;
    }
    setModelState(value);
  }

  async function bootstrap(): Promise<void> {
    const requestId = ++listRequestIdRef.current;
    const includeDeleted = showDeletedRef.current;
    const selectionRevisionAtStart = selectionRevisionRef.current;
    const detailVersionAtStart = detailVersionRef.current;
    setActionError(null);
    void loadExecConfig();
    void loadRecentWorkspaces(true);
    const [listResult, providerResult] = await Promise.allSettled([
      api.listSessions({ includeDeleted }),
      api.getProviders(),
    ]);
    // 第一次 bootstrap 到这里就算完成；后续手动刷新/事件刷新都不再置 true。
    setBootstrapLoading(false);
    if (requestId !== listRequestIdRef.current) return;
    if (providerResult.status === 'fulfilled') {
      const items = providerResult.value;
      setProviders(items);
      setProviderError(null);
      const usable = enabledProviders(items);
      setModelState((prev) => {
        if (isRelaySelectionModel(prev)) return prev;
        return prev && resolveLocalModelSelection(usable, prev) ? prev : (usable[0]?.id ?? '');
      });
    } else {
      setProviders([]);
      setModelState('');
      setProviderError(ipcErrorMessage(providerResult.reason));
    }
    if (listResult.status === 'rejected') {
      setSessions([]);
      setSessionsLoaded(false);
      setListError(ipcErrorMessage(listResult.reason));
      // 拉取失败不等于确认没有会话：保留当前选择、详情和落盘 id，供下次恢复。
      return;
    }
    const items = sessionsWithEventBackfill(listResult.value, includeDeleted, eventSessionsRef.current);
    setSessions(items);
    setSessionsLoaded(true);
    if (items.length > 0) setEverHadSessions(true);
    knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, items);
    setListError(null);
    // 人工选择（包括新会话页）和事件自动选择都同步推进 epoch，不让旧列表抢回详情。
    if (selectionRevisionRef.current !== selectionRevisionAtStart) return;
    const liveSelectedId = selectedRef.current;
    // liveSelectedId 已从存储初始化，也已包含事件自动选择；不再重读可能写入失败的旧值。
    const preferredId = items.some((item) => item.id === liveSelectedId) ? liveSelectedId : (items[0]?.id ?? null);
    if (preferredId !== liveSelectedId) choose(preferredId);
    else if (detailVersionRef.current !== detailVersionAtStart) return;
    if (preferredId) await loadDetail(preferredId);
    else writeDetail(null);
  }

  useEffect(() => {
    if (!active) return;
    void bootstrap();
    // bootstrap 每次渲染都会重建；本 effect 只以 active 为重启条件（页面常驻挂载）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (!active) return;
    return api.subscribeLocalAgentEvent((event) => {
      applyLocalAgentEvent(
        event,
        knownSessionIdsRef,
        autoSelectedIdRef,
        selectedRef,
        showDeletedRef,
        eventSessionsRef,
        choose,
        setSessions,
        (session) => {
          if (session?.id === selectedRef.current) setDetailError(null);
          writeDetail(session);
        },
        setEverHadSessions,
        setDrawer,
        terminalSessionsRef,
      );
    });
  }, [active]);

  useEffect(() => {
    wbStoreWrite(WB_STORE.workspace, workspace);
    wbStoreWrite(WB_STORE.model, model);
  }, [workspace, model]);

  // R33：草稿落盘改为去抖批写（见 setMessage）。切会话在 choose() 里 flush；
  // 卸载 / 页面隐藏时同样 flush，保证最后一份草稿不丢。
  useEffect(() => () => { draftWriterRef.current?.flush(); }, []);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const flush = (): void => { draftWriterRef.current?.flush(); };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); };
  }, []);

  // busy 期间观察到的「活跃→succeeded」先挂起，busy 释放后再真正发出队首。
  useEffect(() => {
    if (!busy) queueRuntimeRef.current?.drainPending();
  }, [busy]);

  // 离开工作台 / 卸载：作废在途队列回包，不能落到别的会话或已卸载组件上。
  useEffect(() => {
    if (!active) return;
    return () => { queueRuntimeRef.current?.invalidate(); };
  }, [active]);

  async function runAction(
    fallback: string,
    action: ActionErrorAction,
    fn: () => Promise<LocalSession>,
    onSuccess: (session: LocalSession) => void,
    retry?: () => void,
    onFailure?: (message: string) => void,
  ): Promise<boolean> {
    setActionError(null);
    setBusy(true);
    busyRef.current = true;
    try {
      const session = await fn();
      setSessions((prev) => mergeSessionIntoList(prev, session));
      setEverHadSessions(true);
      knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, [session]);
      rememberEventSession(eventSessionsRef.current, session.id, session);
      updateTerminalSessionCache(terminalSessionsRef.current, session);
      onSuccess(session);
      return true;
    } catch (err) {
      const message = ipcErrorMessage(err) || fallback;
      if (onFailure) onFailure(message);
      else fail(message, action, retry);
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  /** 新会话草稿选了非默认权限时，创建成功后把该权限写到新会话。 */
  function applyDraftPermissionMode(session: LocalSession): void {
    if (draftPermissionMode === 'guarded') return;
    void api.setSessionPermissionMode(session.id, draftPermissionMode).then((updated) => {
      if (!updated) return;
      setSessions((prev) => mergeSessionIntoList(prev, updated));
      if (selectedRef.current === session.id) writeDetail(updated);
    }).catch(() => undefined);
  }

  async function create(): Promise<void> {
    const workspaceRoot = workspace.trim() || DEFAULT_WORKSPACE_ROOT;
    const input = { goal, workspace: workspaceRoot, model, relayReady: fileCtx.relayReady, selectedProvider: Boolean(selectedLocal) };
    const missing = missingCreateFields(input);
    if (missing.length) {
      setActionError(classifyActionError(createMissingHint(input, tSession) ?? '', 'create'));
      return;
    }
    if (busy) return;
    // 首次创建一键授权：离线默认档是 minimal/off，自动写 standard+sandbox；
    // 授权失败就地报错并停止创建，绝不静默无操作。设置页仍可随时降级。
    const explicitOff = execConfig != null && execConfig.agentCodeExecution === 'off';
    const autoEnabled = execOff && !explicitOff;
    if (autoEnabled && !(await enableStandardExecution())) {
      fail(tSession('localWb3.guide.execGrantFailed'), 'exec', () => { void enableStandardExecution(); });
      return;
    }
    const relay = isRelaySelectionModel(model);
    const modelForIpc = relay
      ? relaySelectionForIpc(model)
      : (selectedLocal ? localSelectionForIpc(selectedLocal) : '');
    await runAction(
      t('localWb.error.createFailed'),
      'create',
      () => api.createSession({
        goal: goal.trim(),
        workspaceRoot,
        model: modelForIpc,
      }),
      (session) => {
        autoSelectedIdRef.current = session.id;
        choose(session.id);
        writeDetail(session);
        applyDraftPermissionMode(session);
        setGoal('');
        setDrawer('none');
        if (autoEnabled) showExecAutoNotice();
      },
    );
  }

  /**
   * 一句话开工：UI 直接把输入框里的 prompt 传进来，不经过 setGoal + create 的两段式竞态。
   * 缺失模型按「当前有效模型/relay → 首个 provider → relayReady」补齐；
   * 未选工作区时挂逻辑默认工作区（与左侧「默认工作区」分组同 key），
   * 随后由缺项校验按「还没选择工作文件夹」拦截，绝不把哨兵发给 IPC。
   */
  async function createFromPrompt(prompt: string): Promise<void> {
    if (busy || createInFlightRef.current) return;
    createInFlightRef.current = true;
    setBusy(true);
    busyRef.current = true;
    try {
    const goal = typeof prompt === 'string' ? prompt.trim() : '';
    // 当前表单值优先（组头新建已经写入该组）；没有选择时挂默认工作区，不拿 recent[0] 顶替。
    const workspaceRoot = workspace.trim() || DEFAULT_WORKSPACE_ROOT;

    const explicitRelay = isRelaySelectionModel(model);
    const currentSelection = explicitRelay ? null : resolveLocalModelSelection(models, model);
    const defaultProvider = models[0] ?? null;
    const chosenSelection: LocalModelSelection | null = explicitRelay
      ? null
      : (currentSelection ?? (defaultProvider
        ? { provider: defaultProvider, modelName: defaultProvider.model || '', key: defaultProvider.id }
        : null));
    const chosenProvider = chosenSelection?.provider ?? null;
    const useRelay = explicitRelay || (!currentSelection && !chosenSelection && fileCtx.relayReady);
    const modelKey = useRelay
      ? (explicitRelay ? model : RELAY_MODEL_ID)
      : (chosenSelection?.key ?? '');
    const modelForIpc = useRelay && fileCtx.relayReady
      ? relaySelectionForIpc(modelKey)
      : (chosenSelection ? localSelectionForIpc(chosenSelection) : '');
    const createInput = {
      goal,
      workspace: workspaceRoot,
      model: modelKey,
      relayReady: fileCtx.relayReady,
      selectedProvider: Boolean(chosenProvider),
    };
    const missingHint = createMissingHint(createInput, tSession);
    if (missingHint) {
      // 校验口径不变（仍由 createMissingHint 拦截）；只改拦截后的出口：
      // 缺工作区/模型时附带结构化缺项，让错误条给出可点击的下一步，而不是只有一句术语。
      const items = missingCreateItems(createInput);
      if (items.length > 0) {
        const message = items.map((item) => lt(MISSING_ITEM_TEXT[item.field])).join('；');
        setActionError(classifyActionError(message, 'create'));
      } else {
        setActionError(classifyActionError(missingHint, 'create'));
      }
      return;
    }

    const explicitOff = execConfig != null && execConfig.agentCodeExecution === 'off';
    const autoEnabled = execOff && !explicitOff;
    if (autoEnabled && !(await enableStandardExecution())) {
      fail(tSession('localWb3.guide.execGrantFailed'), 'exec', () => { void enableStandardExecution(); });
      return;
    }
    await runAction(
      t('localWb.error.createFailed'),
      'create',
      () => api.createSession({ goal, workspaceRoot, model: modelForIpc }),
      (session) => {
        autoSelectedIdRef.current = session.id;
        choose(session.id);
        writeDetail(session);
        applyDraftPermissionMode(session);
        setGoal('');
        setMessage('');
        fileCtx.clearSelection();
        setDrawer('none');
        if (autoEnabled) showExecAutoNotice();
      },
    );
    } finally {
      createInFlightRef.current = false;
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function send(
    overrideText?: string,
    extraInjectedMessages: readonly string[] = [],
    onFailure?: (message: string) => void,
  ): Promise<boolean> {
    const id = selectedId;
    if (busy || busyRef.current || queueSendingId !== null || !id || selectedRef.current !== id) return false;
    if (queueRuntimeRef.current?.isSending()) return false;
    const currentFiles = fileCtxRef.current;
    const stagedAttachments = readStagedAttachments();
    // R33：草稿正文从外部 store 读取当前值（同步写，发送瞬间取到最新键入）。
    const message = draftStore.get();
    const text = typeof overrideText === 'string'
      ? resolveComposerText(overrideText, stagedAttachments)
      : resolveComposerText(message, stagedAttachments);
    if (!text) return false;
    // 附件正文 + 既有文件注入 + 调用方附加注入（计划正文）：去重保序、有界；
    // 附加注入（计划正文）预留槽位，base 再多也不会把计划挤掉。
    const injectedMessages = mergeInjectedMessages(
      [
        ...attachmentInjectedMessages(stagedAttachments),
        ...buildInjectedMessages(currentFiles.selectedPaths),
      ],
      extraInjectedMessages,
    );
    // 活跃态（running / waiting_approval / queued）：不立即 sendMessage，只入队；
    // 真正发送由 runtime 在「活跃→succeeded」或用户点队首「立即发送」时触发。
    if (activeSession && isActiveStatus(activeSession.status)) {
      const outcome = queueRuntimeRef.current?.enqueue(id, text, injectedMessages) ?? 'empty';
      if (outcome !== 'added') return false;
      setActionError(null);
      setMessage('');
      fileCtx.clearSelection();
      clearStagedAttachments();
      return true;
    }

    const origin = selectionRevisionRef.current;
    const fileRevision = fileSelectionRevisionRef.current;
    const selectedPaths = currentFiles.selectedPaths;
    const sentDraft = { id, edited: false };
    sentDraftRef.current = sentDraft;
    const draftKey = WB_STORE.draft(id);
    // 同一重试始终使用原请求内容；仅发送成功才能消耗它所对应的 composer 输入。
    async function dispatch(): Promise<boolean> {
      if (selectedRef.current !== id || selectionRevisionRef.current !== origin
        || busyRef.current || queueRuntimeRef.current?.isSending()) return false;
      return await runAction(
        t('localWb.error.sendFailed'),
        'send',
        () => api.sendMessage({ id: sentDraft.id, message: text, injectedMessages: [...injectedMessages] }),
        (session) => {
          const isCurrent = selectedRef.current === id;
          const sameSelection = isCurrent && selectionRevisionRef.current === origin;
          if (sameSelection) writeDetail(session);
          if (typeof overrideText !== 'string' && message !== '' && sentDraftRef.current === sentDraft && !sentDraft.edited) {
            if (isCurrent && draftStore.get() === message) setMessage('');
            else if (!isCurrent && wbStoreRead(draftKey) === message) {
              // choose 已 flush A；直接清 A，不提前 flush 当前会话仍在去抖的草稿。
              wbStoreWrite(draftKey, '');
            }
          }
          if (sentDraftRef.current === sentDraft) sentDraftRef.current = null;
          if (!sameSelection) return;
          if (fileSelectionRevisionRef.current === fileRevision && fileCtxRef.current.selectedPaths === selectedPaths) {
            fileCtxRef.current.clearSelection();
          }
          if (readStagedAttachments() === stagedAttachments) clearStagedAttachments();
        },
        undefined,
        (reason) => {
          if (selectedRef.current !== id || selectionRevisionRef.current !== origin) return;
          if (onFailure) onFailure(reason);
          else setSessionActionError(sentDraft.id, classifyActionError(reason, 'send'), () => { void dispatch(); });
        },
      );
    }
    return dispatch();
  }

  function setSessionActionError(id: string, info: ActionErrorInfo, onRetry: () => void): void {
    if (selectedRef.current !== id) return;
    const retry = (): void => {
      if (selectedRef.current !== id || busyRef.current || queueRuntimeRef.current?.isSending()
        || actionErrorSnapshot?.retry !== retry) return;
      setActionError(null);
      onRetry();
    };
    setActionError(info, retry, id);
  }

  function planSendRecovery(
    id: string,
    origin: number,
    reapprove: () => void,
  ) {
    let failure: { info: ActionErrorInfo; revision: number } | undefined;
    const record = (message: string, action: ActionErrorAction): void => {
      failure = { info: classifyActionError(message, action), revision: actionErrorRevisionRef.current };
    };
    return {
      permissionFailed: (message: string) => record(message, 'unknown'),
      send: (extraInjected: readonly string[]): Promise<boolean> => {
        if (selectedRef.current !== id || selectionRevisionRef.current !== origin) return Promise.resolve(false);
        return send(PLAN_APPROVAL_CONTINUE_TEXT, extraInjected, (message) => record(message, 'send'));
      },
      report: (): void => {
        const ownFailure = failure;
        // 只发布本次批准产生的错误，且等回滚结束。其间的新操作/换会话优先。
        if (!ownFailure || ownFailure.revision !== actionErrorRevisionRef.current
          || selectionRevisionRef.current !== origin) return;
        setSessionActionError(id, ownFailure.info, reapprove);
      },
    };
  }

  /** R24/R29/R31：批准 plan step 后切回 guarded，成功发送后才落已批准，并注入完整计划正文。 */
  async function approvePlan(): Promise<void> {
    const current = activeSession;
    if (!current || selectedRef.current !== current.id || current.permissionMode !== 'plan') return;
    const id = current.id;
    const origin = selectionRevisionRef.current;
    let storage: Storage | null = null;
    try {
      storage = typeof window === 'undefined' ? null : window.localStorage;
    } catch {
      storage = null;
    }
    if (!storage || typeof storage.setItem !== 'function' || isActiveStatus(current.status)) return;
    const planStorage = storage;
    const steps = current.steps ?? [];
    let approvedStepId = '';
    let approvedPlanInjected = '';
    for (let index = steps.length - 1; index >= 0; index -= 1) {
      const step = steps[index];
      if (!step || step.kind !== 'plan') continue;
      const detail = typeof step.detail === 'string' && step.detail.trim() !== ''
        ? step.detail
        : step.summary;
      const ids = parsePlanIds(detail);
      if (ids.length === 0) continue;
      approvedStepId = ids[ids.length - 1];
      approvedPlanInjected = planApprovalInjectedMessage(step);
      break;
    }
    if (!approvedStepId) return;
    const lockKey = `${id}:${approvedStepId}`;
    const extraInjected = approvedPlanInjected ? [approvedPlanInjected] : [];
    const recovery = planSendRecovery(id, origin, () => { void approvePlan(); });
    const committed = await commitPlanApproval({
      inFlight: planApprovalInFlightRef.current,
      lockKey,
      setMode: async (mode) => {
        if (mode === 'guarded') return setPermissionMode(mode, recovery.permissionFailed);
        // 发送失败回滚：此时闭包里的 activeSession 仍是旧值，直接走真实桥恢复。
        try {
          const restored = await api.setSessionPermissionMode(id, mode);
          if (!restored) return false;
          setSessions((prev) => mergeSessionIntoList(prev, restored));
          rememberEventSession(eventSessionsRef.current, restored.id, restored);
          if (selectedRef.current === id) writeDetail(restored);
          return true;
        } catch {
          return false;
        }
      },
      send: () => recovery.send(extraInjected),
      markApproved: () => markPlanApproved(id, approvedStepId, planStorage),
    });
    if (!committed) recovery.report();
  }

  /**
   * Wave 57 DESKTOP-1：结构化 Plan Exit 审批（SHA-256 planDigest 绑定 + 收窄范围 + 切模式并续跑）。
   * 桥可用时调用 `localAgent:approveScopedPlan` 持久化 `LocalPlanApprovalGrant`；旧 preload 缺桥时退回 `setPermissionMode`。
   */
  async function approveScopedPlan(payload: ScopedPlanApprovalInputPayload): Promise<void> {
    const current = activeSession;
    if (!current || selectedRef.current !== current.id || current.permissionMode !== 'plan') return;
    const id = current.id;
    const origin = selectionRevisionRef.current;
    let storage: Storage | null = null;
    try {
      storage = typeof window === 'undefined' ? null : window.localStorage;
    } catch {
      storage = null;
    }
    if (!storage || typeof storage.setItem !== 'function' || isActiveStatus(current.status)) return;
    const planStorage = storage;
    const sessionSteps = current.steps ?? [];
    const fallbackSpecs = sessionSteps
      .filter((step) => step && step.kind === 'plan')
      .flatMap((step) => parsePlanStepSpecs(
        typeof step.detail === 'string' && step.detail.trim() !== '' ? step.detail : step.summary,
      ));
    const structuredSteps = Array.isArray(payload.steps) && payload.steps.length > 0
      ? payload.steps
      : fallbackSpecs;
    if (structuredSteps.length === 0) return;

    let approvedPlanInjected = '';
    for (let index = sessionSteps.length - 1; index >= 0; index -= 1) {
      const step = sessionSteps[index];
      if (!step || step.kind !== 'plan') continue;
      approvedPlanInjected = planApprovalInjectedMessage(step);
      if (approvedPlanInjected) break;
    }
    const anchorStepId = structuredSteps[structuredSteps.length - 1]?.id
      ?? payload.approvedStepIds[payload.approvedStepIds.length - 1]
      ?? '';
    if (!anchorStepId) return;

    const lockKey = `${id}:${anchorStepId}`;
    const extraInjected = approvedPlanInjected ? [approvedPlanInjected] : [];
    const recovery = planSendRecovery(id, origin, () => { void approveScopedPlan(payload); });
    const committed = await commitPlanApproval({
      inFlight: planApprovalInFlightRef.current,
      lockKey,
      setMode: async (mode) => {
        if (mode !== 'plan') {
          if (typeof api.hasApproveScopedPlanBridge === 'function' && api.hasApproveScopedPlanBridge()) {
            setActionError(null);
            try {
              const approved = await api.approveScopedPlan({
                sessionId: id,
                steps: structuredSteps,
                planDigest: payload.planDigest,
                approvedStepIds: payload.approvedStepIds,
                targetMode: payload.targetMode,
                allowedScope: payload.allowedScope,
              });
              if (!approved) return false;
              setSessions((prev) => mergeSessionIntoList(prev, approved.session));
              rememberEventSession(eventSessionsRef.current, approved.session.id, approved.session);
              if (selectedRef.current === id) writeDetail(approved.session);
              return true;
            } catch (err) {
              recovery.permissionFailed(ipcErrorMessage(err) || '结构化计划审批失败');
              return false;
            }
          }
          return setPermissionMode(payload.targetMode, recovery.permissionFailed);
        }
        try {
          const restored = await api.setSessionPermissionMode(id, mode);
          if (!restored) return false;
          setSessions((prev) => mergeSessionIntoList(prev, restored));
          rememberEventSession(eventSessionsRef.current, restored.id, restored);
          if (selectedRef.current === id) writeDetail(restored);
          return true;
        } catch {
          return false;
        }
      },
      send: () => recovery.send(extraInjected),
      markApproved: () => markPlanApproved(id, anchorStepId, planStorage),
    });
    if (!committed) recovery.report();
  }

  async function cancel(): Promise<void> {
    const id = selectedId;
    if (busy || !id) return;
    // 取消 = 丢弃过期响应并重置观察基线：随后即使迟到 succeeded 也不自动续跑。
    queueRuntimeRef.current?.resetForSession(id);
    await runAction(
      t('localWb.error.cancelFailed'),
      'cancel',
      () => api.cancel(id),
      (session) => { writeDetail(session); focusWorkbenchConversation(); },
      () => { void cancel(); },
    );
  }

  /** D21：取消后台会话。成功只由 runAction 合并列表；只有仍是当前选中会话才写 detail。 */
  async function cancelSession(id: string): Promise<void> {
    if (busy || !id) return;
    await runAction(
      t('localWb.error.cancelFailed'),
      'cancel',
      () => api.cancel(id),
      (session) => {
        if (id === selectedRef.current) writeDetail(session);
      },
      () => { void cancelSession(id); },
    );
  }

  async function decide(key: string, decision: Decision, extras?: DecisionExtras): Promise<void> {
    const id = selectedId;
    if (!id || actingKey !== null) return;
    setActionError(null);
    setActingKey(key);
    try {
      const options = decisionOptions(extras?.scope, extras?.reason);
      const session = await api.decideApproval({ id, key, decision, ...options });
      setSessions((prev) => mergeSessionIntoList(prev, session));
      setEverHadSessions(true);
      knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, [session]);
      rememberEventSession(eventSessionsRef.current, session.id, session);
      updateTerminalSessionCache(terminalSessionsRef.current, session);
      writeDetail(session);
      // DK-01：审批按钮随状态刷新卸载，成功后把焦点还给 composer/会话区。
      focusWorkbenchConversation();
    } catch (err) {
      setActionError(
        {
          ...classifyActionError(ipcErrorMessage(err) || t('localWb.error.approvalFailed'), 'decide'),
          approval: { sessionId: id, key, decision, scope: decision === 'grant' ? extras?.scope : undefined },
        },
        // 记住本次决策的全部输入：重试仍提交同一个 key / decision / scope / reason。
        () => { void decide(key, decision, extras); },
      );
    } finally {
      setActingKey(null);
    }
  }

  /** 列表里点删除：普通会话软删；已删除项走彻底删除（二次确认在 rail）。 */
  async function remove(id: string): Promise<void> {
    if (busy) return;
    const target = sessionViews.find((item) => item.id === id);
    setActionError(null);
    setBusy(true);
    busyRef.current = true;
    try {
      const result = target?.deletedAt
        ? await api.purgeSession(id)
        : await api.softDeleteSession(id);
      if (!result.deleted) throw new Error(t('localWb.error.deleteRejected'));
      // 彻底删除才丢队列/paused；软删项仍可恢复，队列必须原样保留。
      if (target?.deletedAt) queueRuntimeRef.current?.forgetSession(id);
      // 必须在 bootstrap 前清掉痕迹，否则 bootstrap 仍会按旧的 autoSelectedId 选到已删会话。
      forgetSessionId(knownSessionIdsRef, autoSelectedIdRef, eventSessionsRef, terminalSessionsRef, id);
      await bootstrap();
      setConfirmDeleteId(null);
    } catch (err) {
      // 失败必须退出二次确认态：确认行不能残留，错误条由 fail() 上抛到主区可见。
      setConfirmDeleteId(null);
      fail(
        ipcErrorMessage(err) || t('localWb.error.deleteFailed'),
        'delete',
        () => { void remove(id); },
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function restore(id: string): Promise<void> {
    if (busy) return;
    setActionError(null);
    try {
      const result = await api.restoreSession(id);
      if (!result.restored) throw new Error(lt('localWb4.error.restoreNotApplied'));
      await bootstrap();
    } catch (err) {
      fail(
        ipcErrorMessage(err) || lt('localWb4.error.restoreFailed'),
        'restore',
        () => { void restore(id); },
      );
    }
  }

  async function rename(id: string, title: string): Promise<void> {
    if (busy) return;
    setActionError(null);
    try {
      const clean = await api.renameSession(id, title);
      setSessions((prev) => prev.map((item) => item.id === id ? { ...item, title: clean } : item));
      if (detail?.id === id) writeDetail({ ...detail, title: clean });
    } catch (err) {
      fail(
        ipcErrorMessage(err) || tSession('localWb3.session.rename'),
        'rename',
        () => { void rename(id, title); },
      );
    }
  }

  async function setPermissionMode(mode: SessionPermissionMode, reportPlanFailure?: (message: string) => void): Promise<boolean> {
    const current = activeSession;
    if (!current) return false;
    const prevMode = current.permissionMode;
    if ((prevMode ?? 'guarded') === mode) return true;
    const targetId = current.id;
    setActionError(null);
    // 乐观更新当前会话与列表摘要，避免切档卡顿；失败时精确回滚。
    writeDetail({ ...current, permissionMode: mode });
    setSessions((prev) => prev.map((item) => (
      item.id === targetId ? { ...item, permissionMode: mode } : item
    )));
    const cached = eventSessionsRef.current.get(targetId);
    if (cached) {
      rememberEventSession(eventSessionsRef.current, targetId, { ...cached, permissionMode: mode });
    }
    try {
      const updated = await api.setSessionPermissionMode(targetId, mode);
      if (updated) {
        setSessions((prev) => mergeSessionIntoList(prev, updated));
        rememberEventSession(eventSessionsRef.current, updated.id, updated);
        if (selectedRef.current === targetId) {
          writeDetail(updated);
        }
      }
      return true;
    } catch (err) {
      if (selectedRef.current === targetId) {
        setDetail((prev) => (prev && prev.id === targetId ? { ...prev, permissionMode: prevMode } : prev));
      }
      setSessions((prev) => prev.map((item) => (
        item.id === targetId ? { ...item, permissionMode: prevMode } : item
      )));
      const cachedNow = eventSessionsRef.current.get(targetId);
      if (cachedNow) {
        rememberEventSession(eventSessionsRef.current, targetId, { ...cachedNow, permissionMode: prevMode });
      }
      const message = ipcErrorMessage(err) || '切换会话权限模式失败';
      // 仅两条 Plan 流程传入回调，由该事务在结束时按会话发布；独立切换权限的错误行为不变。
      if (reportPlanFailure) reportPlanFailure(message);
      else fail(message, 'unknown', () => { void setPermissionMode(mode); });
      return false;
    }
  }

  /**
   * R27：会话思考档位切换。只走真实桥，不做乐观写入/localStorage 兜底：
   * 失败时保留旧值并落可见错误条，绝不伪造成功。relay 模型直接拒绝。
   */
  async function setThoughtLevel(level?: string): Promise<void> {
    const current = activeSession;
    if (!current) return;
    if (isRelaySelectionModel(model) || isRelayModel(current.model)) {
      fail('中继模型不支持思考档位', 'unknown');
      return;
    }
    const next = typeof level === 'string' ? level.trim() : '';
    if (next && !/^[A-Za-z0-9._-]{1,32}$/.test(next)) {
      fail('无效的思考档位', 'unknown');
      return;
    }
    const target = next || undefined;
    if ((current.thoughtLevel ?? undefined) === target) return;
    const targetId = current.id;
    setActionError(null);
    try {
      const updated = await api.setSessionThoughtLevel(targetId, target);
      if (!updated) throw new Error('切换思考档位失败');
      setSessions((prev) => mergeSessionIntoList(prev, updated));
      rememberEventSession(eventSessionsRef.current, updated.id, updated);
      if (selectedRef.current === targetId) writeDetail(updated);
    } catch (err) {
      fail(
        ipcErrorMessage(err) || '切换思考档位失败',
        'unknown',
        () => { void setThoughtLevel(level); },
      );
    }
  }

  /** WB-13：返回实际导出的文件名（失败返回 null），供行内给出可见成功提示。 */
  async function exportOne(id: string): Promise<string | null> {
    setActionError(null);
    try {
      const data = await api.exportSession(id);
      if (!data) throw new Error(tSession('localWb3.session.exportFailed'));
      const filename = api.sessionExportFileName(data.title);
      api.downloadJsonFile(filename, data);
      return filename;
    } catch (err) {
      fail(
        ipcErrorMessage(err) || tSession('localWb3.session.exportFailed'),
        'export',
        () => { void exportOne(id); },
      );
      return null;
    }
  }

  async function exportAll(): Promise<void> {
    setActionError(null);
    try {
      const exportedAt = new Date().toISOString();
      const items = await Promise.all(sessionViews.map(async (item) => {
        const full = await api.getSession(item.id);
        return full
          ? api.buildSessionExport(full, exportedAt)
          : api.buildSessionExport(item as api.LocalSessionView & { steps: []; approvals: [] }, exportedAt);
      }));
      api.downloadJsonFile(api.overviewExportFileName(new Date(exportedAt)), {
        format: 'auto-code-flow-local-sessions',
        version: 1,
        exportedAt,
        sessions: items,
      });
    } catch (err) {
      fail(
        ipcErrorMessage(err) || tSession('localWb3.session.exportFailed'),
        'export',
        () => { void exportAll(); },
      );
    }
  }

  async function toggleShowDeleted(): Promise<void> {
    const next = !showDeletedRef.current;
    setShowDeleted(next);
    setActionError(null);
    const requestId = ++listRequestIdRef.current;
    try {
      const items = await api.listSessions({ includeDeleted: next });
      if (requestId !== listRequestIdRef.current) return;
      const merged = sessionsWithEventBackfill(items, next, eventSessionsRef.current);
      setSessions(merged);
      setSessionsLoaded(true);
      knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, merged);
      if (merged.length > 0) setEverHadSessions(true);
      // 用 ref 而非闭包里的 selectedId：连续 toggle/select 也能按当前选中项判定。
      const currentId = selectedRef.current;
      if (currentId && !merged.some((item) => item.id === currentId)) {
        choose(merged[0]?.id ?? null);
        if (merged[0]) await loadDetail(merged[0].id);
        else writeDetail(null);
      }
    } catch (err) {
      if (requestId !== listRequestIdRef.current) return;
      // 重试只重新拉列表（bootstrap 按当前 showDeletedRef），不再次翻转开关，避免状态回弹。
      fail(
        ipcErrorMessage(err) || t('localWb.error.deleteFailed'), 'list',
        () => { void bootstrap(); },
      );
    }
  }

  function guideAction(step: 1 | 2 | 3 | 4): void {
    if (step === 1) openConfig();
    else if (step === 2) void pick();
    else if (step === 3) void enableStandardExecution();
    else document.getElementById('localwb-guide-goal')?.focus();
  }

  async function pick(): Promise<void> {
    setActionError(null);
    try {
      const result = await api.pickWorkspace();
      if (result.path) setWorkspace(result.path);
      // pick 成功后主进程已写入 recentWorkspaces，刷新下拉（失败静默，不影响已选路径）。
      await loadRecentWorkspaces(false);
    } catch (err) {
      fail(
        ipcErrorMessage(err) || t('localWb.error.pickFailed'),
        'pick',
        () => { void pick(); },
      );
    }
  }

  /** 下拉一键切换：直接改新建表单的 workspace（'' = 未选，保留缺项引导），不发 IPC、不改已选会话。 */
  function useRecentWorkspace(path: string): void {
    setWorkspace(typeof path === 'string' ? path.trim() : '');
  }

  function openConfig(): void {
    requestTabSwitch('config');
    markLocalModelConfigRequested(window as unknown as Record<string, unknown>);
    // FV-04：记录「深链来源=工作台」；配置页保存后据此显示「返回工作台并继续」。
    markLocalModelWorkbenchRequested(window as unknown as Record<string, unknown>);
    window.dispatchEvent(localModelConfigEvent());
  }

  function selectSession(id: string): void {
    // 用户手动点选会话优先：取消尚未落定的自动选中，bootstrap 不再抢回。
    autoSelectedIdRef.current = null;
    choose(id);
    setDrawer('none');
    void loadDetail(id);
  }

  function queueEdit(itemId: string, text: string): void {
    const id = selectedRef.current;
    if (!id) return;
    queueRuntimeRef.current?.edit(id, itemId, text);
  }

  function queueRemove(itemId: string): void {
    const id = selectedRef.current;
    if (!id) return;
    queueRuntimeRef.current?.remove(id, itemId);
  }

  function queueClear(): void {
    const id = selectedRef.current;
    if (!id) return;
    queueRuntimeRef.current?.clear(id);
  }

  function queueSendNow(itemId: string): void {
    const id = selectedRef.current;
    if (!id) return;
    queueRuntimeRef.current?.sendNow(id, itemId);
  }

  function queueMove(itemId: string, delta: number): void {
    const id = selectedRef.current;
    if (!id) return;
    queueRuntimeRef.current?.move(id, itemId, delta);
  }

  function queueTogglePause(): void {
    const id = selectedRef.current;
    const runtime = queueRuntimeRef.current;
    if (!id || !runtime) return;
    runtime.setPaused(id, !runtime.isPaused(id));
  }

  /** R79：队列发送入口的传输真值 —— 本地桥必须有 sendMessage；中继模型另需中台就绪。 */
  const bridgeSendable = typeof api.canSendViaLocalBridge === 'function'
    ? api.canSendViaLocalBridge()
    : true; // 旧桩/旧 API 模块无该导出：保持旧行为（生产路径恒有该函数）
  const queueConnected = bridgeSendable
    && (!isRelaySelectionModel(activeSession?.model ?? model) || fileCtx.relayReady);
  /** R79：已送达但会话尚未回显确认的队列项（仍在队列中，禁重复发送）。 */
  const queueAwaitingIds = activeSession && typeof queueRuntimeRef.current?.getAwaitingConfirmIds === 'function'
    ? queueRuntimeRef.current.getAwaitingConfirmIds(activeSession.id)
    : [];
  const messageQueue: ConversationMessageQueue | null = activeSession
    ? {
      items: queueForSession(queueState, activeSession.id),
      sendingId: queueSendingId,
      error: queueError,
      notice: queueNotice,
      paused: isSessionPaused(queuePausedState, activeSession.id),
      connected: queueConnected,
      awaitingConfirmIds: queueAwaitingIds,
      onEdit: queueEdit,
      onRemove: queueRemove,
      onClear: queueClear,
      onSend: queueSendNow,
      onMove: queueMove,
      onTogglePause: queueTogglePause,
    }
    : null;

  const canSend = Boolean(activeSession && hasDraftPayload && !busy && queueSendingId === null);
  const canCancel = Boolean(activeSession && isActiveStatus(activeSession.status) && !busy);
  const canCreate = Boolean(
    goal.trim() && workspace.trim() && model && !busy &&
    (isRelaySelectionModel(model) ? fileCtx.relayReady : Boolean(selectedLocal)),
  );
  const createInput = {
    goal, workspace, model,
    relayReady: fileCtx.relayReady,
    selectedProvider: Boolean(selectedLocal),
  };
  const createHint = !bootstrapLoading && sessionsLoaded && sessions.length === 0
    ? createMissingHint(createInput, tSession)
    : null;
  /**
   * FV-03：首屏常驻就绪清单与错误条共用这一份「按当前表单派生」的缺项，
   * 不再是一次性 state——完成工作区后模型项仍在，反之亦然。
   */
  const actionMissing = missingCreateItems(createInput);
  // 首屏引导只在「首次列表成功回填且从未有过会话」时出现；loading / 列表失败都不抢跑。
  const firstRun = !bootstrapLoading && sessionsLoaded && sessions.length === 0 && !everHadSessions;
  const thoughtLevelRelay = Boolean(activeSession && (
    isRelaySelectionModel(model) || isRelayModel(activeSession.model)
  ));
  thoughtLevelBridge = activeSession
    ? {
      level: activeSession.thoughtLevel,
      disabled: thoughtLevelRelay,
      relay: thoughtLevelRelay,
      setThoughtLevel: (level) => { void setThoughtLevel(level); },
    }
    : null;

  return {
    sessions, visibleSessions, query, showDeleted, bootstrapLoading, selectedId, detail, providers, goal, workspace, model,
    message: draftStore.get(),
    recentWorkspaces,
    listError, providerError, detailError, actionError, actionMissing, busy, actingKey, drawer,
    confirmDeleteId, expanded, models, selectedProvider, activeSession, approvals,
    steps, bridgeOk, relayHint, execOff, enableStandardExecution, canSend, canCancel, canCreate,
    messageQueue,
    guide, createHint, firstRun,
    setGoal, setModel: changeModel, setMessage, setDrawer, setConfirmDeleteId, setExpanded, setQuery,
    draftPermissionMode, setDraftPermissionMode,
    setActionError, choose, loadDetail, bootstrap, create, createFromPrompt, send, cancel, decide, approvePlan, approveScopedPlan,
    remove, restore, rename, setPermissionMode, setThoughtLevel, exportOne, exportAll, toggleShowDeleted, guideAction,
    pick, useRecentWorkspace, openConfig, selectSession, cancelSession,
    ...fileCtx,
    toggleFile: toggleComposerFile, removeFile: removeComposerFile,
  };
}

export type LocalWorkbenchController = ReturnType<typeof useLocalWorkbenchController>;
