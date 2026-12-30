/**
 * R102-P1 · 工作区上下文键与切换单飞纯函数模型（按 R15 / R16 / R11 范式；不接生产 UI）。
 *
 * 三块互相独立、可直接单测的契约：
 *   1. 稳定上下文键：路径做词法归一（反斜杠、重复斜杠、`.` / `..`、尾斜杠、盘符小写），
 *      再由 `sha256("local:" + 归一化路径)` 派生 `ws-<hex>`。等价路径同键、不同路径不碰撞；
 *      相对路径 / 含控制字符 / 非字符串一律 fail-closed 返回 null，不猜。
 *   2. 切换单飞：`beginSwitch` 每次递增 requestId 并取代先前在途切换；旧 token 的
 *      `isCurrent()` 变 false、`acceptResponse` 丢弃陈旧响应；用户主动切换优先于
 *      自动恢复（自动恢复不得抢占用户等待中的切换）；`finish` 只结算自己的那次切换。
 *   3. 不可变 keyed 缓存：每次 set/remove 返回新缓存，snapshot 冻结且以 null 原型 +
 *      defineProperty 构建，拒绝 `__proto__` / `constructor` / `prototype` 等保留键。
 *
 * 全部函数无副作用（除控制器内部状态），不依赖 DOM / Node 专有 API。
 */

export const WORKSPACE_CONTEXT_KEY_VERSION = 1;
export const WORKSPACE_KEY_PREFIX = 'local:';
export const WORKSPACE_CONTEXT_KEY_PATTERN = /^ws-[0-9a-f]{64}$/;
export const MAX_WORKSPACE_PATH_LENGTH = 4096;
export const MAX_WORKSPACE_CACHE_KEY_LENGTH = 200;

const RESERVED_CACHE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const LOGICAL_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DRIVE_PATH_PATTERN = /^([A-Za-z]):\/(.*)$/;
function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * 1. 同步 SHA-256（纯 TS，无依赖，Node 与浏览器同结果）
 * ------------------------------------------------------------------ */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

/** 手动 UTF-8 编码（孤立代理项按 U+FFFD，和 TextEncoder 一致），避免依赖全局对象。 */
function toUtf8Bytes(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    const isHigh = code >= 0xd800 && code <= 0xdbff;
    const next = isHigh && i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    if (isHigh && next >= 0xdc00 && next <= 0xdfff) {
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      i += 1;
    } else if (code >= 0xd800 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return out;
}

/** 同步 SHA-256 → 小写十六进制。导出以便对标准向量做单元测试。 */
export function sha256Hex(input: string): string {
  const bytes = toUtf8Bytes(input);
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  bytes.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff);
  bytes.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff);

  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i += 1) {
      const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }
  return Array.from(state, (word) => word.toString(16).padStart(8, '0')).join('');
}

/* ------------------------------------------------------------------ *
 * 2. 稳定上下文键
 * ------------------------------------------------------------------ */

/**
 * 词法归一工作区路径（不访问文件系统）。
 *   - 反斜杠统一为 `/`；折叠重复斜杠；去 `.`；`..` 弹栈（根处截断，不越界）
 *   - 去尾斜杠（根 `/` 与盘符根 `c:/` 除外）
 *   - 盘符字母小写（`C:\repo` → `c:/repo`）；其余段**保留大小写**——
 *     大小写不同的路径在 POSIX 上是不同目录，折叠会造成碰撞。
 *   - 相对路径、空串、含控制字符（含 NUL）、超长或非字符串 → null（fail-closed）。
 */
export function normalizeWorkspacePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length === 0 || text.length > MAX_WORKSPACE_PATH_LENGTH) return null;
  if (hasControlChars(text)) return null;
  const slashed = text.replace(/\\/g, '/');
  const driveMatch = DRIVE_PATH_PATTERN.exec(slashed);
  const drive = driveMatch ? driveMatch[1].toLowerCase() : null;
  let body = driveMatch ? '/' + driveMatch[2] : slashed;
  if (!body.startsWith('/')) return null;
  const stack: string[] = [];
  for (const segment of body.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  body = stack.join('/');
  return drive === null ? '/' + body : drive + ':/' + body;
}

/** `sha256("local:" + 归一化路径)` → `ws-<64 hex>`；非法路径返回 null。 */
export function computeWorkspaceContextKey(rawPath: unknown): string | null {
  const normalized = normalizeWorkspacePath(rawPath);
  if (normalized === null) return null;
  return 'ws-' + sha256Hex(WORKSPACE_KEY_PREFIX + normalized);
}

export function isValidWorkspaceContextKey(key: unknown): key is string {
  return typeof key === 'string' && WORKSPACE_CONTEXT_KEY_PATTERN.test(key);
}

