/**
 * Wave 42 DESK-3 — 桌面端「本地文件夹 → 企业知识库」同步的字面量 IPC 接线段。
 *
 * 5 条请求 channel（全部注册到 acfConsole 的 GuardedIpcMain，sender 闸由 ipc.ts 的
 * createGuardedIpcMain 统一提供；渲染层不接触 token、不传任意路径，文件夹只能来自
 * 主进程原生 dialog.showOpenDialog）：
 *   acfConsole:kbSyncList        → { ok:true, data: KbSyncStatusSnapshot }
 *   acfConsole:kbSyncPickAndAdd  { kbFolder?, visibility?: 'private'|'team' } → 弹目录选择器 →
 *                                 新增规则（默认私有；team 映射后端 authenticated）→ 快照
 *   acfConsole:kbSyncRemove      { id } → 删除规则（不删除已同步的知识库文档）→ 快照
 *   acfConsole:kbSyncTogglePause { id, paused? } → 暂停/恢复监听与自动同步 → 快照
 *   acfConsole:kbSyncNow         { id? } → 手动立即同步（冲突条目先刷新远端版本再重试）→ 快照
 *
 * 广播（由 kb-folder-sync.ts 发出）：acfConsole:kbSyncStatusChanged → KbSyncStatusSnapshot。
 * 所有错误统一 { ok:false, error }（sanitizeText 截断 200，绝不外泄 token）。
 *
 * lead 接线（各一行，见最终回报）：
 *   1) `main/acf-console/ipc.ts`：`registerKbFolderSyncIpc(acfIpc);`
 *   2) `main/index.ts`：ready 后 `void startKbFolderSync();`，before-quit 调 `stopKbFolderSync()`
 *   3) `preload/index.ts` 与 `renderer/electron-api.d.ts`：挂 5 个方法 + 1 个 onKbSyncStatusChanged。
 */
import { dialog } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { sanitizeText } from './client';
import {
  getKbFolderSyncEngine,
  type KbFolderSyncEngine,
  type KbSyncStatusSnapshot,
} from './kb-folder-sync';
import {
  isKbSyncRuleId,
  isRecord,
  normalizeKbSyncFolder,
  normalizeKbSyncVisibility,
  type KbSyncVisibility,
} from './kb-folder-sync-pure';

/** 5 条请求 channel 保持字面量（禁通用 call 转发）；preload 同名方法一一对应。 */
export const KB_FOLDER_SYNC_CHANNELS = {
  list: 'acfConsole:kbSyncList',
  pickAndAdd: 'acfConsole:kbSyncPickAndAdd',
  remove: 'acfConsole:kbSyncRemove',
  togglePause: 'acfConsole:kbSyncTogglePause',
  syncNow: 'acfConsole:kbSyncNow',
} as const;

export interface KbSyncPickFolderOptions {
  title: string;
  properties: Array<'openDirectory' | 'noResolveAliases'>;
}

export interface KbSyncPickFolderResult {
  canceled: boolean;
  filePaths: string[];
}

export type KbSyncPickFolderDialog = (
  options: KbSyncPickFolderOptions,
) => Promise<KbSyncPickFolderResult>;

export interface KbFolderSyncIpcDeps {
  /** 注入引擎（selftest 用）；缺省使用 main 进程单例。 */
  engine?: KbFolderSyncEngine;
  /** 注入目录选择器（selftest 用）；缺省 electron dialog.showOpenDialog。 */
  pickFolderDialog?: KbSyncPickFolderDialog;
}

type KbSyncIpcEnvelope<T> = { ok: true; data: T } | { ok: false; error: string };

function errorEnvelope(err: unknown): { ok: false; error: string } {
  const message = sanitizeText(err instanceof Error ? err.message : err == null ? '' : String(err))
    .trim()
    .slice(0, 200);
  return { ok: false, error: message || 'kb_sync_failed' };
}

const defaultPickFolderDialog: KbSyncPickFolderDialog = (options) =>
  dialog.showOpenDialog({
    title: options.title,
    properties: options.properties,
  });

/**
 * 注册 5 条字面量 channel（复用 ipc.ts 里已包好 sender 闸的 acfIpc）。
 * 调用点：`registerAcfConsoleIpcHandlers()` 末尾加 `registerKbFolderSyncIpc(acfIpc);`
 */
