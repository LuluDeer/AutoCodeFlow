/**
 * R16 净室借鉴：凭据保险库的**窄 IPC 面**（沿用既有 guarded ipcMain，单一注册入口）。
 *
 * renderer 只能传「引用 + 请求 id + 会话 id」，永远拿不到明文，也不能指定任意目标；
 * 明文消费只发生在主进程已声明的固定 sink 回调里。
 * 返回统一信封：{ ok:true, data } | { ok:false, code, error }（不抛到桥外）。
 */
import * as path from "node:path";
import { FileAuditLog } from "./audit";
import { CredentialVaultService, type BeginUseInput } from "./service";
import { SinkRegistry } from "./sinks";
import { CredentialStore } from "./store";
import { SAFE_ID_PATTERN, VaultError, type SubmissionOutcome } from "./types";

export const CREDENTIAL_VAULT_CHANNELS = {
  status: "credential-vault:status",
  list: "credential-vault:list",
  sinks: "credential-vault:sinks",
  useList: "credential-vault:use-list",
  useBegin: "credential-vault:use-begin",
  usePrepare: "credential-vault:use-prepare",
  useSubmit: "credential-vault:use-submit",
  useOutcome: "credential-vault:use-outcome",
  useSettle: "credential-vault:use-settle",
  useCancel: "credential-vault:use-cancel",
  useStatus: "credential-vault:use-status",
} as const;

/** 只读使用列表的返回条数上限（有界返回，避免把整段使用历史推给渲染层）。 */
export const USE_LIST_MAX = 50;

export interface VaultUseListResult {
  uses: ReturnType<CredentialVaultService["listUses"]>;
  total: number;
  truncated: boolean;
}

export interface CredentialVaultIpcRegistrar {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export type VaultIpcEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; error: string };

function fail(code: string, error: string = code): VaultIpcEnvelope<never> {
  return { ok: false, code, error };
}

async function envelope<T>(fn: () => T | Promise<T>): Promise<VaultIpcEnvelope<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof VaultError) return fail(err.code, err.message);
    return fail("internal", "credential vault failed");
  }
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw);
}

function requireKeys(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(raw)) throw new VaultError("invalid_request");
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw new VaultError("invalid_request", "unknown field");
  }
  return raw;
}

function requireId(raw: unknown, name: string): string {
  if (typeof raw !== "string" || !SAFE_ID_PATTERN.test(raw)) {
    throw new VaultError("invalid_request", `invalid ${name}`);
  }
  return raw;
}

function requireUseId(raw: unknown): string {
  return requireId(raw, "useId");
}

function parseBeginInput(raw: unknown): BeginUseInput {
  const rec = requireKeys(raw, ["requestId", "credentialRef", "sinkId", "actor", "sessionId"]);
  return {
    requestId: requireId(rec.requestId, "requestId"),
    credentialRef: requireId(rec.credentialRef, "credentialRef"),
    sinkId: requireId(rec.sinkId, "sinkId"),
    actor: requireId(rec.actor, "actor"),
    sessionId: requireId(rec.sessionId, "sessionId"),
  };
}

function parseOutcomeInput(raw: unknown): { useId: string; eventId: string; outcome: SubmissionOutcome } {
  const rec = requireKeys(raw, ["useId", "eventId", "outcome"]);
  const outcome = rec.outcome;
  if (outcome !== "ok" && outcome !== "failed") {
    throw new VaultError("invalid_request", "invalid outcome");
  }
  return {
    useId: requireUseId(rec.useId),
    eventId: requireId(rec.eventId, "eventId"),
    outcome,
  };
}

/**
 * 只读使用列表入参：缺省（无参 / 空对象）= 全部会话、上限条；显式字段走白名单校验，
 * 非法入参在调用 service 之前即抛 invalid_request（零查询）。
 */
