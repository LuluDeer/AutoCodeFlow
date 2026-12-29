/**
 * R16 净室借鉴：本地凭据保险库的纯函数 / 真文件系统自检。
 *
 * 断言分级：
 *   · A–H 是**第 2 级（单测/内存替身 + 真临时文件系统）**：真落盘、真 JSONL 审计、
 *     真状态机分支，但 safeStorage 用内存替身（裸 Node 无 Electron 密钥环），
 *     **不冒充 OS 密钥环就绪**，也不覆盖真 Electron 窗口与真网络出口；
 *   · I 是**静态护栏**：只证明源码里没有第二套明文面/localStorage 旁路。
 *
 * Run via: npm run test:main（check-desktop-selftests-wired 守卫会核对接线）。
 */
import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { setSafeStorageLoader, type SafeStorageLike } from "../token-crypto";
import { AUDIT_RECORD_KEYS, FileAuditLog } from "./audit";
import {
  CREDENTIAL_VAULT_CHANNELS,
  createCredentialVaultService,
  registerCredentialVaultIpc,
  type CredentialVaultIpcRegistrar,
} from "./ipc";
import { CredentialVaultService } from "./service";
import { SinkRegistry } from "./sinks";
import { CredentialStore } from "./store";
import { VaultError, type AuditEntryInput, type AuditReceipt, type AuditReceiptPort } from "./types";

// 裸 Node 没有 Electron：electron-log 的文件 transport 会去读 app.getPath 而报错，
// 与 token-crypto.selftest 同款处理——把日志路由到 console 且静音。
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require("electron-log") as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => "/tmp/acf-selftest-unused.log";
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}

const SECRET = "sk-local-only-demo-secret";
const ORIGIN = "https://api.example.com";

/** 内存 safeStorage 替身：可逆换位，明确不是真 OS 密钥环。 */
function fakeSafeStorage(): SafeStorageLike {
  const KEY = 0x5a;
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(Buffer.from(plain, "utf8").map((b) => b ^ KEY)),
    decryptString: (buf: Buffer) => Buffer.from(Buffer.from(buf).map((b) => b ^ KEY)).toString("utf8"),
  };
}

function tempDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `acf-credvault-${tag}-`));
}

function expectCode(fn: () => unknown, code: string, label: string): void {
  assert.throws(fn, (err: unknown) => err instanceof VaultError && err.code === code, label);
}

interface RecordedDelivery {
  secret: string;
  ctx: { useId: string; requestId: string; origin: string; actor: string; sessionId: string };
}

function registeredSink(deliveries: RecordedDelivery[], id = "demo-sink"): {
  id: string;
  origin: string;
  label: string;
  deliver: (secret: string, ctx: RecordedDelivery["ctx"]) => void;
} {
  return {
    id,
    origin: ORIGIN,
    label: "演示端点",
    deliver: (secret, ctx) => {
      deliveries.push({ secret, ctx });
    },
  };
}

interface Harness {
  dir: string;
  store: CredentialStore;
  audit: FileAuditLog;
  sinks: SinkRegistry;
  service: CredentialVaultService;
  deliveries: RecordedDelivery[];
}

function harness(tag: string): Harness {
  const dir = tempDir(tag);
  const store = new CredentialStore(dir);
  const audit = new FileAuditLog(path.join(dir, "audit.jsonl"));
  const sinks = new SinkRegistry();
  const deliveries: RecordedDelivery[] = [];
  sinks.declare(registeredSink(deliveries));
  const service = new CredentialVaultService({ store, audit, sinks });
  return { dir, store, audit, sinks, service, deliveries };
}

function spanningAudit(real: AuditReceiptPort, failOn: AuditEntryInput["phase"]): AuditReceiptPort {
  return {
    append(entry: AuditEntryInput): AuditReceipt {
      if (entry.phase === failOn) throw new Error("audit backend down");
      return real.append(entry);
    },
  };
}

function readAudit(h: Harness): Array<Record<string, unknown>> {
  return h.audit.readAll();
}

function assertNoSecret(text: string, label: string): void {
  assert.equal(text.includes(SECRET), false, `${label} 不得出现明文凭据`);
}

