/**
 * C13 员工会话离线缓存 —— **渲染层桥**（只做 IPC 调用 + 形状校验，不含 UI 状态）。
 *
 * 主进程契约（见 `main/acf-console/employee-session-cache.ts`）：
 *   invoke `acfConsole:employeeSessionCacheGet`  {sessionId} → {ok:true,data:<detail|null>}
 *   invoke `acfConsole:employeeSessionCachePut`   {detail}    → {ok:true,data:{saved:boolean}}
 *
 * 纪律（与 `employee-stream-client.ts` 同口径）：
 *  1. 桥缺失 / invoke 拒绝 / 包络 ok:false / 形状非法 → 一律 **null / false**，**绝不抛**
 *     —— 缓存是「可缺席的优化」，它出问题不能在会话面上变成新错误。
 *  2. 读回来的 detail 必须 `session.id === 请求的 sessionId`（大小写不敏感），否则当
 *     没缓存 —— 防止切会话时把别家会话的快照渲染进来。
 *  3. 写之前过一遍 `normalizeSessionDetail`：只把已知字段送过去，多余字段不出渲染层。
 *  4. 本模块**不缓存**审批（approvals 由 `listSessionApprovals` 实时拉，失败不影响缓存面）。
 */
import { normalizeSessionDetail, type SessionDetailView } from './model';

/** 与主进程 UUID 口径一致（两处各自常量，刻意不跨进程 import）。 */
const SESSION_ID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SESSION_ID_MAX_CHARS = 120;

interface AcfEmployeeSessionCacheBridge {
  employeeSessionCacheGet?: (input: { sessionId: string }) => Promise<unknown> | unknown;
  employeeSessionCachePut?: (input: { detail: unknown }) => Promise<unknown> | unknown;
  employeeSessionCacheClear?: (input: { sessionId?: string }) => Promise<unknown> | unknown;
}

function bridge(): AcfEmployeeSessionCacheBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { electronAPI?: { acfConsole?: unknown } }).electronAPI;
  const acf = host?.acfConsole;
  return acf && typeof acf === 'object' ? (acf as AcfEmployeeSessionCacheBridge) : null;
}

/** 归一 UUID 形状的 sessionId；非法 → null。 */
export function isCachedEmployeeSessionId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length <= SESSION_ID_MAX_CHARS && SESSION_ID_RE.test(trimmed);
}

/**
 * 解包：`{ok:true,data}` → data；`{ok:false}` → undefined（失败标记）；
 * 无包络的裸数据 → 原样（兼容 preload 侧直接 project 的形态）。
 */
function unwrap(raw: unknown): { ok: boolean; data: unknown } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'ok' in raw) {
    const rec = raw as { ok?: unknown; data?: unknown };
    return rec.ok === true ? { ok: true, data: rec.data } : { ok: false, data: undefined };
  }
  return { ok: true, data: raw };
}

/**
 * 读某会话的本机缓存快照。命中 → `SessionDetailView`（已按 model.ts 归一）；
 * 缺桥 / 失败 / 无缓存 / 串号 → null。
 */
export async function readCachedEmployeeSession(
  sessionId: string,
): Promise<SessionDetailView | null> {
  const id = isCachedEmployeeSessionId(sessionId) ? sessionId.trim().toLowerCase() : null;
  if (!id) return null;
  const get = bridge()?.employeeSessionCacheGet;
  if (typeof get !== 'function') return null;
  try {
    const raw = await get({ sessionId: id });
    const envelope = unwrap(raw);
    if (!envelope.ok || envelope.data === null || envelope.data === undefined) return null;
    const view = normalizeSessionDetail(envelope.data);
    if (!view) return null;
    // 串号防护：键必须对得上（大小写不敏感）。
    if (view.session.id.trim().toLowerCase() !== id) return null;
    return view;
  } catch {
    return null;
  }
}

/**
 * 写回某会话最后一次成功 detail（fire-and-forget 语义：调用方 `void` 即可）。
 * 返回 true 只在主进程确实落盘时；其余一律 false，且不抛。
 */
export async function writeCachedEmployeeSession(
  detail: SessionDetailView | null | undefined,
): Promise<boolean> {
  const view = normalizeSessionDetail(detail);
  if (!view) return false;
  if (!isCachedEmployeeSessionId(view.session.id)) return false;
  const put = bridge()?.employeeSessionCachePut;
  if (typeof put !== 'function') return false;
  try {
    const envelope = unwrap(await put({ detail: view }));
    if (!envelope.ok) return false;
    const payload = envelope.data;
    if (payload && typeof payload === 'object' && 'saved' in payload) {
      return (payload as { saved?: unknown }).saved === true;
    }
    return false;
  } catch {
    return false;
  }
}

/** 清某会话（或全部，不传 sessionId）的缓存；失败返回 0，不抛。 */
export async function clearCachedEmployeeSession(sessionId?: string): Promise<number> {
  const id = typeof sessionId === 'string' && isCachedEmployeeSessionId(sessionId)
    ? sessionId.trim().toLowerCase()
    : undefined;
  if (typeof sessionId === 'string' && !id) return 0;
  const clear = bridge()?.employeeSessionCacheClear;
  if (typeof clear !== 'function') return 0;
  try {
    const envelope = unwrap(await (id ? clear({ sessionId: id }) : clear({})));
    if (!envelope.ok) return 0;
    const payload = envelope.data;
    if (payload && typeof payload === 'object' && 'cleared' in payload) {
      const cleared = (payload as { cleared?: unknown }).cleared;
      return typeof cleared === 'number' && Number.isFinite(cleared) ? cleared : 0;
    }
    return 0;
  } catch {
    return 0;
  }
}

/** 桥是否暴露了缓存读写（决定 UI 要不要出「缓存」相关提示；缺桥时静默降级）。 */
export function employeeSessionCacheBridgeAvailable(): boolean {
  const b = bridge();
  return typeof b?.employeeSessionCacheGet === 'function' && typeof b?.employeeSessionCachePut === 'function';
}