function parseUseListQuery(raw: unknown): { sessionId?: string; limit: number } {
  if (raw === undefined || raw === null) return { limit: USE_LIST_MAX };
  const rec = requireKeys(raw, ["sessionId", "limit"]);
  let sessionId: string | undefined;
  if (rec.sessionId !== undefined) sessionId = requireId(rec.sessionId, "sessionId");
  let limit = USE_LIST_MAX;
  if (rec.limit !== undefined) {
    const value = rec.limit;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > USE_LIST_MAX) {
      throw new VaultError("invalid_request", "invalid limit");
    }
    limit = value;
  }
  return sessionId === undefined ? { limit } : { sessionId, limit };
}

/** 只读使用列表：最新在前，最多 limit 条；只回 UseView 投影（永不含明文）。 */
export function listVaultUsesForIpc(service: CredentialVaultService, raw: unknown): VaultUseListResult {
  const query = parseUseListQuery(raw);
  const all = service.listUses(query.sessionId);
  const truncated = all.length > query.limit;
  const window = truncated ? all.slice(all.length - query.limit) : all;
  return { uses: window.slice().reverse(), total: all.length, truncated };
}

export function registerCredentialVaultIpc(
  registrar: CredentialVaultIpcRegistrar,
  deps: { service: CredentialVaultService },
): void {
  const { service } = deps;
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.status, () => envelope(() => service.status()));
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.list, () => envelope(() => service.listCredentials()));
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.sinks, () => envelope(() => service.listSinks()));
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.useList, (_event, raw) =>
    envelope(() => listVaultUsesForIpc(service, raw)),
  );
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.useBegin, (_event, raw) =>
    envelope(() => service.beginUse(parseBeginInput(raw))),
  );
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.usePrepare, (_event, raw) =>
    envelope(() => {
      const useId = requireUseId(raw);
      service.prepare(useId);
      service.recordPreAudit(useId);
      return service.prepareSubmission(useId);
    }),
  );
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.useSubmit, (_event, raw) =>
    envelope(async () => {
      const useId = requireUseId(raw);
      service.claimSubmission(useId);
      const view = await service.deliver(useId);
      return service.cleanup(view.useId);
    }),
  );
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.useOutcome, (_event, raw) =>
    envelope(() => {
      const parsed = parseOutcomeInput(raw);
      return service.appendOutcome(parsed.useId, {
        eventId: parsed.eventId,
        outcome: parsed.outcome,
      });
    }),
  );
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.useSettle, (_event, raw) =>
    envelope(() => service.settle(requireUseId(raw))),
  );
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.useCancel, (_event, raw) =>
    envelope(() => service.cancel(requireUseId(raw), "stop")),
  );
  registrar.handle(CREDENTIAL_VAULT_CHANNELS.useStatus, (_event, raw) =>
    envelope(() => service.getView(requireUseId(raw))),
  );
}

/** 构造一个指向具体目录的保险库服务（目录由调用方决定，便于 selftest 用临时目录）。 */
export function createCredentialVaultService(dir: string): CredentialVaultService {
  const store = new CredentialStore(dir);
  const audit = new FileAuditLog(path.join(dir, "audit.jsonl"));
  const sinks = new SinkRegistry();
  return new CredentialVaultService({ store, audit, sinks });
}

let runtimeService: CredentialVaultService | null = null;

/**
 * 运行时依赖（惰性 require electron）：与 executor-health-ipc 同款延迟加载，
 * 让本模块在裸 Node 的 selftest 里可 import，不触发 Electron。
 */
export function createCredentialVaultRuntimeDeps(): { service: CredentialVaultService } {
  if (runtimeService) return { service: runtimeService };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const electron = require("electron") as { app?: { getPath(name: string): string } };
  if (!electron.app) throw new Error("credential vault requires Electron app");
  const dir = path.join(electron.app.getPath("userData"), "credential-vault");
  runtimeService = createCredentialVaultService(dir);
  return { service: runtimeService };
}