// ── A. 密文库：信封落盘 + 加密不可用 fail-closed ────────────────────────────
function assertStore(): void {
  setSafeStorageLoader(fakeSafeStorage);
  const dir = tempDir("store");
  const store = new CredentialStore(dir);
  store.put("api:demo", SECRET, "演示凭据");
  assert.equal(store.get("api:demo"), SECRET, "A1 加密往返");
  const raw = fs.readFileSync(path.join(dir, "vault.json"), "utf8");
  assertNoSecret(raw, "A2 vault.json");
  assert.ok(raw.includes("enc:ss:"), "A3 只允许 safeStorage 信封落盘");
  const restarted = new CredentialStore(dir);
  assert.equal(restarted.get("api:demo"), SECRET, "A4 进程重启后可解密");
  assert.deepEqual(
    restarted.list().map((c) => c.ref),
    ["api:demo"],
    "A5 读面只有 ref 元数据",
  );

  setSafeStorageLoader(() => null);
  const dir2 = tempDir("nokey");
  const store2 = new CredentialStore(dir2);
  expectCode(() => store2.put("api:other", SECRET), "encryption_unavailable", "A6 无密钥环拒绝落盘");
  assert.equal(fs.existsSync(path.join(dir2, "vault.json")), false, "A7 拒绝时不得产生明文文件");
  setSafeStorageLoader(fakeSafeStorage);
}

// ── B. 协议正路：claim → … → settle，读面/审计无明文，审计字段白名单 ────────
async function assertHappyPath(): Promise<void> {
  const h = harness("happy");
  h.store.put("api:demo", SECRET);
  const begun = h.service.beginUse({
    requestId: "req-happy",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-happy",
  });
  assert.equal(begun.state, "claimed", "B1 beginUse");
  assert.equal(JSON.stringify(begun).includes(SECRET), false, "B2 读面不含明文");
  assert.equal("secret" in (begun as unknown as Record<string, unknown>), false, "B3 读面没有 secret 字段");

  assert.equal(h.service.prepare(begun.useId).state, "prepared", "B4 prepare");
  assert.equal(h.service.recordPreAudit(begun.useId).state, "pre_audited", "B5 前置审计");
  assert.equal(h.service.prepareSubmission(begun.useId).state, "submission_prepared", "B6 prepareSubmission");
  assert.equal(h.service.claimSubmission(begun.useId).state, "submission_claimed", "B7 claimSubmission");
  const delivered = await h.service.deliver(begun.useId);
  assert.equal(delivered.state, "submitted", "B8 deliver");
  assert.equal(h.deliveries.length, 1, "B9 固定 sink 收到一次交付");
  assert.equal(h.deliveries[0].secret, SECRET, "B10 只有 sink 拿到明文");
  assert.equal(h.deliveries[0].ctx.origin, ORIGIN, "B11 交付上下文带精确 origin");
  assert.equal(h.service.cleanup(begun.useId).state, "submitted", "B12 cleanup 不改终态前状态");
  assert.equal(h.service.appendOutcome(begun.useId, { eventId: "evt-1", outcome: "ok" }).outcome, "ok", "B13 结果记录");
  const settled = h.service.settle(begun.useId);
  assert.equal(settled.state, "settled_ok", "B14 settle");

  const lines = readAudit(h);
  assert.deepEqual(
    lines.map((l) => l.phase),
    ["pre_audit", "delivery", "outcome", "settled"],
    "B15 审计顺序与阶段",
  );
  for (const line of lines) {
    for (const key of Object.keys(line)) {
      assert.ok(
        (AUDIT_RECORD_KEYS as readonly string[]).includes(key),
        `B16 审计字段白名单不接受 ${key}`,
      );
    }
  }
  assertNoSecret(JSON.stringify(lines), "B17 审计文件");
  assertNoSecret(JSON.stringify(h.service.listUses()), "B18 使用读面");
  assert.equal(h.service.status().activeUses, 0, "B19 终态后无活跃使用");
}

// ── C. 幂等与冲突 ─────────────────────────────────────────────────────────
function assertIdempotency(): void {
  const h = harness("idem");
  h.store.put("api:demo", SECRET);
  const first = h.service.beginUse({
    requestId: "req-idem",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-idem",
  });
  const again = h.service.beginUse({
    requestId: "req-idem",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-idem",
  });
  assert.equal(again.useId, first.useId, "C1 相同 requestId 重放返回同一使用");
  expectCode(
    () =>
      h.service.beginUse({
        requestId: "req-idem",
        credentialRef: "api:other",
        sinkId: "demo-sink",
        actor: "user:1",
        sessionId: "sess-idem",
      }),
    "request_conflict",
    "C2 同 requestId 异内容拒绝",
  );
}

