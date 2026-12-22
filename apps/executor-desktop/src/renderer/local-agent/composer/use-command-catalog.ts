/**
 * R34 P2-10：自定义 slash 命令目录（settings bridge → composer slashCatalog）。
 *
 * - `listCommands('local-user')` + 当前工作区 scope（`ws-` + base64url(绝对路径)）各拉一次；
 * - 同名命令 workspace 覆盖 user；缺 id / disabled / inactive 项跳过，坏 template 安全降级；
 * - 桥缺失 / 抛错 / ok:false / 形状异常一律回退为空目录（composer 再用内置 fallback）；
 * - 请求带序号：切工作区 / 切会话后，旧 scope 的晚到响应不能覆盖新结果。
 *
 * 纯函数全部导出便于 node selftest；React hook 只负责调度与去重。
 */
import { useEffect, useRef, useState } from 'react';
import type { SlashCatalogItem } from './mention';

export const USER_COMMAND_TARGET = 'local-user';
export const WORKSPACE_COMMAND_TARGET_PREFIX = 'ws-';

/** 只承诺 listCommands 这一个方法的 settings bridge 最小形状（不 import main 类型）。 */
export interface CommandCatalogBridge {
  listCommands: ListCommands | undefined;
}

export type ListCommands = (target: string) => unknown;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

// ── workspace target 编码（与 main/local-agent/settings-resources.ts encodeWorkspaceTarget 同编码）──

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** 无 padding 的 base64url：TextEncoder 取 UTF-8 字节（renderer 无 Node Buffer），纯 JS 查表编码。 */
export function base64UrlEncode(value: string): string {
  const raw = new TextEncoder().encode(String(value));
  const bytes = [...raw, ...new Array<number>((3 - (raw.length % 3)) % 3).fill(0)];
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += BASE64URL_ALPHABET[(n >> 18) & 63]
      + BASE64URL_ALPHABET[(n >> 12) & 63]
      + BASE64URL_ALPHABET[(n >> 6) & 63]
      + BASE64URL_ALPHABET[n & 63];
  }
  return out.slice(0, Math.ceil(raw.length * 4 / 3));
}

function normalizePathParts(parts: readonly string[], floor: number): string[] {
  const out: string[] = [];
  for (const part of parts.filter(Boolean).filter((value) => value !== '.')) {
    if (part === '..') out.length = Math.max(floor, out.length - 1);
    else out.push(part);
  }
  return out;
}

function normalizePosixAbsolute(input: string): string {
  return `/${normalizePathParts(input.split('/'), 0).join('/')}`;
}