/**
 * 版本化持久化键：`acf.<logicalKey>.<contextKey>.v<version>`。
 * 任一段不合法（logicalKey 只允许小写安全字符、contextKey 必须是 ws- 键、
 * version 必须是 1–999 整数）返回 null，不拼出半成品键。
 */
export function versionedWorkspaceStorageKey(
  contextKey: unknown,
  logicalKey: unknown,
  version: unknown = WORKSPACE_CONTEXT_KEY_VERSION,
): string | null {
  if (!isValidWorkspaceContextKey(contextKey)) return null;
  if (typeof logicalKey !== 'string' || !LOGICAL_KEY_PATTERN.test(logicalKey)) return null;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 999) return null;
  return `acf.${logicalKey}.${contextKey}.v${version}`;
}

/* ------------------------------------------------------------------ *
 * 3. 切换单飞令牌 + 陈旧响应丢弃
 * ------------------------------------------------------------------ */

export type WorkspaceSwitchTrigger = 'user' | 'auto-restore';

export interface WorkspaceSwitchSnapshot {
  readonly requestId: number;
  readonly contextKey: string;
  readonly trigger: WorkspaceSwitchTrigger;
  readonly startedAt: number;
}

export interface WorkspaceSwitchToken {
  readonly requestId: number;
  readonly contextKey: string;
  readonly trigger: WorkspaceSwitchTrigger;
  readonly startedAt: number;
  /** 本 token 是否取代了此前在途的切换（earlier === true）。 */
  readonly earlier: boolean;
  isCurrent(): boolean;
  finish(): void;
}

export interface WorkspaceSwitchBeginInput {
  contextKey: string;
  trigger: WorkspaceSwitchTrigger;
  at?: number;
}

export interface WorkspaceSwitchController {
  beginSwitch(input: WorkspaceSwitchBeginInput): WorkspaceSwitchToken | null;
  isCurrent(token: WorkspaceSwitchToken): boolean;
  acceptResponse(token: WorkspaceSwitchToken, responseContextKey: string): boolean;
  current(): WorkspaceSwitchSnapshot | null;
  isPending(): boolean;
  cancelCurrent(): boolean;
  lastUserSwitch(): WorkspaceSwitchSnapshot | null;
}

interface SwitchEntry {
  snapshot: WorkspaceSwitchSnapshot;
  token: WorkspaceSwitchToken | null;
  cancelled: boolean;
  finished: boolean;
}

/**
 * 切换单飞控制器：
 *   - 每次 `beginSwitch` 递增 requestId；旧 token 立即失效（isCurrent=false），
 *     其迟到响应由 `acceptResponse` 丢弃（返回 false）。
 *   - 主动切换（trigger='user'）永远被接受并覆盖在途切换；自动恢复（'auto-restore'）
 *     不得抢占**用户等待中**的切换（返回 null），也不会写入 lastUserSwitch。
 *   - `finish()` 只结算自己那次切换；被取代的旧 token 调 finish 不影响新切换。
 *   - `cancelCurrent()`（登出/断连/主动放弃）使当前 token 失效并清空 current。
 */
export function createWorkspaceSwitchController(): WorkspaceSwitchController {
  let requestSeq = 0;
  let active: SwitchEntry | null = null;
  let lastUser: WorkspaceSwitchSnapshot | null = null;

  const isCurrent = (token: WorkspaceSwitchToken): boolean => {
    if (active === null || active.cancelled) return false;
    // constant-time-exempt: 单飞控制器内部不透明句柄对象身份比较，非凭据
    if (active.token === token) return true;
    return false;
  };

  return {
    beginSwitch(input: WorkspaceSwitchBeginInput): WorkspaceSwitchToken | null {
      if (!input || typeof input !== 'object') return null;
      const { contextKey, trigger } = input;
      if (trigger !== 'user' && trigger !== 'auto-restore') return null;
      if (!isValidWorkspaceContextKey(contextKey)) return null;
      const userPending = active !== null && !active.cancelled && !active.finished && active.snapshot.trigger === 'user';
      if (trigger === 'auto-restore' && userPending) return null;

      const at = Number.isFinite(input.at) ? (input.at as number) : Date.now();
      const earlier = active !== null && !active.cancelled && !active.finished;
      const snapshot: WorkspaceSwitchSnapshot = Object.freeze({
        requestId: requestSeq + 1,
        contextKey,
        trigger,
        startedAt: at,
      });
      requestSeq += 1;
      const entry: SwitchEntry = { snapshot, token: null, cancelled: false, finished: false };
      const token: WorkspaceSwitchToken = {
        requestId: snapshot.requestId,
        contextKey: snapshot.contextKey,
        trigger: snapshot.trigger,
        startedAt: snapshot.startedAt,
        earlier,
        isCurrent: () => isCurrent(token),
        finish: () => {
          if (active === entry && !entry.cancelled) entry.finished = true;
        },
      };
      entry.token = token;
      active = entry;
      if (trigger === 'user') lastUser = snapshot;
      return token;
    },

    isCurrent,

    acceptResponse(token: WorkspaceSwitchToken, responseContextKey: string): boolean {
      if (!token || typeof token !== 'object') return false;
      if (!isCurrent(token)) return false;
      // constant-time-exempt: 工作区上下文键比较（路由/状态键），非凭据
      return responseContextKey === token.contextKey;
    },

    current(): WorkspaceSwitchSnapshot | null {
      if (active === null || active.cancelled) return null;
      return active.snapshot;
    },

    isPending(): boolean {
      return active !== null && !active.cancelled && !active.finished;
    },

    cancelCurrent(): boolean {
      if (active === null || active.cancelled) return false;
      active.cancelled = true;
      return true;
    },

    lastUserSwitch(): WorkspaceSwitchSnapshot | null {
      return lastUser;
    },
  };
}