async function assertOutcomeIdempotency(): Promise<void> {
  const h = harness("idem-outcome");
  h.store.put("api:demo", SECRET);
  const use = h.service.beginUse({
    requestId: "req-oc",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-oc",
  });
  h.service.prepare(use.useId);
  h.service.recordPreAudit(use.useId);
  h.service.prepareSubmission(use.useId);
  h.service.claimSubmission(use.useId);
  await h.service.deliver(use.useId);
  const before = readAudit(h).length;
  h.service.appendOutcome(use.useId, { eventId: "evt-dup", outcome: "ok" });
  const afterFirst = readAudit(h).length;
  h.service.appendOutcome(use.useId, { eventId: "evt-dup", outcome: "failed" });
  assert.equal(readAudit(h).length, afterFirst, "C3 同 eventId 不重复写审计");
  assert.equal(afterFirst, before + 1, "C4 首次 outcome 写一行");
  const settled = h.service.settle(use.useId);
  assert.equal(settled.state, "settled_ok", "C5 幂等 outcome 不改变结果");
}

// ── D. 固定能力壁 ─────────────────────────────────────────────────────────
function assertCapabilityWall(): void {
  const sinks = new SinkRegistry();
  expectCode(
    () => sinks.declare({ id: "bad", origin: "https://api.example.com/v1", label: "x", deliver: () => undefined }),
    "sink_invalid_origin",
    "D1 origin 必须精确（不允许路径）",
  );
  expectCode(
    () => sinks.declare({ id: "bad2", origin: "ftp://api.example.com", label: "x", deliver: () => undefined }),
    "sink_invalid_origin",
    "D2 只允许 http/https",
  );
  sinks.declare({ id: "ok-sink", origin: ORIGIN, label: "ok", deliver: () => undefined });
  expectCode(
    () => sinks.declare({ id: "ok-sink", origin: ORIGIN, label: "dup", deliver: () => undefined }),
    "sink_duplicate",
    "D3 重复 sink id 拒绝",
  );
  const h = harness("wall");
  h.store.put("api:demo", SECRET);
  expectCode(
    () =>
      h.service.beginUse({
        requestId: "req-wall",
        credentialRef: "api:demo",
        sinkId: "unknown-sink",
        actor: "user:1",
        sessionId: "sess-wall",
      }),
    "sink_not_declared",
    "D4 未声明 sink 拒绝",
  );
  expectCode(
    () =>
      h.service.beginUse({
        requestId: "req-wall2",
        credentialRef: "api:missing",
        sinkId: "demo-sink",
        actor: "user:1",
        sessionId: "sess-wall",
      }),
    "credential_missing",
    "D5 缺失凭据拒绝",
  );
}

// ── E. 三类撤销信号 + 晚到结果不复活 ──────────────────────────────────────
async function assertRevocation(): Promise<void> {
  const h = harness("revoke");
  h.store.put("api:demo", SECRET);

  const stopped = h.service.beginUse({
    requestId: "req-stop",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-r",
  });
  h.service.prepare(stopped.useId);
  assert.equal(h.service.cancel(stopped.useId, "stop").state, "revoked", "E1 stop 撤销");
  expectCode(() => h.service.prepare(stopped.useId), "revoked", "E2 撤销后 prepare 拒绝");
  assert.equal(h.deliveries.length, 0, "E3 撤销后 0 次交付");

  const approved = h.service.beginUse({
    requestId: "req-appr",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-r",
  });
  h.service.prepare(approved.useId);
  h.service.revokeByRequest("req-appr", "approval_revoked");
  assert.equal(h.service.getView(approved.useId).state, "revoked", "E4 审批撤销");
  assert.equal(h.deliveries.length, 0, "E5 审批撤销后 0 次交付");

  const epochUse = h.service.beginUse({
    requestId: "req-epoch",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-r",
  });
  h.service.bumpLocalEpoch();
  assert.equal(h.service.getView(epochUse.useId).state, "revoked", "E6 epoch 递增撤销旧使用");
  assert.equal(h.service.getView(epochUse.useId).revokedReason, "local_epoch", "E7 撤销原因可读");

  const late = h.service.beginUse({
    requestId: "req-late",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-r",
  });
  h.service.prepare(late.useId);
  h.service.recordPreAudit(late.useId);
  h.service.prepareSubmission(late.useId);
  h.service.claimSubmission(late.useId);
  h.service.cancel(late.useId, "stop");
  const afterLate = h.service.appendOutcome(late.useId, { eventId: "evt-late", outcome: "ok" });
  assert.equal(afterLate.state, "revoked", "E8 晚到成功不复活资格");
  assert.equal(h.deliveries.length, 0, "E9 撤销后未提交");

  // 已结算终态不被撤销改写
  const done = h.service.beginUse({
    requestId: "req-done",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-done",
  });
  h.service.prepare(done.useId);
  h.service.recordPreAudit(done.useId);
  h.service.prepareSubmission(done.useId);
  h.service.claimSubmission(done.useId);
  await h.service.deliver(done.useId);
  h.service.appendOutcome(done.useId, { eventId: "evt-done", outcome: "ok" });
  h.service.settle(done.useId);
  assert.equal(h.service.revokeSession("sess-done"), 0, "E10 终态不参与撤销");
  assert.equal(h.service.getView(done.useId).state, "settled_ok", "E11 已结算状态守恒");
}

