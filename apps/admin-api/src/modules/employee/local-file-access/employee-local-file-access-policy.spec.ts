import type { EntityManager } from "typeorm";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import { Capability } from "../../capability/entities/capability.entity";
import { Node } from "../../node/entities/node.entity";
import { AgentThread } from "../entities/agent-thread.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { Employee } from "../entities/employee.entity";
import { authorizeLocalFileSession } from "./employee-local-file-access-policy";

const employeeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const grantId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const versionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ticket = { employeeId, grantId, threadId: "thread" };
const input = { sessionId: "chat", userId: 42 };
const key = "local.file.read";
const denied = { errorCode: "EMPLOYEE_LOCAL_FILE_DENIED" };

function row<T extends object>(entity: new () => T, values: Partial<T>): T {
  return Object.assign(new entity(), values);
}

function fixture() {
  const session = row(AgentSession, {
    id: input.sessionId,
    createdBy: "user:42",
    kind: "employee_chat",
    status: "running",
    contextJson: { employeeId, grantId, versionId },
  });
  const principal = { employeeId, userId: 42, principalKind: "user" } as const;
  const thread = row(AgentThread, {
    ...principal,
    id: ticket.threadId,
    sessionId: input.sessionId,
    employeeVersionId: versionId,
    status: "active",
    sessionCapabilities: [key],
  });
  const employee = row(Employee, {
    id: employeeId,
    name: "员工",
    status: "published",
    currentVersionId: versionId,
  });
  const version = row(EmployeeVersion, {
    employeeId,
    id: versionId,
    status: "published",
    capabilitySet: [key],
    personaPrompt: "原始人格",
  });
  const current = row(EmployeeVersion, {
    ...version,
    id: "new",
    personaPrompt: "新版人格",
  });
  const grant = row(EmployeeGrant, {
    ...principal,
    id: grantId,
    status: "active",
    expiryAt: null,
    deviceBinding: [],
  });
  const capability = row(Capability, {
    key,
    enabled: true,
    kind: "skill",
    scope: { mode: "supervised", guidance: "L2" },
    manifest: {},
  });
  const node = row(Node, {
    id: "node",
    deviceFingerprint: "desktop",
    ownerUserId: 42,
    capabilityProfile: "personal",
  });
  const data = {
    session,
    thread,
    employee,
    version,
    current,
    grant,
    capability,
  };
  const rows = Object.values(data);
  // 只模拟等值查询，保留真实的能力分类、授权交集与资源区间判定。
  const manager = {
    getRepository: (entity: new () => object) => ({
      findOne: async ({ where }: { where: Record<string, unknown> }) =>
        rows.find(
          (item) =>
            item instanceof entity &&
            Object.entries(where).every(([k, v]) => Reflect.get(item, k) === v),
        ) ?? null,
    }),
  } as unknown as EntityManager;
  const check = (bound = ticket) =>
    authorizeLocalFileSession(manager, { ...input, ticket: bound, node });
  return {
    ...data,
    node,
    check,
    create: () => authorizeLocalFileSession(manager, input),
  };
}

describe("authorizeLocalFileSession", () => {
  it("创建时允许未选设备的 ask；绑定后校验设备与项目，版本更新不替换原人格", async () => {
    const f = fixture();
    f.grant.deviceBinding = [f.node.deviceFingerprint];
    const expected = {
      ...ticket,
      employeeName: "员工",
      personaPrompt: "原始人格",
      grantExpiry: null,
    };
    await expect(f.create()).resolves.toEqual(expected);
    f.version.status = "deprecated";
    f.employee.currentVersionId = f.current.id;
    f.employee.projectId = "p1";
    f.thread.sessionResourceScope = "project:p1";
    f.thread.nodeId = f.node.id;
    f.grant.scopeJson = { projects: ["p1"] };
    f.capability.scope = { mode: "self_service", guidance: "L3" };
    await expect(f.check()).resolves.toEqual(expected);
    f.current.capabilitySet = [];
    await expect(f.check()).rejects.toMatchObject(denied);
  });

  it("空闲线程允许等待输入，关闭后仅成功会话可用", async () => {
    const f = fixture();
    f.thread.status = "idle";
    f.session.status = "waiting_input";
    await expect(f.check()).resolves.toMatchObject(ticket);
    f.thread.status = "closed";
    await expect(f.check()).rejects.toMatchObject(denied);
    f.session.status = "succeeded";
    await expect(f.check()).resolves.toMatchObject(ticket);
  });

  it.each(["employeeId", "grantId", "threadId"])(
    "拒绝 %s 不一致的票据",
    async (field) => {
      const request = fixture().check({ ...ticket, [field]: "other" });
      await expect(request).rejects.toMatchObject(denied);
    },
  );

  type Change = (f: ReturnType<typeof fixture>) => unknown;
  it.each<[string, Change]>([
    ["非本人会话", (f) => (f.session.createdBy = "user:7")],
    ["会话缺少授权上下文", (f) => (f.session.contextJson = null)],
    ["会话失败", (f) => (f.session.status = "failed")],
    ["线程节点变更", (f) => (f.thread.nodeId = "other")],
    ["员工归档", (f) => (f.employee.status = "archived")],
    ["版本缺失", (f) => (f.version.id = "other")],
    ["草稿版本", (f) => (f.version.status = "draft")],
    ["锁定版本未授予能力", (f) => (f.version.capabilitySet = [])],
    ["当前版本已弃用", (f) => (f.version.status = "deprecated")],
    ["授权撤回", (f) => (f.grant.status = "revoked")],
    ["授权过期", (f) => (f.grant.expiryAt = new Date(0))],
    ["设备不在授权范围", (f) => (f.grant.deviceBinding = ["other"])],
    ["节点不归本人", (f) => (f.node.ownerUserId = 7)],
    ["项目不在授权范围", (f) => (f.grant.scopeJson = { projects: ["other"] })],
    ["会话未授予能力", (f) => (f.thread.sessionCapabilities = [])],
    ["能力未注册", (f) => (f.capability.key = "other")],
    ["能力停用", (f) => (f.capability.enabled = false)],
    ["非技能", (f) => (f.capability.kind = "agent")],
    ["强引导", (f) => (f.capability.scope.guidance = "L1")],
    ["托管无背书", (f) => (f.capability.scope.mode = "managed")],
    ["危险能力", (f) => (f.capability.manifest.dangerous = true)],
    ["敏感能力", (f) => (f.capability.manifest.sensitivity = " HIGH ")],
  ])("拒绝：%s", async (_, change) => {
    const f = fixture();
    change(f);
    await expect(f.check()).rejects.toMatchObject(denied);
  });
});