/* ------------------------------------------------------------------ *
 * 4. 不可变 keyed 缓存 + 原型键防护
 * ------------------------------------------------------------------ */

export interface WorkspaceKeyedCache<T> {
  readonly size: number;
  has(key: string): boolean;
  get(key: string): T | undefined;
  set(key: string, value: T): WorkspaceKeyedCache<T>;
  remove(key: string): WorkspaceKeyedCache<T>;
  keys(): readonly string[];
  snapshot(): Readonly<Record<string, T>>;
}

/** 安全缓存键：非空、≤200 字符、无控制字符、不是 `__proto__` / `constructor` / `prototype`。 */
export function isSafeWorkspaceCacheKey(key: unknown): key is string {
  if (typeof key !== 'string') return false;
  if (key.length === 0 || key.length > MAX_WORKSPACE_CACHE_KEY_LENGTH) return false;
  if (RESERVED_CACHE_KEYS.has(key)) return false;
  return !hasControlChars(key);
}

function assertSafeKey(key: string): void {
  if (!isSafeWorkspaceCacheKey(key)) throw new Error('WORKSPACE_CACHE_INVALID_KEY');
}

function buildKeyedCache<T>(data: Map<string, T>): WorkspaceKeyedCache<T> {
  let snapshotMemo: Readonly<Record<string, T>> | null = null;
  const keysMemo = Object.freeze(Array.from(data.keys()));

  const cache: WorkspaceKeyedCache<T> = {
    get size() {
      return data.size;
    },
    has(key: string) {
      return isSafeWorkspaceCacheKey(key) && data.has(key);
    },
    get(key: string) {
      return isSafeWorkspaceCacheKey(key) ? data.get(key) : undefined;
    },
    set(key: string, value: T) {
      assertSafeKey(key);
      const next = new Map(data);
      next.set(key, value);
      return buildKeyedCache(next);
    },
    remove(key: string) {
      if (!isSafeWorkspaceCacheKey(key) || !data.has(key)) return cache;
      const next = new Map(data);
      next.delete(key);
      return buildKeyedCache(next);
    },
    keys() {
      return keysMemo;
    },
    snapshot() {
      if (snapshotMemo !== null) return snapshotMemo;
      const target = Object.create(null) as Record<string, T>;
      for (const [key, value] of data) {
        Object.defineProperty(target, key, { value, enumerable: true, writable: false, configurable: false });
      }
      snapshotMemo = Object.freeze(target);
      return snapshotMemo;
    },
  };
  return cache;
}

/**
 * 不可变 keyed 缓存：`set` / `remove` 返回新缓存（原缓存不变）；`snapshot()` 冻结、
 * 以 null 原型 + `defineProperty` 构建（即使键名像 `toString` 也是自有数据属性，
 * 且不会触碰 `Object.prototype`）。保留键直接抛 `WORKSPACE_CACHE_INVALID_KEY`。
 */
export function createWorkspaceKeyedCache<T>(
  initial?: Readonly<Record<string, T>> | Iterable<readonly [string, T]>,
): WorkspaceKeyedCache<T> {
  const data = new Map<string, T>();
  if (initial !== undefined && initial !== null) {
    if (typeof (initial as Iterable<unknown>)[Symbol.iterator] === 'function') {
      for (const pair of initial as Iterable<readonly [string, T]>) {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error('WORKSPACE_CACHE_INVALID_ENTRY');
        assertSafeKey(pair[0]);
        data.set(pair[0], pair[1]);
      }
    } else {
      for (const key of Object.keys(initial as Record<string, T>)) {
        assertSafeKey(key);
        data.set(key, (initial as Record<string, T>)[key]);
      }
    }
  }
  return buildKeyedCache(data);
}