// ── F. 审计失败的保守语义 ────────────────────────────────────────────────
async function assertAuditFailures(): Promise<void> {
  const blocked = harness("audit-pre");
  blocked.store.put("api:demo", SECRET);
  const blockedService = new CredentialVaultService({
    store: blocked.store,
    sinks: blocked.sinks,
    audit: { append: () => { throw new Error("audit down"); } },
  });
  const bUse = blockedService.beginUse({
    requestId: "req-pre",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-pre",
  });
  blockedService.prepare(bUse.useId);
  expectCode(() => blockedService.recordPreAudit(bUse.useId), "audit_unavailable", "F1 前置审计失败阻断");
  assert.equal(blockedService.getView(bUse.useId).state, "blocked", "F2 前置失败落 blocked");
  expectCode(() => blockedService.prepareSubmission(bUse.useId), "use_not_active", "F3 blocked 不再推进");
  assert.equal(blocked.deliveries.length, 0, "F4 blocked 后 0 次交付");

  const post = harness("audit-post");
  post.store.put("api:demo", SECRET);
  const postService = new CredentialVaultService({
    store: post.store,
    sinks: post.sinks,
    audit: spanningAudit(new FileAuditLog(path.join(post.dir, "audit.jsonl")), "delivery"),
  });
  const pUse = postService.beginUse({
    requestId: "req-post",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-post",
  });
  postService.prepare(pUse.useId);
  postService.recordPreAudit(pUse.useId);
  postService.prepareSubmission(pUse.useId);
  postService.claimSubmission(pUse.useId);
  await assert.rejects(() => postService.deliver(pUse.useId), /audit_unavailable|audit backend/);
  assert.equal(postService.getView(pUse.useId).state, "uncertain", "F5 后置审计失败落 uncertain");
  assert.equal(post.deliveries.length, 1, "F6 后置审计失败前明文已交付（可能已生效）");

  const outcomeFail = harness("audit-outcome");
  outcomeFail.store.put("api:demo", SECRET);
  const outcomeService = new CredentialVaultService({
    store: outcomeFail.store,
    sinks: outcomeFail.sinks,
    audit: spanningAudit(new FileAuditLog(path.join(outcomeFail.dir, "audit.jsonl")), "outcome"),
  });
  const oUse = outcomeService.beginUse({
    requestId: "req-oc-fail",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-ocf",
  });
  outcomeService.prepare(oUse.useId);
  outcomeService.recordPreAudit(oUse.useId);
  outcomeService.prepareSubmission(oUse.useId);
  outcomeService.claimSubmission(oUse.useId);
  await outcomeService.deliver(oUse.useId);
  expectCode(
    () => outcomeService.appendOutcome(oUse.useId, { eventId: "evt-x", outcome: "ok" }),
    "audit_unavailable",
    "F7 结果审计失败",
  );
  assert.equal(outcomeService.getView(oUse.useId).state, "uncertain", "F8 结果审计失败落 uncertain");
  const settled = outcomeService.settle(oUse.useId);
  assert.equal(settled.state, "uncertain", "F9 uncertain 不被结算改写");
}

