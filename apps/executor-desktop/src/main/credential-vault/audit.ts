/**
 * R16 净室借鉴：凭据使用的**前后审计收据**（追加式 JSONL，严格白名单字段）。
 *
 * 纪律：
 *   · 只记 actor / sessionId / credentialRef / 精确 origin / requestId / useId /
 *     phase / outcome / signal —— **无自由文本**、无明文、无密文；
 *   · 写入失败向上抛（调用方据此阻断前置步骤或把后置记为 uncertain）；
 *   · 每条收据带随机 receiptId，便于对账；
 *   · 本模块零 Electron 依赖，目录/时钟可注入，selftest 用真实临时文件。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import type {
  AuditEntryInput,
  AuditOutcome,
  AuditPhase,
  AuditReceipt,
  AuditReceiptPort,
  RevocationSignal,
} from "./types";

const MAX_FIELD = 256;

const PHASES: ReadonlySet<string> = new Set<AuditPhase>([
  "pre_audit",
  "delivery",
  "outcome",
  "revoked",
  "settled",
]);

const OUTCOMES: ReadonlySet<string> = new Set<AuditOutcome>([
  "ok",
  "failed",
  "uncertain",
  "revoked",
  "blocked",
]);

const SIGNALS: ReadonlySet<string> = new Set<RevocationSignal>([
  "stop",
  "approval_revoked",
  "local_epoch",
]);

/** 控制字符/换行一律拒绝：防止一条审计被拆成两行或注入 JSON 结构。 */
function safeField(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_FIELD) {
    throw new Error(`audit field invalid: ${name}`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`audit field has control chars: ${name}`);
  }
  return value;
}

export interface FileAuditLogOptions {
  now?: () => number;
  newReceiptId?: () => string;
}

/**
 * 文件名由调用方给出（通常 <vault dir>/audit.jsonl）。
 * 每次 append 用 O_APPEND 打开 → 进程内多实例也不会互相覆盖已有行。
 */
export class FileAuditLog implements AuditReceiptPort {
  private readonly now: () => number;
  private readonly newReceiptId: () => string;

  constructor(
    private readonly file: string,
    opts: FileAuditLogOptions = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.newReceiptId = opts.newReceiptId ?? (() => `rcpt_${randomBytes(8).toString("hex")}`);
  }

  append(input: AuditEntryInput): AuditReceipt {
    if (!PHASES.has(input.phase)) throw new Error(`audit phase invalid: ${String(input.phase)}`);
    const record: Record<string, string | number> = {
      receiptId: this.newReceiptId(),
      at: this.now(),
      phase: input.phase,
      actor: safeField(input.actor, "actor"),
      sessionId: safeField(input.sessionId, "sessionId"),
      credentialRef: safeField(input.credentialRef, "credentialRef"),
      origin: safeField(input.origin, "origin"),
      requestId: safeField(input.requestId, "requestId"),
      useId: safeField(input.useId, "useId"),
    };
    if (input.outcome !== undefined) {
      if (!OUTCOMES.has(input.outcome)) throw new Error("audit outcome invalid");
      record.outcome = input.outcome;
    }
    if (input.signal !== undefined) {
      if (!SIGNALS.has(input.signal)) throw new Error("audit signal invalid");
      record.signal = input.signal;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const fd = fs.openSync(this.file, "a", 0o600);
    try {
      fs.writeSync(fd, `${JSON.stringify(record)}\n`, null, "utf8");
    } finally {
      fs.closeSync(fd);
    }
    return { receiptId: record.receiptId as string };
  }

  /** 只读列出全部收据（测试/诊断用）。 */
  readAll(): Array<Record<string, unknown>> {
    if (!fs.existsSync(this.file)) return [];
    const text = fs.readFileSync(this.file, "utf8");
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

/** 允许出现在审计行里的键（白名单断言：selftest 静态核对）。 */
export const AUDIT_RECORD_KEYS = [
  "receiptId",
  "at",
  "phase",
  "actor",
  "sessionId",
  "credentialRef",
  "origin",
  "requestId",
  "useId",
  "outcome",
  "signal",
] as const;
