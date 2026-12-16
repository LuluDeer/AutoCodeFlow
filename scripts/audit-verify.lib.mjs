#!/usr/bin/env node
// SEC-10 selftest 共享实现：audit-verify.mjs 的纯函数判据矩阵。
// （lib 与 CLI 分离，纯函数 import 零 DB 依赖。）
import {
  checkGuardPresent,
  checkMutationDenied,
  checkSequenceIntegrity,
  buildWindowReport,
  checkInterventionAudit,
  parseSchemaOption,
  validateSchemaName,
  interventionVerdict,
  INTERVENTION_AUDIT_ACTION,
  ESCALATION_DISPOSITION_AUDIT_ACTION,
} from "./audit-verify.mjs";

export function auditVerifySelftest() {
  let failures = 0;
  const assert = (name, cond) => {
    if (cond) console.log(`  ✔ ${name}`);
    else {
      failures++;
      console.error(`  ✘ ${name}`);
    }
  };

  // ── checkGuardPresent ────────────────────────────────────────────────
  const gp1 = checkGuardPresent([
    { tgname: "other", tgenabled: "O" },
    { tgname: "trg_audit_logs_append_only", tgenabled: "O" },
  ]);
  assert("guard-present：触发器存在且启用 → ok", gp1.ok === true);

  const gp2 = checkGuardPresent([{ tgname: "other", tgenabled: "O" }]);
  assert("guard-present：触发器缺失 → 拦截", gp2.ok === false);

  const gp3 = checkGuardPresent([
    { tgname: "trg_audit_logs_append_only", tgenabled: "D" },
  ]);
  assert("guard-present：触发器被禁用（tgenabled=D）→ 拦截", gp3.ok === false);

  // ── checkMutationDenied ──────────────────────────────────────────────
  const md1 = checkMutationDenied({
    attempted: true,
    rejected: true,
    error: 'audit_logs is append-only: UPDATE denied',
  });
  assert("mutation-denied：UPDATE 被触发器拒绝（指纹匹配）→ ok", md1.ok === true);

  const md2 = checkMutationDenied({
    attempted: true,
    rejected: true,
    error: 'audit_logs is append-only: DELETE denied (use retention cleanup job)',
  });
  assert("mutation-denied：DELETE 被拒绝同样通过", md2.ok === true);

  const md3 = checkMutationDenied({ attempted: true, rejected: false, error: null });
  assert("mutation-denied：写试未被拒绝（纵深失效）→ 拦截", md3.ok === false);

  const md4 = checkMutationDenied({ attempted: false, rejected: false, error: null });
  assert("mutation-denied：未执行写试 → 拦截（结果不可信）", md4.ok === false);

  const md5 = checkMutationDenied({
    attempted: true,
    rejected: true,
    error: "some other constraint violation",
  });
  assert("mutation-denied：拒绝但错误指纹不符 → 拦截", md5.ok === false);

  // ── checkSequenceIntegrity ───────────────────────────────────────────
  const si1 = checkSequenceIntegrity([
    { id: 1, createdAt: "2026-09-01T00:00:00Z" },
    { id: 2, createdAt: "2026-09-02T00:00:00Z" },
    { id: 5, createdAt: "2026-09-03T00:00:00Z" }, // id 空洞合法
  ]);
  assert("sequence：id 单调 + createdAt 单调（含 id 空洞）→ ok", si1.ok && si1.checked === 3);

  const si2 = checkSequenceIntegrity([
    { id: 1, createdAt: "2026-09-03T00:00:00Z" },
    { id: 2, createdAt: "2026-09-02T00:00:00Z" }, // 时间倒挂 = 篡改嫌疑
  ]);
  assert("sequence：createdAt 相对 id 序倒挂 → 拦截（violations=1）", !si2.ok && si2.violations === 1);

  const si3 = checkSequenceIntegrity([
    { id: 1, createdAt: 1000 },
    { id: 2, createdAt: 1000 }, // 同毫秒批量写入合法
  ]);
  assert("sequence：同毫秒相等不算违例", si3.ok);

  // ── buildWindowReport ────────────────────────────────────────────────
  const DAY = 86_400_000;
  const rows = [
    { createdAt: new Date(Date.now() - 1 * DAY).toISOString() },
    { createdAt: new Date(Date.now() - 3 * DAY).toISOString() },
    { createdAt: new Date(Date.now() - 30 * DAY).toISOString() },
  ];
  const wr = buildWindowReport(rows, 7 * DAY);
  assert("window：7 天窗内 2 行、总 3 行", wr.rowsInWindow === 2 && wr.totalRows === 3);
  assert("window：密度估算为整数（行/天）", Number.isInteger(wr.densityPerDay));

  // ── checkInterventionAudit ───────────────────────────────────────────
  const ivRow = (id, action, disposition = false, overrides = {}) => ({
    id,
    userId: 7,
    action: disposition ? ESCALATION_DISPOSITION_AUDIT_ACTION : INTERVENTION_AUDIT_ACTION,
    detail: { action, actor: { userId: 7 }, before: "running", after: "blocked", ...overrides },
    createdAt: new Date(2026, 11, 15, 10, id, 0).toISOString(),
  });

  const full = [
    ivRow(1, "pause"),
    ivRow(2, "resume"),
    ivRow(3, "cancel"),
    ivRow(4, "retry"),
    ivRow(5, "reassign"),
    ivRow(6, "takeover"),
    ivRow(7, "takeover", true),
    ivRow(8, "cancel", true),
    ivRow(9, "resume", true),
  ];
  const iv1 = checkInterventionAudit(full);
  assert("intervention：六动作 + 三处置齐全、actor/before/after 正确 → ok", iv1.ok === true);
  assert("intervention：六动作集合完整", iv1.interventionActions.length === 6);
  assert("intervention：三处置集合完整", iv1.dispositionActions.length === 3);

  const partial = [ivRow(1, "pause"), ivRow(2, "takeover", true)];
  const iv2 = checkInterventionAudit(partial);
  assert("intervention：缺 retry/reassign/resume/cancel 等 → 拦截", iv2.ok === false);
  assert("intervention：missingIntervention 含 retry / reassign",
    iv2.missingIntervention.includes("retry") && iv2.missingIntervention.includes("reassign"));

  const badBefore = [ivRow(1, "pause", false, { before: null })];
  const iv3 = checkInterventionAudit(badBefore);
  assert("intervention：缺 detail.before → 拦截（issues 非空）", iv3.ok === false && iv3.issues.length > 0);

  const mismatch = [ivRow(1, "pause", false, { actor: { userId: 99 } })];
  const iv4 = checkInterventionAudit(mismatch);
  assert("intervention：actor.userId 与行 userId 不一致 → 拦截", iv4.ok === false && iv4.issues.length > 0);

  const iv5 = checkInterventionAudit([]);
  assert("intervention：空行集 → totalRows=0（main 侧按 skip 处理）", iv5.totalRows === 0);

  // ── schema 选项解析与白名单校验 ─────────────────────────────────────
  assert("schema：`--schema <name>` 形态取到值", parseSchemaOption(["--schema", "iv_audit_x"]) === "iv_audit_x");
  assert("schema：`--schema=<name>` 形态取到值", parseSchemaOption(["--schema=iv_audit_y"]) === "iv_audit_y");
  assert("schema：缺省 → null（公共表）", parseSchemaOption([]) === null);
  assert("schema：合法标识符放行", validateSchemaName("iv_audit_x").ok === true);
  assert("schema：null → 不切 schema", validateSchemaName(null).schema === null);
  assert("schema：注入式名字被拦", validateSchemaName("iv_audit; DROP SCHEMA x").ok === false);

  // ── interventionVerdict：空集口径（skip vs require-audit）─────────────
  const vSkip = interventionVerdict({ totalRows: 0 }, { requireAudit: false });
  assert("verdict：空集默认 skip（不红）", vSkip.fail === false && vSkip.skip === true);
  const vRequire = interventionVerdict({ totalRows: 0 }, { requireAudit: true });
  assert("verdict：空集 + --require-audit → 判红", vRequire.fail === true && vRequire.skip === false);
  const vOk = interventionVerdict({ totalRows: 9, ok: true }, {});
  assert("verdict：非空且 ok → 不红", vOk.fail === false);
  const vBad = interventionVerdict({ totalRows: 3, ok: false }, {});
  assert("verdict：非空但不 ok → 判红", vBad.fail === true);

  return failures;
}
