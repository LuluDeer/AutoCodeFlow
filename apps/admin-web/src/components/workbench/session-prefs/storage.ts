/**
 * R40-S8：会话置顶/归档/重命名的本地存储容错层。
 *
 * - key 版本化（调用方传 base key，这里拼作用域后缀）；
 * - 按当前登录用户隔离：从持久化认证态读 `state.user.id`，缺失/损坏回落全局；
 * - 所有读写 try/catch，坏 JSON 回落空值，绝不抛错打断工作台。
 */

const AUTH_PERSIST_KEY = 'autoflow-auth';

/** 从持久化认证态取用户 id；未登录/损坏/缺失 → 'global'。 */
function userScopeSuffix(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'global';
    const raw = window.localStorage.getItem(AUTH_PERSIST_KEY);
    if (!raw) return 'global';
    const parsed = JSON.parse(raw) as { state?: { user?: { id?: unknown } } };
    const id = parsed?.state?.user?.id;
    if (id == null) return 'global';
    const slug = String(id).replace(/[^a-zA-Z0-9_-]/g, '');
    return slug || 'global';
  } catch {
    return 'global';
  }
}

/** 拼出带用户作用域的完整 localStorage key。 */
export function scopedStorageKey(baseKey: string): string {
  return `${baseKey}#${userScopeSuffix()}`;
}

/** 读取并 JSON.parse；缺失/损坏/不可用 → null（调用方回落缺省）。 */
export function safeReadJson(rawKey: string): unknown {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(scopedStorageKey(rawKey));
    if (!raw) return null;
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** 写回 JSON；隐私模式 / 配额耗尽静默失败，本次内存态仍生效。 */
export function safeWriteJson(rawKey: string, value: unknown): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      scopedStorageKey(rawKey),
      JSON.stringify(value),
    );
  } catch {
    // 同 session-list-preferences.ts：写入失败不影响当前视图。
  }
}
