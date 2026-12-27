/**
 * Wave 55 DESKTOP-3: File-Watch Automation Triggers IPC registrar.
 *
 * Registers:
 *  - `fileTriggers:list`
 *  - `fileTriggers:sync`
 *  - `fileTriggers:simulate`
 *  - `fileTriggers:clearHistory`
 *  - `fileTriggers:pickDirectory`
 *
 * Accepts the single guarded `GuardedIpcMain` from `ipc-handlers.ts` (never imports raw `ipcMain`).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { sanitizeIpcError } from '../ipc-error-sanitize';
import { uiText } from '../ui-texts';
import type { UiLocale } from '../ui-language';
import {
  MAX_TRIGGER_RULES,
  VALID_FILE_WATCH_EVENTS,
  type FileWatchEventType,
  type FileWatchTriggerRule,
} from './file-watch-triggers-pure';
import type { FileWatchTriggerManager } from './file-watch-triggers';

export interface FileWatchTriggerIpcDeps {
  manager: FileWatchTriggerManager;
  getStorageFilePath: () => string;
  getSafeDialogParentWindow: () => BrowserWindow | null;
  currentUiLocale: () => UiLocale;
  log: { info(msg: string): void; warn(msg: string): void };
}

const VALID_EVENT_SET: ReadonlySet<string> = new Set(VALID_FILE_WATCH_EVENTS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Loads persisted file-watch rules from disk (best-effort; corrupt files fail-safe to empty list). */
export function loadPersistedFileWatchRules(filePath: string): FileWatchTriggerRule[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return [];
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    const list = Array.isArray(raw)
      ? raw
      : isPlainRecord(raw) && Array.isArray(raw.rules)
        ? raw.rules
        : [];
    return list.slice(0, MAX_TRIGGER_RULES) as FileWatchTriggerRule[];
  } catch {
    return [];
  }
}

/** Persists normalized file-watch rules atomically via temp file + rename. */
export function persistFileWatchRules(
  filePath: string,
  rules: readonly FileWatchTriggerRule[],
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify({ version: 1, rules }, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup failure */
    }
    throw err;
  }
}

export function registerFileWatchTriggerIpcHandlers(
  ipcMain: GuardedIpcMain,
  deps: FileWatchTriggerIpcDeps,
): void {
  ipcMain.handle('fileTriggers:list', () => {
    try {
      return {
        ok: true,
        rules: deps.manager.listRules(),
        statuses: deps.manager.getAllRuleStatuses(),
        history: deps.manager.getRecentTriggers(),
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'Failed to list file-watch triggers.'),
      };
    }
  });

  ipcMain.handle('fileTriggers:sync', (_event, rawRules: unknown) => {
    const incoming = Array.isArray(rawRules)
      ? rawRules
      : isPlainRecord(rawRules) && Array.isArray(rawRules.rules)
        ? rawRules.rules
        : null;
    if (!incoming) {
      return { ok: false, error: 'Invalid file trigger rules payload.' };
    }
    if (incoming.length > MAX_TRIGGER_RULES) {
      return { ok: false, error: `Maximum ${MAX_TRIGGER_RULES} file-watch trigger rules allowed.` };
    }
    try {
      const summary = deps.manager.syncRules(incoming as FileWatchTriggerRule[]);
      const acceptedRules = deps.manager.listRules();
      try {
        persistFileWatchRules(deps.getStorageFilePath(), acceptedRules);
      } catch (persistErr: unknown) {
        deps.log.warn(
          `file-triggers: persist failed: ${sanitizeIpcError(persistErr, 'write error')}`,
        );
      }
      return {
        ok: true,
        summary,
        rules: acceptedRules,
        statuses: deps.manager.getAllRuleStatuses(),
        history: deps.manager.getRecentTriggers(),
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'Failed to sync file-watch triggers.'),
      };
    }
  });

  ipcMain.handle('fileTriggers:simulate', (_event, rawInput: unknown) => {
    if (!isPlainRecord(rawInput)) {
      return { ok: false, error: 'Invalid simulate payload.' };
    }
    const ruleId = typeof rawInput.ruleId === 'string' ? rawInput.ruleId.trim().slice(0, 128) : '';
    const relativePath = typeof rawInput.relativePath === 'string'
      ? rawInput.relativePath.slice(0, 2048)
      : '';
    const eventType: FileWatchEventType =
      typeof rawInput.eventType === 'string' && VALID_EVENT_SET.has(rawInput.eventType)
        ? (rawInput.eventType as FileWatchEventType)
        : 'change';
    const overrideRule = isPlainRecord(rawInput.overrideRule)
      ? (rawInput.overrideRule as unknown as FileWatchTriggerRule)
      : undefined;

    if (!ruleId && !overrideRule) {
      return { ok: false, error: 'ruleId or overrideRule is required.' };
    }
    try {
      const result = deps.manager.simulateEvent(
        ruleId || overrideRule!.id,
        relativePath,
        eventType,
        {
          recordHistory: false,
          ...(overrideRule ? { overrideRule } : {}),
        },
      );
      return {
        ...result,
        renderedPayload: result.payload?.renderedPayload ?? null,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'Failed to simulate file-watch trigger.'),
      };
    }
  });

  ipcMain.handle('fileTriggers:clearHistory', () => {
    try {
      deps.manager.clearRecentTriggers();
      return { ok: true, history: [] };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeIpcError(err, 'Failed to clear file-watch trigger history.'),
      };
    }
  });

  ipcMain.handle('fileTriggers:pickDirectory', async () => {
    const parent = deps.getSafeDialogParentWindow();
    const opts: Electron.OpenDialogOptions = {
      title: uiText(deps.currentUiLocale(), 'dialog.pickFileTriggerDir.title'),
      properties: ['openDirectory', 'createDirectory'],
    };
    const res = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: true, canceled: true, path: null };
    }
    return { ok: true, canceled: false, path: res.filePaths[0] };
  });
}
