/**
 * R9 #6: Encrypted Portable Backup Vault IPC wiring (`vault:export`, `vault:inspect`, `vault:import`).
 *
 * Modular registrar following the `executor-health-ipc.ts` / `diagnostics-ipc.ts` pattern:
 *  - Accepts the single guarded `GuardedIpcMain` instance from `ipc-handlers.ts` (never imports raw `ipcMain`).
 *  - Always uses `getSafeDialogParentWindow()` for native Save/Open dialogs.
 *  - Never accepts arbitrary renderer file paths; `vault:inspect` returns an opaque main-owned `selectionId`
 *    that `vault:import` can optionally reuse without re-prompting.
 *  - Normalizes `BackupVaultError` into clean structured `{ ok: false, code, error }` payloads and never
 *    logs or echoes passphrases.
 */
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { app, dialog, type BrowserWindow } from 'electron';
import type { GuardedIpcMain } from './ipc-sender-guard';
import {
  BackupVaultError,
  backupVaultFileName,
  inspectBackupVaultFile,
  readBackupVaultFile,
  writeBackupVaultFile,
  type BackupVaultErrorCode,
  type BackupVaultHeader,
  type BackupVaultPayload,
} from './backup-vault';
import { sanitizeIpcError } from './ipc-error-sanitize';
import { uiText } from './ui-texts';
import type { UiLocale } from './ui-language';

export interface BackupVaultIpcDeps {
  getSafeDialogParentWindow: () => BrowserWindow | null;
  currentUiLocale: () => UiLocale;
  getMaskedConfig: () => Record<string, unknown>;
  applyImportedConfig: (rawConfig: Record<string, unknown>) => Promise<{
    ok: boolean;
    error?: string;
    reloadError?: string;
    restartDeferred?: boolean;
  }>;
  log: { info(msg: string): void; warn(msg: string): void };
}

export type VaultExportIpcResult =
  | {
      ok: true;
      fileName: string;
      entryCount: number;
      createdAt: string;
      appVersion: string;
    }
  | { ok: false; canceled: true }
  | { ok: false; code: BackupVaultErrorCode | 'INTERNAL_ERROR'; error: string };

export type VaultInspectIpcResult =
  | {
      ok: true;
      selectionId: string;
      fileName: string;
      header: BackupVaultHeader;
    }
  | { ok: false; canceled: true }
  | { ok: false; code: BackupVaultErrorCode | 'INTERNAL_ERROR'; error: string };

export type VaultImportIpcResult =
  | {
      ok: true;
      fileName: string;
      configApplied: boolean;
      reloadError?: string;
      restartDeferred?: boolean;
      localState?: Record<string, unknown>;
      entries?: Record<string, unknown>;
      metadata?: BackupVaultPayload['metadata'];
    }
  | { ok: false; canceled: true }
  | { ok: false; code: BackupVaultErrorCode | 'CONFIG_REJECTED' | 'INTERNAL_ERROR'; error: string };

const MAX_REMEMBERED_SELECTIONS = 8;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function vaultErrorResult(
  err: unknown,
  fallbackMessage: string,
): { ok: false; code: BackupVaultErrorCode | 'INTERNAL_ERROR'; error: string } {
  if (err instanceof BackupVaultError) {
    return { ok: false, code: err.code, error: err.message };
  }
  return {
    ok: false,
    code: 'INTERNAL_ERROR',
    error: sanitizeIpcError(err, fallbackMessage),
  };
}

