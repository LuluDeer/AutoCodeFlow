/**
 * R288-A · EmployeeEvaluationService 的审计回填方法单测（假仓储/假 DataSource）。
 *
 * 验证：条件 UPDATE 幂等、approvalKey→uuid 解析、expire 批量 SQL 谓词与
 * no-op 语义；不证明真 PG 约束（见 test/*ask-approval*real-pg*）。
 */
import { EmployeeEvaluationService } from "../employee-evaluation.service";

function makeService() {
  const qb = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    execute: jest.fn(async () => ({ affected: 1 })),
  };
  const auditRepo = {
    findOne: jest.fn(),
    createQueryBuilder: jest.fn(() => qb),
  };
  const dataSource = { query: jest.fn(async () => []) };
  const svc = new EmployeeEvaluationService(
    {} as never,
    {} as never,
    {} as never,
    auditRepo as never,
    {} as never,
    dataSource as never,
  );
  return { svc, auditRepo, qb, dataSource };
}

const base = {
  employeeId: "emp-1",
  capabilityKey: "notify.send",
  args: { title: "t" },
};

describe("EmployeeEvaluationService · audit_action result_status 回填", () => {
  it("success 回填命中唯一未回填行，条件写钉住 result_status IS NULL", async () => {
    const { svc, auditRepo, qb } = makeService();
    auditRepo.findOne.mockResolvedValueOnce({ id: "7" });
    await expect(
      svc.backfillEmployeeRunAudit({
        ...base,
        resultStatus: "success",
        approvalId: "appr-uuid",
      }),
    ).resolves.toBe(true);
    expect(auditRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          employeeId: "emp-1",
          principalId: "system:schedule",
          capabilityId: "notify.send",
          resultStatus: expect.anything(),
        }),
        order: { createdAt: "DESC", id: "DESC" },
      }),
    );
    expect(qb.set).toHaveBeenCalledWith({
      resultStatus: "success",
      approvalId: "appr-uuid",
    });
    expect(qb.where).toHaveBeenCalledWith('"id" = :id', { id: "7" });
    expect(qb.andWhere).toHaveBeenCalledWith('"result_status" IS NULL');
  });

  it("重复回填 / 无审计行 ⇒ no-op，不新增行", async () => {
    const { svc, auditRepo, qb } = makeService();
    auditRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      svc.backfillEmployeeRunAudit({ ...base, resultStatus: "rejected" }),
    ).resolves.toBe(false);
    expect(qb.set).not.toHaveBeenCalled();

    qb.execute.mockResolvedValueOnce({ affected: 0 });
    auditRepo.findOne.mockResolvedValueOnce({ id: "7" });
    await expect(
      svc.backfillEmployeeRunAudit({ ...base, resultStatus: "failure" }),
    ).resolves.toBe(false);
  });

  it("approvalKey 解析成 uuid 后按 approval_id 条件写；键不存在 no-op", async () => {
    const { svc, dataSource, qb } = makeService();
    dataSource.query.mockResolvedValueOnce([{ id: "appr-uuid" }]);
    await expect(
      svc.backfillByApprovalKey("apr-s-1-abc", "rejected"),
    ).resolves.toBe(1);
    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringContaining("agent_approvals"),
      ["apr-s-1-abc"],
    );
    expect(qb.set).toHaveBeenCalledWith({ resultStatus: "rejected" });
    expect(qb.where).toHaveBeenCalledWith('"approval_id" = :approvalId', {
      approvalId: "appr-uuid",
    });

    dataSource.query.mockResolvedValueOnce([]);
    qb.set.mockClear();
    await expect(
      svc.backfillByApprovalKey("missing", "rejected"),
    ).resolves.toBe(0);
    expect(qb.set).not.toHaveBeenCalled();
  });

  it("linkEmployeeRunAuditApproval 只桥接未回填行，条件写再钉一次 NULL", async () => {
    const { svc, auditRepo, dataSource, qb } = makeService();
    dataSource.query.mockResolvedValueOnce([{ id: "appr-uuid" }]);
    auditRepo.findOne.mockResolvedValueOnce({ id: "7" });
    await expect(
      svc.linkEmployeeRunAuditApproval({ approvalKey: "apr-s-1-abc", ...base }),
    ).resolves.toBe(true);
    expect(auditRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          approvalId: expect.anything(),
          resultStatus: expect.anything(),
        }),
      }),
    );
    expect(qb.set).toHaveBeenCalledWith({ approvalId: "appr-uuid" });
    expect(qb.andWhere).toHaveBeenCalledWith('"approval_id" IS NULL');
  });

  it("expire 批量回填：非法 sessionId 过滤、SQL 谓词含 expired + NULL、异常吞掉", async () => {
    const { svc, dataSource } = makeService();
    await expect(
      svc.backfillRejectedBySessionIds(["not-a-uuid"]),
    ).resolves.toBe(0);
    expect(dataSource.query).not.toHaveBeenCalled();

    const sid = "11111111-1111-4111-8111-111111111111";
    dataSource.query.mockResolvedValueOnce([{ id: "7" }]);
    await expect(svc.backfillRejectedBySessionIds([sid])).resolves.toBe(1);
    const callArgs = (dataSource.query as jest.Mock).mock.calls[0] ?? [];
    const sql = String(callArgs[0] ?? "");
    const params = (callArgs[1] ?? []) as unknown[];
    expect(sql).toContain("ap.status = 'expired'");
    expect(sql).toContain("a.result_status IS NULL");
    expect(sql).toContain("ANY($1::uuid[])");
    expect(params[0]).toEqual([sid]);

    dataSource.query.mockRejectedValueOnce(new Error("db down"));
    await expect(svc.backfillRejectedBySessionIds([sid])).resolves.toBe(0);
  });
});