// ── G. sink 抛错 → uncertain ──────────────────────────────────────────────
async function assertSinkFailure(): Promise<void> {
  const dir = tempDir("sink-fail");
  const store = new CredentialStore(dir);
  const audit = new FileAuditLog(path.join(dir, "audit.jsonl"));
  const sinks = new SinkRegistry();
  sinks.declare({
    id: "boom-sink",
    origin: ORIGIN,
    label: "boom",
    deliver: () => {
      throw new Error("network down");
    },
  });
  const service = new CredentialVaultService({ store, audit, sinks });
  store.put("api:demo", SECRET);
  const use = service.beginUse({
    requestId: "req-boom",
    credentialRef: "api:demo",
    sinkId: "boom-sink",
    actor: "user:1",
    sessionId: "sess-boom",
  });
  service.prepare(use.useId);
  service.recordPreAudit(use.useId);
  service.prepareSubmission(use.useId);
  service.claimSubmission(use.useId);
  await assert.rejects(() => service.deliver(use.useId), /delivery_uncertain|delivery_failed|network down/);
  assert.equal(service.getView(use.useId).state, "uncertain", "G1 sink 抛错落 uncertain");
  assert.equal(service.getView(use.useId).uncertainReason, "delivery_failed", "G2 不确定原因可读");
}

// ── H. 窄 IPC 面：信封、字段白名单、无明文 ─────────────────────────────────
async function assertIpcSurface(): Promise<void> {
  const h = harness("ipc");
  h.store.put("api:demo", SECRET);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const registrar: CredentialVaultIpcRegistrar = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
  };
  registerCredentialVaultIpc(registrar, { service: h.service });
  assert.equal(handlers.size, Object.keys(CREDENTIAL_VAULT_CHANNELS).length, "H1 通道全部注册");

  const status = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.status)!({})) as { ok: boolean; data: { credentials: number } };
  assert.equal(status.ok, true, "H2 status 信封");
  assert.equal(status.data.credentials, 1, "H3 status 计数");

  const bad = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useBegin)!({}, {
    requestId: "req-ipc-bad",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-ipc",
    extra: "nope",
  })) as { ok: boolean; code: string };
  assert.equal(bad.ok, false, "H4 夹带未声明字段拒绝");
  assert.equal(bad.code, "invalid_request", "H5 拒绝码");

  const begun = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useBegin)!({}, {
    requestId: "req-ipc",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:1",
    sessionId: "sess-ipc",
  })) as { ok: true; data: { useId: string } };
  assert.equal(begun.ok, true, "H6 begin 信封");
  const useId = begun.data.useId;

  const prepared = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.usePrepare)!({}, useId)) as {
    ok: true;
    data: { state: string };
  };
  assert.equal(prepared.data.state, "submission_prepared", "H7 prepare 链");
  const submitted = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useSubmit)!({}, useId)) as {
    ok: true;
    data: { state: string };
  };
  assert.equal(submitted.data.state, "submitted", "H8 submit 链");
  assert.equal(h.deliveries.length, 1, "H9 IPC 提交触发固定 sink");

  const outcome = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useOutcome)!({}, {
    useId,
    eventId: "evt-ipc",
    outcome: "ok",
  })) as { ok: true; data: { outcome: string } };
  assert.equal(outcome.data.outcome, "ok", "H10 outcome 信封");
  const settled = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useSettle)!({}, useId)) as {
    ok: true;
    data: { state: string };
  };
  assert.equal(settled.data.state, "settled_ok", "H11 settle 信封");

  // ── 只读使用列表（有界 / 最新在前 / 白名单入参零查询）──────────────────
  const listed = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useList)!({}, {})) as {
    ok: true;
    data: { uses: Array<{ useId: string; state: string }>; total: number; truncated: boolean };
  };
  assert.equal(listed.ok, true, "H18 use-list 信封");
  assert.equal(listed.data.total, 1, "H19 use-list 总数");
  assert.equal(listed.data.uses.length, 1, "H20 use-list 条数");
  assert.equal(listed.data.uses[0].useId, useId, "H21 use-list 命中已结算使用");
  assert.equal(listed.data.uses[0].state, "settled_ok", "H22 use-list 状态");
  assert.equal(listed.data.truncated, false, "H23 未截断");

  h.service.beginUse({
    requestId: "req-ipc-2",
    credentialRef: "api:demo",
    sinkId: "demo-sink",
    actor: "user:2",
    sessionId: "sess-ipc-2",
  });
  const limited = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useList)!({}, { limit: 1 })) as {
    ok: true;
    data: { uses: Array<{ requestId: string }>; total: number; truncated: boolean };
  };
  assert.equal(limited.ok, true, "H24 limit 信封");
  assert.equal(limited.data.uses.length, 1, "H25 limit 生效");
  assert.equal(limited.data.truncated, true, "H26 截断标记");
  assert.equal(limited.data.total, 2, "H27 total 是全量");
  assert.equal(limited.data.uses[0].requestId, "req-ipc-2", "H28 最新在前");

  const scoped = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useList)!({}, { sessionId: "sess-ipc" })) as {
    ok: true;
    data: { uses: Array<{ sessionId: string }>; total: number };
  };
  assert.equal(scoped.data.total, 1, "H29 sessionId 过滤");
  assert.equal(scoped.data.uses[0].sessionId, "sess-ipc", "H30 过滤命中");

  for (const badInput of [{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { limit: "1" }, { sessionId: "../bad" }, { extra: 1 }, 123]) {
    const rejected = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useList)!({}, badInput)) as {
      ok: boolean;
      code: string;
    };
    assert.equal(rejected.ok, false, "H31 非法入参拒绝");
    assert.equal(rejected.code, "invalid_request", "H32 非法入参码");
  }

  const missing = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useStatus)!({}, 123)) as {
    ok: boolean;
    code: string;
  };
  assert.equal(missing.ok, false, "H12 非法 useId 拒绝");
  assert.equal(missing.code, "invalid_request", "H13 非法 useId 码");

  const notFound = (await handlers.get(CREDENTIAL_VAULT_CHANNELS.useCancel)!({}, "use_missing")) as {
    ok: boolean;
    code: string;
  };
  assert.equal(notFound.ok, false, "H14 未知使用拒绝");
  assert.equal(notFound.code, "use_not_found", "H15 未知使用码");

  const surface = JSON.stringify([status, bad, begun, prepared, submitted, outcome, settled, listed, limited, scoped, missing, notFound]);
  assertNoSecret(surface, "H16 IPC 信封");
  assert.equal(surface.includes("secret"), false, "H17 信封不暴露 secret 字段");
}