export function registerKbFolderSyncIpc(
  acfIpc: GuardedIpcMain,
  deps: KbFolderSyncIpcDeps = {},
): KbFolderSyncEngine {
  const engine = deps.engine ?? getKbFolderSyncEngine();
  const pickFolder = deps.pickFolderDialog ?? defaultPickFolderDialog;

  // 容错：即使 main/index.ts 尚未调用 startKbFolderSync，首次注册也拉起配置加载 / watcher /
  // 启动同步（init 幂等；失败只影响后台同步，不阻断 IPC 注册）。
  void engine.init().catch(() => undefined);

  acfIpc.handle(KB_FOLDER_SYNC_CHANNELS.list, async (): Promise<KbSyncIpcEnvelope<KbSyncStatusSnapshot>> => {
    try {
      return { ok: true, data: await engine.listStatus() };
    } catch (err) {
      return errorEnvelope(err);
    }
  });

  acfIpc.handle(
    KB_FOLDER_SYNC_CHANNELS.pickAndAdd,
    async (_event: unknown, input: unknown): Promise<KbSyncIpcEnvelope<KbSyncStatusSnapshot>> => {
      try {
        const value = isRecord(input) ? input : {};
        let visibility: KbSyncVisibility = 'private';
        if (value.visibility !== undefined) {
          const parsed = normalizeKbSyncVisibility(value.visibility);
          if (!parsed) return { ok: false, error: '可见范围仅支持 private 或 team' };
          visibility = parsed;
        }
        const kbFolder = normalizeKbSyncFolder(value.kbFolder);
        const picked = await pickFolder({
          title: '选择要同步到知识库的本地文件夹',
          properties: ['openDirectory', 'noResolveAliases'],
        });
        if (
          !picked ||
          picked.canceled ||
          !Array.isArray(picked.filePaths) ||
          picked.filePaths.length !== 1 ||
          typeof picked.filePaths[0] !== 'string' ||
          !picked.filePaths[0].trim()
        ) {
          // 用户取消 = 正常无变更返回当前快照（不是错误）
          return { ok: true, data: await engine.listStatus() };
        }
        const added = await engine.addRuleFromFolder(picked.filePaths[0], { kbFolder, visibility });
        if (!added.ok) return { ok: false, error: added.error };
        return { ok: true, data: await engine.listStatus() };
      } catch (err) {
        return errorEnvelope(err);
      }
    },
  );

  acfIpc.handle(
    KB_FOLDER_SYNC_CHANNELS.remove,
    async (_event: unknown, input: unknown): Promise<KbSyncIpcEnvelope<KbSyncStatusSnapshot>> => {
      try {
        const value = isRecord(input) ? input : {};
        const id = value.id;
        if (!isKbSyncRuleId(id)) return { ok: false, error: '同步规则 ID 非法' };
        const removed = await engine.removeRule(id);
        if (!removed) return { ok: false, error: '同步规则不存在' };
        return { ok: true, data: await engine.listStatus() };
      } catch (err) {
        return errorEnvelope(err);
      }
    },
  );

  acfIpc.handle(
    KB_FOLDER_SYNC_CHANNELS.togglePause,
    async (_event: unknown, input: unknown): Promise<KbSyncIpcEnvelope<KbSyncStatusSnapshot>> => {
      try {
        const value = isRecord(input) ? input : {};
        const id = value.id;
        if (!isKbSyncRuleId(id)) return { ok: false, error: '同步规则 ID 非法' };
        const paused = typeof value.paused === 'boolean' ? value.paused : undefined;
        const updated = await engine.togglePause(id, paused);
        if (!updated) return { ok: false, error: '同步规则不存在' };
        return { ok: true, data: await engine.listStatus() };
      } catch (err) {
        return errorEnvelope(err);
      }
    },
  );

  acfIpc.handle(
    KB_FOLDER_SYNC_CHANNELS.syncNow,
    async (_event: unknown, input: unknown): Promise<KbSyncIpcEnvelope<KbSyncStatusSnapshot>> => {
      try {
        const value = isRecord(input) ? input : {};
        if (value.id !== undefined) {
          const id = value.id;
          if (!isKbSyncRuleId(id)) return { ok: false, error: '同步规则 ID 非法' };
          return { ok: true, data: await engine.syncNow(id) };
        }
        return { ok: true, data: await engine.syncNow() };
      } catch (err) {
        return errorEnvelope(err);
      }
    },
  );

  return engine;
}