function normalizeWindowsDrive(input: string): string {
  const drive = input.slice(0, 2);
  const out = normalizePathParts(input.slice(2).replace(/\//g, '\\').split('\\'), 0);
  if (out.length === 0) return `${drive}\\`;
  return `${drive}\\${out.join('\\')}`;
}

function normalizeWindowsUnc(input: string): string | null {
  const out = normalizePathParts(input.replace(/\//g, '\\').replace(/^\\+/, '').split('\\'), 2);
  if (out.length < 2) return null;
  const [server, share, ...rest] = out;
  const tail = rest.length > 0 ? `\\${rest.join('\\')}` : '\\';
  return `\\\\${server}\\${share}${tail}`;
}

/**
 * 纯 JS 版 path.resolve（只接受绝对路径）：renderer 不知道主进程 cwd，相对路径无法同编码，
 * 返回 null（调用方只拉 user scope）。POSIX `/...`、Windows `C:\...` / `\\server\share` 与
 * Node path.resolve / path.win32.resolve 归一化结果一致（尾部斜杠被去掉，根除外）。
 */
export function resolveWorkspacePath(root: unknown): string | null {
  const value = text(root).trim();
  if (/^[A-Za-z]:[\\/]/.test(value)) return normalizeWindowsDrive(value);
  if (value.startsWith('\\\\')) return normalizeWindowsUnc(value);
  if (value.startsWith('/')) return normalizePosixAbsolute(value);
  return null;
}

/** `ws-` + base64url(path.resolve(root))；root 非绝对路径时返回 null（不猜 cwd）。 */
export function encodeWorkspaceTarget(root: unknown): string | null {
  const resolved = resolveWorkspacePath(root);
  if (!resolved) return null;
  return `${WORKSPACE_COMMAND_TARGET_PREFIX}${base64UrlEncode(resolved)}`;
}

// ── settings 资源 → SlashCatalogItem ────────────────────────────────────────

/** 真实 SettingsResourceView.id 是 `t:<targetId>:<recordId>`；selftest / 旧形状可直接是命令名。 */
export function commandIdOfResourceId(rawId: unknown): string {
  const id = text(rawId).trim();
  const match = /^t:[A-Za-z0-9_-]+:([\s\S]+)$/.exec(id);
  return (match ? match[1] : id).trim().replace(/^\/+/, '');
}

const INACTIVE_COMMAND_STATUSES = new Set(['inactive', 'disabled', 'error']);

/** config 可为纯字符串模板或 `{ template, hint }`；其它形状/非字符串 template 安全降级为无模板。 */
function commandConfigOf(config: unknown): { template: string; hint: string } {
  if (typeof config === 'string') return { template: config, hint: '' };
  if (!isRecord(config)) return { template: '', hint: '' };
  const template = typeof config.template === 'string' ? config.template : '';
  return { template, hint: text(config.hint) };
}

/**
 * 归一一条 settings 命令资源。跳过：缺 id、enabled===false、status inactive/disabled/error。
 * name 缺失时降级为命令 id 当 label；config 形状异常/非字符串 template 安全降级为无模板。
 * template 逐字保留（不 trim、不拼 hint）；空/纯空白由 slashCommandsFrom 视作未提供。
 */
export function commandCatalogItemFromResource(raw: unknown): SlashCatalogItem | null {
  if (!isRecord(raw)) return null;
  if (raw.enabled === false) return null;
  if (INACTIVE_COMMAND_STATUSES.has(text(raw.status).trim().toLowerCase())) return null;
  const id = commandIdOfResourceId(raw.id);
  if (!id) return null;
  const { template, hint } = commandConfigOf(raw.config);
  const name = text(raw.name).trim();
  return {
    id,
    label: name || id,
    description: text(raw.description),
    hint,
    template,
  };
}

/** SettingsBridgeEnvelope<SettingsResourceView[]> → SlashCatalogItem[]；任何异常形状返回 []。 */
export function commandCatalogFromEnvelope(raw: unknown): SlashCatalogItem[] {
  if (!isRecord(raw) || raw.ok !== true || !Array.isArray(raw.data)) return [];
  return raw.data
    .map((entry) => commandCatalogItemFromResource(entry))
    .filter((item): item is SlashCatalogItem => item !== null);
}

/** 合并顺序：user 原序在前；workspace 同名（忽略大小写）覆盖 user 的条目；其余 workspace 项追加。 */
export function mergeCommandCatalogs(
  user: readonly SlashCatalogItem[],
  workspace: readonly SlashCatalogItem[],
): SlashCatalogItem[] {
  const byId = new Map<string, SlashCatalogItem>();
  for (const item of [...user, ...workspace]) {
    byId.set(item.id.toLowerCase(), item);
  }
  return [...byId.values()];
}

/** 默认从 window.electronAPI.listCommands 读（保留 this 绑定）；缺桥返回 null。 */
export function defaultCommandList(): ListCommands | null {
  const g = globalThis as unknown as { electronAPI: CommandCatalogBridge | undefined };
  const api = g.electronAPI;
  const list = api?.listCommands;
  if (typeof list !== 'function') return null;
  return (target: string) => list.call(api, target);
}

async function requestCommands(list: ListCommands, target: string): Promise<unknown> {
  try {
    return await list(target);
  } catch {
    return null;
  }
}

interface CommandCatalogOptionFields {
  listCommands: ListCommands | null | undefined;
  /** activeSession.workspaceRoot 优先。 */
  workspaceRoot: string | null | undefined;
  /** 没有 activeSession 时回退到 c.workspace。 */
  fallbackWorkspace: string | null | undefined;
}

export type LoadCommandCatalogOptions = Partial<CommandCatalogOptionFields>;

/**
 * 拉取并合并 user + 当前 workspace 的命令目录。永不 reject：
 * 单 scope 失败只丢该 scope；两个都失败返回 [] → slashCommandsFrom([]) 用内置 fallback。
 */
export async function loadCommandCatalog(
  options: LoadCommandCatalogOptions = {},
): Promise<SlashCatalogItem[]> {
  const { listCommands = defaultCommandList(), workspaceRoot, fallbackWorkspace } = options;
  const list = listCommands;
  if (typeof list !== 'function') return [];
  const root = text(workspaceRoot).trim() || text(fallbackWorkspace).trim();
  const workspaceTarget = encodeWorkspaceTarget(root);
  const [userEnvelope, workspaceEnvelope] = await Promise.all([
    requestCommands(list, USER_COMMAND_TARGET),
    workspaceTarget ? requestCommands(list, workspaceTarget) : Promise.resolve(null),
  ]);
  return mergeCommandCatalogs(
    commandCatalogFromEnvelope(userEnvelope),
    commandCatalogFromEnvelope(workspaceEnvelope),
  );
}

/** sessionId：切会话重取；active：工作台从设置页等 tab 切回时重取（设置页新建命令后立即生效）。 */
export type UseCommandCatalogOptions = LoadCommandCatalogOptions
  & Partial<{ sessionId: string | null | undefined; active: boolean }>;

/**
 * 工作台用 hook：切工作区 / 切会话触发重取，token + cleanup 双保险丢弃晚到响应。
 * 依赖只有原始字符串（注入函数放 ref）→ 每次 render 的新 options 对象不会造成重复请求。
 */
export function useCommandCatalog(options: UseCommandCatalogOptions = {}): readonly SlashCatalogItem[] {
  const [catalog, setCatalog] = useState<readonly SlashCatalogItem[]>([]);
  const activeToken = useRef<object | null>(null);
  // 注入只作测试/DI：放 ref 里避免调用方每次 render 的新函数引用触发无限重取。
  const listCommandsRef = useRef(options.listCommands);
  listCommandsRef.current = options.listCommands;
  const workspaceRoot = text(options.workspaceRoot).trim();
  const fallbackWorkspace = text(options.fallbackWorkspace).trim();
  const sessionId = text(options.sessionId);
  const active = options.active !== false;

  useEffect(() => {
    if (!active) return undefined;
    const token = {};
    activeToken.current = token;
    const commit = (next: readonly SlashCatalogItem[]) => {
      if (activeToken.current !== token) return;
      setCatalog(next);
    };
    void loadCommandCatalog({ listCommands: listCommandsRef.current, workspaceRoot, fallbackWorkspace })
      .then(commit, () => commit([]));
    return () => {
      activeToken.current = null;
    };
  }, [active, sessionId, workspaceRoot, fallbackWorkspace]);

  return catalog;
}
