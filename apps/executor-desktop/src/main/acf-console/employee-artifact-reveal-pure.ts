/**
 * C14 已保存产物「在本机定位」—— 主进程侧**纯逻辑**（无 electron / 无 fs / 无网络）。
 *
 * ## 白名单纪律（零穿越面）
 *
 *  1. 只有**本进程内成功保存过**的 `{sessionId, executionId, name}` 组合才能定位；
 *     绝对路径只在主进程内存里（渲染层永远只传标识，不传 path）。
 *  2. 标识先过 `parseArtifactRef`（与 save 同一套 UUID + 文件名白名单），然后拼成
 *     组合键；**任一成分不同**（换会话 / 换执行 / 换文件名）都算「没保存过」。
 *  3. 未命中 / 非法入参一律 `{ok:false, code:'not_saved'}` —— 不区分「你不该知道」
 *     与「没保存过」，避免把白名单变成探测面。
 *  4. 重启后内存清空 ⇒ 一律 not_saved（预期行为；不为了好用去放宽校验）。
 *  5. 上限 `SAVED_ARTIFACT_LIMIT`，超出按 FIFO 淘汰最旧条目（长会话里保存很多
 *     产物也不无限涨）。
 *
 * 真正碰 Electron（`shell.showItemInFolder`）的编排在 employee-artifact-ipc.ts；
 * 这里能被 node 直接逐值断言（伪造路径 / 其它会话 / 其它文件名都要被拒）。
 */
import * as path from 'node:path';
import { parseArtifactRef } from './employee-artifact-pure';

/** 内存白名单上限（FIFO）。 */
export const SAVED_ARTIFACT_LIMIT = 200;

/** 未保存过 / 入参非法时的统一人话（渲染层按 code 自己再本地化）。 */
export const REVEAL_NOT_SAVED_TEXT =
  '该产物还没有在本机保存过，请先「保存到本机」再定位（重启客户端后需重新保存一次）';

export interface SavedArtifactEntry {
  sessionId?: string;
  executionId: string;
  name: string;
  /** 保存成功后的绝对路径（只能来自 showSaveDialog 的结果）。 */
  filePath: string;
}

export interface RevealFailure {
  ok: false;
  code: 'not_saved';
  error: string;
}

/** 主进程内部查白名单的结果（带路径；绝不越过 IPC 边界给渲染层）。 */
export type SavedArtifactLookup = { ok: true; filePath: string } | RevealFailure;

/** IPC handler 返回值（外层再包一层 {ok,data}，见 employee-artifact-ipc.ts）。 */
export type ArtifactRevealOutcome = { ok: true; revealed: true } | RevealFailure;

export function revealFailure(error: string = REVEAL_NOT_SAVED_TEXT): RevealFailure {
  return { ok: false, code: 'not_saved', error };
}

/**
 * 组合键：规范化后的 sessionId + executionId + name，NUL 分隔（任一分量含
 * 分隔符都不可能——三者都过 UUID/文件名白名单，NUL 不在允许字符集里）。
 * 非法入参 → null（调用方按 not_saved 处理）。
 */
export function savedArtifactKey(input: unknown): string | null {
  const parsed = parseArtifactRef(input);
  if (!parsed.ok) return null;
  const ref = parsed.ref;
  return `${ref.sessionId}\u0000${ref.executionId}\u0000${ref.name}`;
}

export interface SavedArtifactRegistry {
  /** 记录一次成功保存；路径非法（不是绝对路径）→ false，不入白名单。 */
  remember(entry: SavedArtifactEntry | null | undefined): boolean;
  /** 按同一标识组合查白名单；未命中/非法一律 {ok:false,code:'not_saved'}。 */
  lookup(input: unknown): SavedArtifactLookup;
  size(): number;
  clear(): void;
}

/**
 * 内存白名单（本进程内有效）。默认上限 200 条，重复保存同一标识会刷新路径并
 * 移到队尾（最新一次保存成功的位置生效）。
 */
export function createSavedArtifactRegistry(
  limit: number = SAVED_ARTIFACT_LIMIT,
): SavedArtifactRegistry {
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? Math.min(1_000, Math.trunc(limit)) : SAVED_ARTIFACT_LIMIT;
  const entries = new Map<string, string>();

  return {
    remember(entry) {
      if (!entry || typeof entry !== 'object') return false;
      const key = savedArtifactKey(entry);
      if (!key) return false;
      const filePath = typeof entry.filePath === 'string' ? entry.filePath : '';
      if (!filePath || !path.isAbsolute(filePath)) return false;
      // 重新保存同一标识：旧的先删再插入，保持「最新一次在队尾」的 FIFO 语义。
      entries.delete(key);
      entries.set(key, filePath);
      while (entries.size > safeLimit) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
      return true;
    },
    lookup(input) {
      const key = savedArtifactKey(input);
      if (!key) return revealFailure();
      const filePath = entries.get(key);
      if (!filePath) return revealFailure();
      return { ok: true, filePath };
    },
    size() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
  };
}