// ── I. 静态护栏：preload 窄暴露面 + 无 localStorage 旁路 ──────────────────
function assertStaticGuards(): void {
  const preload = fs.readFileSync(path.join(__dirname, "../../src/preload/index.ts"), "utf8");
  assert.ok(
    preload.includes("exposeInMainWorld('acfCredentialVault'"),
    "I1 preload 必须暴露 acfCredentialVault 窄接口",
  );
  for (const channel of Object.values(CREDENTIAL_VAULT_CHANNELS)) {
    assert.ok(preload.includes(channel), `I2 preload 必须接线通道 ${channel}`);
  }
  assert.equal(preload.includes("acfCredentialVault: {\n      getSecret"), false, "I3 preload 不得暴露取明文接口");
  const moduleFiles = ["types.ts", "audit.ts", "store.ts", "sinks.ts", "service.ts", "ipc.ts"];
  for (const file of moduleFiles) {
    const src = fs.readFileSync(path.join(__dirname, "../../src/main/credential-vault", file), "utf8");
    assert.equal(/localStorage/.test(src), false, `I4 ${file} 不得使用 localStorage`);
  }
}

async function main(): Promise<void> {
  setSafeStorageLoader(fakeSafeStorage);
  const fresh = createCredentialVaultService(tempDir("factory"));
  assert.equal(fresh.status().credentials, 0, "Z1 工厂构造空库");
  assert.equal(fresh.status().sinks, 0, "Z2 未声明 sink 时清单为空");
  assertStore();
  await assertHappyPath();
  assertIdempotency();
  await assertOutcomeIdempotency();
  assertCapabilityWall();
  await assertRevocation();
  await assertAuditFailures();
  await assertSinkFailure();
  await assertIpcSurface();
  assertStaticGuards();
  setSafeStorageLoader(null);
  console.log(
    "[selftest] credential-vault: OK (A 信封/fail-closed · B 协议正路 · C 幂等 · D 能力壁 · E 三类撤销 · F 审计失败保守语义 · G sink 失败 · H 窄 IPC · I 静态护栏)",
  );
}

main().catch((err) => {
  setSafeStorageLoader(null);
  console.error("credential-vault.selftest FAILED:", err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