export function registerBackupVaultIpcHandlers(
  ipcMain: GuardedIpcMain,
  deps: BackupVaultIpcDeps,
): void {
  const inspectedSelections = new Map<string, string>();

  const rememberSelection = (filePath: string): string => {
    const id = crypto.randomBytes(12).toString('hex');
    inspectedSelections.set(id, filePath);
    while (inspectedSelections.size > MAX_REMEMBERED_SELECTIONS) {
      const oldestKey = inspectedSelections.keys().next().value;
      if (oldestKey === undefined) break;
      inspectedSelections.delete(oldestKey);
    }
    return id;
  };

  ipcMain.handle('vault:export', async (_event, rawInput: unknown): Promise<VaultExportIpcResult> => {
    const input = isPlainRecord(rawInput) ? rawInput : {};
    const passphrase = typeof input.passphrase === 'string' ? input.passphrase : '';
    const localState = isPlainRecord(input.localState) ? input.localState : undefined;
    const entries = isPlainRecord(input.entries) ? input.entries : undefined;
    const note = typeof input.note === 'string' && input.note.trim()
      ? input.note.trim().slice(0, 500)
      : undefined;

    if (passphrase.length < 8) {
      return {
        ok: false,
        code: 'WEAK_PASSPHRASE',
        error: 'Backup passphrase must be at least 8 characters long.',
      };
    }

    const parent = deps.getSafeDialogParentWindow();
    const saveOpts: Electron.SaveDialogOptions = {
      title: uiText(deps.currentUiLocale(), 'dialog.exportVault.title'),
      defaultPath: path.join(app.getPath('downloads'), backupVaultFileName(new Date())),
      filters: [{ name: 'AutoCodeFlow Vault', extensions: ['acfvault'] }],
    };
    const dialogResult = parent
      ? await dialog.showSaveDialog(parent, saveOpts)
      : await dialog.showSaveDialog(saveOpts);

    if (dialogResult.canceled || !dialogResult.filePath) {
      return { ok: false, canceled: true };
    }

    try {
      const appVersion = app.getVersion();
      const payload: BackupVaultPayload = {
        config: deps.getMaskedConfig(),
        ...(localState ? { localState } : {}),
        ...(entries ? { entries } : {}),
        metadata: {
          appVersion,
          platform: process.platform,
          ...(note ? { note } : {}),
        },
      };
      const envelope = writeBackupVaultFile(dialogResult.filePath, payload, passphrase, {
        appVersion,
      });
      const fileName = path.basename(dialogResult.filePath);
      deps.log.info(`vault: exported ${fileName} (${envelope.entries.length} entries)`);
      return {
        ok: true,
        fileName,
        entryCount: envelope.entries.length,
        createdAt: envelope.createdAt,
        appVersion: envelope.appVersion,
      };
    } catch (err: unknown) {
      const out = vaultErrorResult(err, 'Failed to export backup vault.');
      deps.log.warn(`vault: export failed (${out.code})`);
      return out;
    }
  });

  ipcMain.handle('vault:inspect', async (): Promise<VaultInspectIpcResult> => {
    const parent = deps.getSafeDialogParentWindow();
    const openOpts: Electron.OpenDialogOptions = {
      title: uiText(deps.currentUiLocale(), 'dialog.inspectVault.title'),
      filters: [
        { name: 'AutoCodeFlow Vault', extensions: ['acfvault'] },
        { name: 'JSON', extensions: ['json'] },
      ],
      properties: ['openFile'],
    };
    const dialogResult = parent
      ? await dialog.showOpenDialog(parent, openOpts)
      : await dialog.showOpenDialog(openOpts);

    if (dialogResult.canceled || dialogResult.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    const filePath = dialogResult.filePaths[0];
    try {
      const header = inspectBackupVaultFile(filePath);
      const selectionId = rememberSelection(filePath);
      return {
        ok: true,
        selectionId,
        fileName: path.basename(filePath),
        header,
      };
    } catch (err: unknown) {
      const out = vaultErrorResult(err, 'Failed to inspect backup vault.');
      deps.log.warn(`vault: inspect failed (${out.code})`);
      return out;
    }
  });

  ipcMain.handle('vault:import', async (_event, rawInput: unknown): Promise<VaultImportIpcResult> => {
    const input = isPlainRecord(rawInput) ? rawInput : {};
    const passphrase = typeof input.passphrase === 'string' ? input.passphrase : '';
    const selectionId = typeof input.selectionId === 'string' ? input.selectionId.trim() : '';
    const applyConfig = input.applyConfig !== false;

    if (!passphrase) {
      return {
        ok: false,
        code: 'WRONG_PASSPHRASE_OR_TAMPERED',
        error: 'Passphrase is required to decrypt backup vault.',
      };
    }

    let filePath = selectionId ? inspectedSelections.get(selectionId) : undefined;
    if (!filePath) {
      const parent = deps.getSafeDialogParentWindow();
      const openOpts: Electron.OpenDialogOptions = {
        title: uiText(deps.currentUiLocale(), 'dialog.importVault.title'),
        filters: [
          { name: 'AutoCodeFlow Vault', extensions: ['acfvault'] },
          { name: 'JSON', extensions: ['json'] },
        ],
        properties: ['openFile'],
      };
      const dialogResult = parent
        ? await dialog.showOpenDialog(parent, openOpts)
        : await dialog.showOpenDialog(openOpts);

      if (dialogResult.canceled || dialogResult.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      filePath = dialogResult.filePaths[0];
    }

    try {
      const restored = readBackupVaultFile(filePath, passphrase);
      let configApplied = false;
      let reloadError: string | undefined;
      let restartDeferred: boolean | undefined;

      if (applyConfig && isPlainRecord(restored.config)) {
        const applied = await deps.applyImportedConfig(restored.config);
        if (!applied.ok) {
          return {
            ok: false,
            code: 'CONFIG_REJECTED',
            error: applied.error ?? 'Imported backup config was rejected by write policy.',
          };
        }
        configApplied = true;
        reloadError = applied.reloadError;
        restartDeferred = applied.restartDeferred;
      }

      if (selectionId) inspectedSelections.delete(selectionId);
      const fileName = path.basename(filePath);
      deps.log.info(`vault: imported ${fileName} (configApplied=${configApplied})`);
      return {
        ok: true,
        fileName,
        configApplied,
        ...(reloadError ? { reloadError } : {}),
        ...(restartDeferred ? { restartDeferred } : {}),
        ...(restored.localState ? { localState: restored.localState } : {}),
        ...(restored.entries ? { entries: restored.entries } : {}),
        ...(restored.metadata ? { metadata: restored.metadata } : {}),
      };
    } catch (err: unknown) {
      const out = vaultErrorResult(err, 'Failed to import backup vault.');
      deps.log.warn(`vault: import failed (${out.code})`);
      return out;
    }
  });
}
