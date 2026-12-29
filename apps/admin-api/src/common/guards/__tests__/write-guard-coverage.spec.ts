import * as fs from "fs";
import * as path from "path";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../decorators/roles.decorator";
import { IS_PUBLIC_KEY } from "../../decorators/public.decorator";
import {
  WRITE_GUARD_KEY,
  WriteGuardMetadata,
  WriteScope,
} from "../../decorators/write-guard.decorator";
import { UserRole } from "../../../modules/users/entities/user.entity";

// R203-A1：控制器清单**不再手写**。此前这里是一份 26 项的硬编码 import +
// 数组，而仓库实际有 30 个 *.controller.ts——AgentController /
// MutexGroupController / SopController / SopCollabController 从未进入扫描面，
// 于是 SopCollabController 的 9 条「@Public 且无 @WriteGuard」写路由整整一批
// 逃过了本 spec 的穷举断言（少扫 = 更少断言 = 更容易绿，且完全静默）。
// 现在改为从文件系统发现控制器：新控制器自动进入扫描面，清单不可能过期。

/**
 * A2（DEEP_REVIEW 0ef3bbe §七）：写面守卫**穷举**扫描。
 *
 * 与 throttle-domain-metadata.spec.ts（手挑路由列表）不同，本 spec 遍历全部
 * 控制器实例方法，按 Nest 的真实元数据键（METHOD_METADATA / PATH_METADATA）
 * 判定哪些是写端点，再逐个断言其授权形态已被显式声明——新增写端点若忘记声明，
 * 无需任何人记得改测试，CI 直接红。
 *
 * 规则（与 write-guard.decorator.ts 头注一一对应）：
 *   写端点必须满足其一：① 非空 @Roles(...)；② @WriteGuard(resource, {scope})。
 *   且 scope 与 @Public() 必须自洽：
 *     - token / public  → 必须 @Public() 且 reason 非空；
 *     - ownership / authenticated → 不得 @Public()。
 */

/** 控制器类：只需能读 metadata 与 prototype，故收成 object 而非 `Function`
 *  （`Function` 触发 @typescript-eslint/no-unsafe-function-type）。 */
type ControllerCtor = object;

const SRC_ROOT_FOR_CONTROLLERS = path.resolve(__dirname, "../../..");

function collectControllerFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      collectControllerFiles(full, out);
    } else if (entry.name.endsWith(".controller.ts")) {
      out.push(full);
    }
  }
  return out;
}

const CONTROLLER_FILES = collectControllerFiles(SRC_ROOT_FOR_CONTROLLERS);

/**
 * 从磁盘发现控制器：带 PATH_METADATA（@Controller 装饰器）的导出类即是。
 * 与全路由矩阵 spec（route-authz-matrix.spec.ts）用同一发现逻辑——两处都
 * 「扫不到东西就红」，而不是各自维护一份手写清单。
 */
const CONTROLLERS: ReadonlyArray<readonly [string, ControllerCtor, string]> =
  CONTROLLER_FILES.flatMap((file) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    const found: Array<readonly [string, ControllerCtor, string]> = [];
    for (const key of Object.keys(mod)) {
      const candidate = mod[key];
      if (typeof candidate !== "function") continue;
      if (Reflect.getMetadata(PATH_METADATA, candidate) === undefined) continue;
      found.push([key, candidate as ControllerCtor, file] as const);
    }
    return found;
  });

const WRITE_METHODS: ReadonlySet<RequestMethod> = new Set([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

const VALID_SCOPES: ReadonlySet<WriteScope> = new Set<WriteScope>([
  "ownership",
  "project-role",
  "authenticated",
  "token",
  "public",
]);

/**
 * 「@WriteGuard 与 @Roles 不共存」的**显式例外登记表**（key = Controller.method）。
 *
 * 判据不放宽：共存仍会被本 spec 报出来，未登记的新共存一律判红；本表只登记
 * 已复核、语义不冲突的存量案例，每条必须写明「两种声明各管什么、谁在真正授权」。
 */
const ROLES_WITH_WRITE_GUARD_OPT_OUT: Readonly<Record<string, string>> = {};

interface WriteEndpoint {
  /** 稳定标识：Controller.method */
  id: string;
  handler: object;
  method: RequestMethod;
  /** 该端点最终生效的角色（handler 优先于 class，与 RolesGuard 同序）。 */
  roles: UserRole[] | undefined;
  /** class 级 @Roles——识别「管理面 controller」的稳定锚点（handler 覆写不会让它消失）。 */
  classRoles: UserRole[] | undefined;
  isPublic: boolean;
  writeGuard: WriteGuardMetadata | undefined;
}

function collectWriteEndpoints(): WriteEndpoint[] {
  const out: WriteEndpoint[] = [];
  for (const [name, ctor] of CONTROLLERS) {
    const proto = (ctor as { prototype: Record<string, unknown> }).prototype;
    // class 级 @Roles / @Public 与 handler 级同键（getAllAndOverride 语义）
    const classRoles = Reflect.getMetadata(ROLES_KEY, ctor) as
      UserRole[] | undefined;
    const classPublic = Reflect.getMetadata(IS_PUBLIC_KEY, ctor) as
      boolean | undefined;

    for (const prop of Object.getOwnPropertyNames(proto)) {
      if (prop === "constructor") continue;
      // 只取「数据属性且值为函数」——prototype 上的 getter（如
      // ExecutionsStreamController.idlePingMs）在原型上访问会因 this 上无
      // 依赖而抛错，且 HTTP 方法装饰器只会落在数据属性上。
      const desc = Object.getOwnPropertyDescriptor(proto, prop);
      if (!desc || typeof desc.value !== "function") continue;
      const handler = desc.value as object;

      const method = Reflect.getMetadata(METHOD_METADATA, handler) as
        RequestMethod | undefined;
      if (method === undefined || !WRITE_METHODS.has(method)) continue;

      out.push({
        id: `${name}.${prop}`,
        handler,
        method,
        roles:
          (Reflect.getMetadata(ROLES_KEY, handler) as UserRole[] | undefined) ??
          classRoles,
        classRoles,
        isPublic:
          (Reflect.getMetadata(IS_PUBLIC_KEY, handler) as
            boolean | undefined) ??
          classPublic ??
          false,
        writeGuard: Reflect.getMetadata(WRITE_GUARD_KEY, handler) as
          WriteGuardMetadata | undefined,
      });
    }
  }
  return out;
}

/**
 * A2-B：落证方扫描。
 *
 * `ownership` / `project-role` 的运行时强制靠 service 里的
 * `recordOwnershipAssertion(resource, kind)` 落证。声明与落证是两处代码，
 * 必须互相咬合：声明了一个 resource 却没人落证 = 该端点上线即 500；落证被删
 * 而声明还在 = 同。故在此做静态对账（与 A6/A5 同款「扫描型守卫必须自带规模
 * 下界」纪律——扫不到东西时不能变成永真断言）。
 */
const SRC_ROOT = path.resolve(__dirname, "../../..");

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      collectSourceFiles(full, out);
    } else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".spec.ts") &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

const RECORDER_RE =
  /recordOwnershipAssertion\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\)/g;

function collectRecorders(): Set<string> {
  const out = new Set<string>();
  for (const file of collectSourceFiles(SRC_ROOT)) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(RECORDER_RE)) {
      out.add(`${m[1]}:${m[2]}`);
    }
  }
  return out;
}

const METHOD_NAME: Record<number, string> = {
  [RequestMethod.POST]: "POST",
  [RequestMethod.PUT]: "PUT",
  [RequestMethod.PATCH]: "PATCH",
  [RequestMethod.DELETE]: "DELETE",
};

/**
 * 管理面写端点「角色级别」棘轮快照：当前生效 roles 含 ADMIN 的非 public 写端点。
 *
 * 为什么必须是显式清单，不能「扫到 ADMIN 再查 ADMIN」：后者是自指判据——端点一旦
 * 被误改成 @Roles(USER) 就不再命中筛选条件，判据反而变绿。清单把「当前属于管理面」
 * 钉在测试里，任何降级（仅 USER / 空 @Roles / 只剩 JWT）都会立刻红。
 * 纪律：只登记已复核的存量；**新增**管理面端点不自动进清单 = 可接受漏报，但落在
 * class 级 @Roles(ADMIN) controller 里的新端点由下面的 adminClass 分支自动覆盖。
 */
const ADMIN_WRITE_ENDPOINT_IDS: ReadonlySet<string> = new Set([
  "AgentController.confirmExecution",
  "AgentController.create",
  "AgentController.decideApprovalByPhrase",
  "AgentController.denyApproval",
  "AgentController.grantApproval",
  "AgentController.putTriggerConfig",
  "AgentController.resume",
  "AgentController.setTelemetryConsent",
  "AgentController.steer",
  "AgentInteractionController.cancel",
  "AgentInteractionController.postMessage",
  "AiController.assignRoute",
  "AiController.deleteProvider",
  "AiController.saveConfig",
  "AiController.saveProvider",
  "AiController.testConfig",
  "AiMediaController.upload",
  "AiSopDraftController.fromVideo",
  "AiSopSessionController.create",
  "AiSopSessionController.markSaved",
  "AiSopSessionController.turn",
  "AiSopSessionController.turnStream",
  "ApiKeysController.rotate",
  "ApiKeysController.setSpendLimit",
  "AppDeploymentController.approve",
  "AppDeploymentController.cancel",
  "AppDeploymentController.deploy",
  "AppDeploymentController.reject",
  "AppDeploymentController.remove",
  "AppDeploymentController.requestDeploy",
  "AppDeploymentController.stop",
  "AppDeploymentController.upgrade",
  "ApplicationController.analyzeHealth",
  "ApplicationController.create",
  "ApplicationController.deployVersion",
  "ApplicationController.remove",
  "ApplicationController.rollback",
  "ApplicationController.setCurrentVersion",
  "ApplicationController.syncTasks",
  "ApplicationController.update",
  "ApplicationController.upgradeAll",
  "ApplicationController.upload",
  "CapabilityActivationController.setPrice",
  "CapabilityActivationController.upsertQuota",
  "CapabilityController.create",
  "CapabilityController.remove",
  "CapabilityController.transfer",
  "CapabilityController.update",
  "ConfigController.batchUpsert",
  "ConfigController.generateExecutorSharedToken",
  "ConfigController.remove",
  "ConfigController.rollback",
  "ConfigController.upsert",
  "EventSubscriptionController.create",
  "ExecutorController.removeExecutor",
  "ExecutorController.rotateToken",
  "ExecutorController.setOffline",
  "ExecutorPackageController.activate",
  "ExecutorPackageController.create",
  "ExecutorPackageController.deprecate",
  "ExecutorPackageController.push",
  "ExecutorPackageController.remove",
  "ExecutorPackageController.update",
  "ImIdentityController.intake",
  "ImIdentityController.scan",
  "ImIdentityController.verifyBind",
  "MutexGroupController.create",
  "MutexGroupController.remove",
  "MutexGroupController.update",
  "NotificationConfigController.createSilence",
  "NotificationConfigController.removeSilence",
  "NotificationConfigController.send",
  "NotificationConfigController.sendTest",
  "NotificationConfigController.testChannel",
  "NotificationConfigController.updateChannel",
  "ProjectsController.addMember",
  "ProjectsController.create",
  "ProjectsController.remove",
  "ProjectsController.removeMember",
  "ProjectsController.update",
  "ProjectsController.updateMember",
  "RegistryController.uploadPypiPackage",
  "ReleaseRetryController.requestReleaseRetry",
  "ReleaseRetryController.retry",
  "SopController.assign",
  "SopController.cancelAssignment",
  "SopController.cancelAssignments",
  "SopController.deprecate",
  "SopController.draft",
  "SopController.humanReply",
  "SopController.publish",
  "SopController.restore",
  "SopController.update",
  "UsersController.create",
  "UsersController.remove",
  "WorkbenchController.commit",
  "WorkbenchController.createSession",
  "WorkbenchController.preview",
  "WorkbenchController.projectPart",
  "WorkbenchController.rewind",
  "WorkbenchSessionController.cancelSession",
  "WorkbenchSessionController.convertSessionToSop",
  "WorkbenchSessionController.createChatSession",
  "WorkbenchSessionController.decideApproval",
  "WorkbenchSessionController.postMessage",
]);

/**
 * 合法「纯 USER」管理面写端点的显式例外登记表（key = Controller.method）。当前为空。
 * ADMIN,USER（workbench preview/commit 等业务人员开放面）本身含 ADMIN，天然合法，
 * 不需要登记；只有真正去掉 ADMIN 的案例才写进来并说明「谁在真正授权」。
 */
const ADMIN_ROLE_OPT_OUT: Readonly<Record<string, string>> = {};

/**
 * 角色级别判据的纯函数：主断言与反证 selftest 共用同一份实现。
 *
 * 排除项（均为已复核的合法写法，避免误红）：
 *  - @Public() 的机器面端点走 @WriteGuard(token/public) + HMAC/令牌，不过 RolesGuard，
 *    空 @Roles 合法（如 ExecutorPackageController.pushResult）；
 *  - @Roles(ADMIN, USER) 含 ADMIN，业务人员开放仍满足判据；
 *  - class 级 @Roles(ADMIN) 下只有 @WriteGuard 的端点继承 class ADMIN，不会判红。
 */
function adminRoleViolations(
  endpoints: ReadonlyArray<WriteEndpoint>,
  registry: ReadonlySet<string>,
  optOut: Readonly<Record<string, string>>,
): string[] {
  const violations: string[] = [];
  const seen = new Set(endpoints.map((e) => e.id));
  const inScope = new Set<string>();

  for (const e of endpoints) {
    if (e.isPublic) continue;
    const adminClass = (e.classRoles ?? []).includes(UserRole.ADMIN);
    if (!registry.has(e.id) && !adminClass) continue;
    inScope.add(e.id);
    if (optOut[e.id] !== undefined) continue;

    const roles = e.roles ?? [];
    if (!roles.includes(UserRole.ADMIN)) {
      violations.push(
        `${e.id}: 管理面写端点 roles 必须含 ADMIN（实际 ${
          roles.length ? roles.join(",") : "空 @Roles/仅 JWT"
        }）`,
      );
    }
  }

  // 双向对账：登记项消失/改名必须显式复核，不能靠删端点绕过判据。
  for (const id of registry) {
    if (!seen.has(id)) {
      violations.push(`${id}: 登记的管理面写端点已消失/改名`);
    }
  }
  // 双向对账：陈旧豁免（端点已不在管理面、或已恢复 ADMIN）必须清掉。
  for (const [id, reason] of Object.entries(optOut)) {
    if (!inScope.has(id)) {
      violations.push(`${id}: ADMIN 角色豁免已失效（端点不在管理面扫描集中）`);
    } else if (
      (endpoints.find((e) => e.id === id)?.roles ?? []).includes(UserRole.ADMIN)
    ) {
      violations.push(`${id}: 端点已恢复 ADMIN，豁免应删除`);
    }
    if (reason.trim().length <= 12) {
      violations.push(`${id}: ADMIN 角色豁免理由过短`);
    }
  }
  return violations;
}

describe("A2 写面守卫穷举扫描（write-guard-coverage）", () => {
  const endpoints = collectWriteEndpoints();

  it("扫描面非空——控制器清单与装饰器常量键正确接线（防扫描器静默失效）", () => {
    // 扫描器一旦因为元数据键写错/控制器漏登记而「扫不到东西」，本 spec 会
    // 变成永真断言——先钉住规模下界。
    // R203-A1：控制器改为磁盘发现后，钉住「**每个**控制器文件至少贡献一个
    // @Controller 类」——某个文件发现不到附件时立刻红，而不是静默少扫。
    // 反方向不钉等号：一个文件可以声明多个控制器（capability-installation.controller.ts
    // 同时挂 /installations 与 /me），等号会把「合法新增」误判成扫描器失效。
    expect(CONTROLLER_FILES.length).toBeGreaterThanOrEqual(30);
    expect(CONTROLLERS.length).toBeGreaterThanOrEqual(CONTROLLER_FILES.length);
    const filesWithController = new Set(CONTROLLERS.map(([, , file]) => file));
    expect(CONTROLLER_FILES.filter((f) => !filesWithController.has(f))).toEqual(
      [],
    );
    expect(endpoints.length).toBeGreaterThanOrEqual(120);
    // 抽样确认元数据键确实能读出（POST /tasks/:id/kill 为已知写端点）
    const kill = endpoints.find((e) => e.id === "TaskController.killExecution");
    expect(kill).toBeDefined();
    expect(kill!.method).toBe(RequestMethod.POST);
  });

  it("每个写端点都显式声明了授权形态（@Roles 或 @WriteGuard）", () => {
    const undeclared = endpoints
      .filter(
        (e) => !(e.roles && e.roles.length > 0) && e.writeGuard === undefined,
      )
      .map((e) => `${e.id} [${METHOD_NAME[e.method]}]`);

    expect(undeclared).toEqual([]);
  });

  it("管理面写端点角色级别：已知 ADMIN 端点不得降级为仅 USER/JWT", () => {
    // 规模下界：清单/扫描器失效时不能变成永真断言。
    expect(ADMIN_WRITE_ENDPOINT_IDS.size).toBeGreaterThanOrEqual(100);
    const inScope = endpoints.filter(
      (e) =>
        !e.isPublic &&
        (ADMIN_WRITE_ENDPOINT_IDS.has(e.id) ||
          (e.classRoles ?? []).includes(UserRole.ADMIN)),
    );
    expect(inScope.length).toBeGreaterThanOrEqual(105);

    // 合法写法不误红：@Roles(ADMIN, USER)（workbench preview/commit 等业务开放面）
    // 含 ADMIN 即通过；public + @WriteGuard 的机器面端点不进扫描集。
    expect(
      adminRoleViolations(
        endpoints,
        ADMIN_WRITE_ENDPOINT_IDS,
        ADMIN_ROLE_OPT_OUT,
      ),
    ).toEqual([]);
  });

  it("反证 selftest：注入 @Roles(USER) 管理写端点 ⇒ 红；合法 ADMIN,USER / @WriteGuard ⇒ 绿", () => {
    const fake = (
      id: string,
      over: Partial<WriteEndpoint> = {},
    ): WriteEndpoint => ({
      id,
      handler: {},
      method: RequestMethod.POST,
      roles: [UserRole.ADMIN],
      classRoles: undefined,
      isPublic: false,
      writeGuard: undefined,
      ...over,
    });
    const id = "FakeController.adminWrite";

    // ① 清单内端点被改成仅 USER ⇒ 红（原判据只看「有无声明」会漏掉它）
    expect(
      adminRoleViolations(
        [fake(id, { roles: [UserRole.USER] })],
        new Set([id]),
        {},
      ),
    ).toEqual([
      expect.stringContaining(`${id}: 管理面写端点 roles 必须含 ADMIN`),
    ]);

    // ② 清单内端点只剩 JWT（空 @Roles / 无 roles）⇒ 红
    expect(
      adminRoleViolations([fake(id, { roles: undefined })], new Set([id]), {}),
    ).toEqual([
      expect.stringContaining(`${id}: 管理面写端点 roles 必须含 ADMIN`),
    ]);

    // ③ class 级 ADMIN 的新端点被 handler 覆写成 USER ⇒ 红（自动覆盖分支）
    const cid = "FakeController2.newWrite";
    expect(
      adminRoleViolations(
        [fake(cid, { classRoles: [UserRole.ADMIN], roles: [UserRole.USER] })],
        new Set(),
        {},
      ),
    ).toEqual([
      expect.stringContaining(`${cid}: 管理面写端点 roles 必须含 ADMIN`),
    ]);

    // ④ ADMIN,USER 业务开放 ⇒ 绿（workbench preview/commit 的真实形态）
    expect(
      adminRoleViolations(
        [fake(id, { roles: [UserRole.ADMIN, UserRole.USER] })],
        new Set([id]),
        {},
      ),
    ).toEqual([]);

    // ⑤ @WriteGuard 机器面（public + 空 roles，class ADMIN）⇒ 绿
    expect(
      adminRoleViolations(
        [
          fake(id, {
            classRoles: [UserRole.ADMIN],
            roles: [],
            isPublic: true,
            writeGuard: { resource: "fake", scope: "token", reason: "HMAC" },
          }),
        ],
        new Set([id]),
        {},
      ),
    ).toEqual([]);

    // ⑥ 登记端点被删/改名 ⇒ 红（不能靠删端点绕过判据）
    expect(adminRoleViolations([], new Set([id]), {})).toEqual([
      expect.stringContaining(`${id}: 登记的管理面写端点已消失/改名`),
    ]);
  });

  it("@WriteGuard 元数据形状合法：resource 非空、scope 取值受控", () => {
    const bad = endpoints
      .filter((e) => e.writeGuard !== undefined)
      .filter((e) => {
        const g = e.writeGuard!;
        return (
          typeof g.resource !== "string" ||
          g.resource.trim() === "" ||
          !VALID_SCOPES.has(g.scope)
        );
      })
      .map((e) => `${e.id}: ${JSON.stringify(e.writeGuard)}`);

    expect(bad).toEqual([]);
  });

  it("scope 与 @Public() 自洽：token/public 必须 @Public() 且给 reason；ownership/authenticated 不得 @Public()", () => {
    const violations: string[] = [];
    for (const e of endpoints) {
      const g = e.writeGuard;
      if (!g) continue;

      if (g.scope === "token" || g.scope === "public") {
        if (!e.isPublic) {
          violations.push(
            `${e.id}: scope='${g.scope}' 必须同时 @Public()（JWT 守卫需旁路）`,
          );
        }
        if (!g.reason || g.reason.trim() === "") {
          violations.push(`${e.id}: scope='${g.scope}' 必须给出 reason`);
        }
      } else if (e.isPublic) {
        violations.push(
          `${e.id}: scope='${g.scope}' 不得是 @Public()（应为 token/public 之一）`,
        );
      }

      // A2-B: ownership 与 project-role 的区分是**语义**区分，不是改名游戏——
      // project-role 只拒绝项目 viewer（ADR-013：属主收紧待产品拍板），把它
      // 标成 ownership 会让「已做属主校验」变成假声明。故要求给出 reason 说明。
      if (g.scope === "project-role" && !g.reason?.trim()) {
        violations.push(
          `${e.id}: scope='project-role' 必须给出 reason（说明为何此处只做项目角色校验）`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  it("声明不得冗余或冲突：@WriteGuard 与 @Roles 不共存（角色门控直接写 @Roles 即可）", () => {
    const both = endpoints
      .filter(
        (e) => e.writeGuard !== undefined && e.roles && e.roles.length > 0,
      )
      .map((e) => `${e.id}: 同时有 @Roles 与 @WriteGuard`);

    // 已复核的存量例外必须逐条登记在 ROLES_WITH_WRITE_GUARD_OPT_OUT 并写明理由；
    // 任何**新增**的共存（未登记）照样判红，不能靠改这条断言放行。
    const unregistered = both.filter(
      (line) =>
        ROLES_WITH_WRITE_GUARD_OPT_OUT[line.split(":")[0]] === undefined,
    );
    expect(unregistered).toEqual([]);

    // 双向对账：登记表里的 id 必须真的仍是共存（源码修好后忘记删表也要红）。
    const registered = both.map((line) => line.split(":")[0]).sort();
    expect(registered).toEqual(
      Object.keys(ROLES_WITH_WRITE_GUARD_OPT_OUT).sort(),
    );
    for (const reason of Object.values(ROLES_WITH_WRITE_GUARD_OPT_OUT)) {
      expect(reason.trim().length).toBeGreaterThan(12);
    }
  });

  it("token/public 类声明必须集中在可审计的窄面上（回归守卫：这类端点数量与清单钉死）", () => {
    // 价值：任何「新开一个免 JWT 写端点」的改动都会让本断言红，强制走显式
    // 复核（而不是悄悄加个 @Public() 就过去了）。清单变更时请同步更新本表。
    const openIds = endpoints
      .filter(
        (e) =>
          e.writeGuard?.scope === "token" || e.writeGuard?.scope === "public",
      )
      .map((e) => e.id)
      .sort();

    // A2 落地时实测 98 个写端点。总数下界钉死：新增写端点会推高它（正常），
    // 但任何**减少**（删端点/改方法名）都必须显式更新这里——防止有人靠删
    // 声明来「修」红灯。
    expect(openIds).toEqual(
      [
        // R203-A1：SopCollabController 的 9 条 agent-collab 机器面写路由。
        // 它们一直 @Public 却没有任何 @WriteGuard 声明——本 spec 的旧清单漏了
        // 这个控制器，所以从未报警。补声明后按纪律登记在此（禁止 scope 漂移）。
        "SopCollabController.ackClarificationReply",
        "SopCollabController.capability",
        "SopCollabController.clarify",
        "SopCollabController.complete",
        "SopCollabController.poll",
        "SopCollabController.progress",
        "SopCollabController.uploadCandidatePackage",
        "SopCollabController.uploadMedia",
        "SopCollabController.llmRelay",
        "AlertsController.webhook",
        "AppDeploymentController.heartbeat",
        "ApplicationController.webhook",
        "ArtifactsController.upload",
        "AuthController.login",
        "AuthController.refreshToken",
        "AuthController.totpVerifyLogin",
        "ExecutionCallbackController.callback",
        // RT-LOG：执行中日志的增量上报（机器面，非用户会话）。与 callback 同源
        // 鉴权：per-execution `v1.` HMAC 令牌 / per-address 令牌 / 共享令牌三层，
        // 且令牌必须**绑定到路径上的 executionId**（单执行端点，比批量的逐项
        // 比对更严——否则任一执行器都能往别人的执行里写日志）。
        "ExecutionCallbackController.appendLogChunk",
        "ExecutorController.getToken",
        "ExecutorController.heartbeat",
        "ExecutorController.offline",
        "ExecutorController.pullDispatch",
        "ExecutorController.register",
        // ARCH-33（ADR-016）：pull 控制命令的执行结果上报（机器面，非用户会话）。
        // 与 pullDispatch 同属执行器长轮询通道的写面：执行器只持有自己的令牌，
        // 端点内以 authenticateMachineRequest(address, token) 自证身份（P2-4：
        // 归属比对需要它顺带解析出的回报行）。
        "ExecutorController.reportCommandResult",
        "ExecutorPackageController.pushResult",
        // N6：IM webhook 入站——无 JWT，靠 HMAC 验签替代身份（@Public +
        // @WriteGuard public），其后 intake 做 sender→平台 user 绑定校验。
        // 与 ADMIN 的 POST intake 手动入口并存，不替换。
        "ImIdentityController.webhook",
        // 统一入站触发器 webhook 接入面（@Public + @WriteGuard scope=public）：
        // 凭触发器级 HMAC 签名或 Bearer 令牌常数时间比对鉴权，不依赖 JWT 会话。
        "InboundTriggersController.ingest",
        // P4-E：`wait_event` 事件的机器面上报（CI 流水线 / 外部系统）。
        // 不新造令牌体系——复用既有 API Key（`acf_…`，manage 档），认证与 scope
        // 矩阵都走 `ApiKeyAuth`；@Public 是给全局 JwtAuthGuard 让路，真正的鉴权
        // 在 `GateMachineReportGuard`（凭据形态 + 有效性 + scope + 主体归一），
        // 跨租户在 `WaitEventTransportAdapter` 按 `node_run.owner_user_id` 判 403。
        "OrchestrationNodeGateMachineController.deliver",
        // FEAT-21：任务 webhook 入站触发——per-task secret HMAC（webhook-hmac.util），
        // 与 applications/alerts webhook 同一安全范式。
        "TaskWebhookController.trigger",
        // R38 P0-1：A2A 入站委派机器面（外部 agent / CI / 业务系统派活）。
        // 与 P4-E gate 面同一范式：@Public 给全局 JwtAuthGuard 让路，真正的
        // 鉴权在 A2aAuthGuard——只接受 acf_ API Key（bearer），并按
        // api_keys.scopes 的 a2a:task:create|read|cancel 词判定。刻意**不要求**
        // manage 档（§5.2：manage 覆盖太多写工具，外部集成方不该被授予它）。
        // 取消走既有会话中止（AgentEventStreamService.requestAbort），不新造。
        "A2aTaskController.create",
        "A2aTaskController.cancel",
        // R39 P0-2：OAuth 令牌面。调用方是**第三方服务端进程**（RFC 6749 换令牌 /
        // RFC 7009 撤销），凭据是 client_id/client_secret + 一次性 code + PKCE
        // verifier，既没有平台会话也没有 role ⇒ @Public + @WriteGuard scope="token"。
        // 真正的鉴权在 AppAuthorizationsService：client 凭据常数时间比对 → 码条件消费
        // （consumedAt IS NULL）→ 未过期 → redirect_uri 逐字节相等 → S256 → 同意行未
        // 撤销；任一失败只回 JSON 错误，**不 302 回跳**（否则就是开放重定向）。
        "OAuthTokenController.revoke",
        "OAuthTokenController.token",
        // Wave 3 W3-5：IM 审批回调，@Public + HMAC-SHA256 签名与 ±5min 时间窗校验，密钥缺失 fail-closed 503。
        "ApprovalImController.callback",
        // Wave 4 W4-1：OpenAI 兼容 /v1/chat/completions 机器面，@Public + LlmGatewayKeyGuard 校验 acf_ API Key。
        "LlmGatewayController.chatCompletions",
        // Wave 55：Anthropic 兼容 /v1/messages 机器面，@Public + LlmGatewayKeyGuard 校验 acf_ API Key（与 chatCompletions 同源鉴权）。
        "AnthropicMessagesController.createMessage",
        // Wave 59 A1：OpenAI Responses 兼容 /v1/responses 机器面，@Public + LlmGatewayKeyGuard 校验 acf_ API Key（与 chatCompletions 同源鉴权）。
        "ResponsesController.createResponse",
        // Wave 42 GW-1：/v1/embeddings 向量透传与 chat 面同源鉴权（@Public + LlmGatewayKeyGuard）。
        "LlmGatewayController.createEmbeddings",
        // Wave 42 AUTO-1：个人自动化入站 webhook（@Public + @WriteGuard scope=public），
        // 凭规则级令牌（Authorization: Bearer paw_… 或 X-Webhook-Token；库内只存
        // sha256 + timingSafeEqual 比对）触发；规则不存在/停用/令牌错一律同一 401，
        // 不泄露规则存在性，载荷 64KB 上限。
        "PersonalAutomationWebhookController.receive",
        // 沙箱执行器审计事件上报（@Public + @WriteGuard scope=token）：
        // 执行器凭机器侧 Bearer 令牌经 SandboxPolicyAuthHelper 自证身份后落审计行。
        "SandboxPolicyController.reportAuditEvent",
        "ScimV2Controller.createUser",
        "ScimV2Controller.patchUser",
        "ScimV2Controller.createGroup",
        "ScimV2Controller.patchGroup",
        "ScimV2Controller.deleteGroup",
      ].sort(),
    );
  });

  it("ownership 端点清单钉死（A2-B：这些端点被运行时强制，改动须显式复核）", () => {
    // A2-B 起，scope='ownership' 不再只是文档——WriteGuardEnforcementInterceptor
    // 会要求端点真的落过属主断言证据（缺证据直接 500）。因此「某个端点是不是
    // ownership」变成了一个**行为开关**，不再允许顺手改：清单变更必须同时改
    // 这里，并说明属主校验由谁执行。
    const ids = endpoints
      .filter((e) => e.writeGuard?.scope === "ownership")
      .map((e) => e.id)
      .sort();

    expect(ids).toEqual(
      [
        // 多模型竞技场投票与揭盲：按竞赛运行发起人属主或 ADMIN 校验并落 'agent_arena_run:write' 证据。
        "AgentArenaController.revealRun",
        "AgentArenaController.voteRun",
        // 会话附件上传/删除：服务层按会话属主或 ADMIN 校验并落写面证据。
        "AgentAttachmentsController.remove",
        "AgentAttachmentsController.upload",
        // 会话诊断干跑回放：校验目标会话归属或 ADMIN 权限后落写面证据。
        "AgentDiagnosticsController.replayDryRun",
        // 跨会话跟进待办与有界自唤醒调度：按待办/会话属主或 ADMIN 校验并落 'agent_followup_todo' / 'agent_session_wake' 写面证据。
        "AgentFollowupsController.cancelWake",
        "AgentFollowupsController.createTodo",
        "AgentFollowupsController.dismissTodo",
        "AgentFollowupsController.handoverTodo",
        "AgentFollowupsController.resetWakeRelay",
        "AgentFollowupsController.scheduleWake",
        "AgentFollowupsController.updateTodoStatus",
        // Wave 53 会话检查点回溯：创建检查点与执行回溯均校验会话属主或 ADMIN 并落 'agent-rewind:write' 证据。
        "AgentRewindController.createCheckpoint",
        "AgentRewindController.executeRewind",
        // 会话书签与批量打标签：按当前登录用户专属书签属主校验落证。
        "AgentSessionBookmarksController.batchTag",
        "AgentSessionBookmarksController.upsert",
        // 会话文件夹管理：更新/删除/增删会话/更新上下文均按文件夹属主或团队管理员校验落证。
        "AgentSessionFoldersController.addSessions",
        "AgentSessionFoldersController.remove",
        "AgentSessionFoldersController.removeSession",
        "AgentSessionFoldersController.update",
        "AgentSessionFoldersController.updateContext",
        // 会话只读复盘分享链接创建/撤销：按会话属主或 ADMIN 校验落证。
        "AgentSessionSharesController.create",
        "AgentSessionSharesController.revoke",
        // 会话结构化追问作答：校验会话发起人/参与者属主或 ADMIN 后落写面证据。
        "AskUserController.answer",
        // Wave 53 上下文压缩预览：更新消息置顶与应用压缩均校验会话属主或 ADMIN 并落 'compaction-preview:write' 证据。
        "CompactionPreviewController.applyCompaction",
        "CompactionPreviewController.updatePins",
        // P1 员工本地文件一次性访问：四条写面都先按 `申请行.userId === 当前用户`
        // 锁行（lockRequest 要求 created/bound 态 + 活跃会话 + 节点凭据），
        // create/advance 落 `employee-local-file-access:write` 证据。
        "EmployeeLocalFileAccessController.answer",
        "EmployeeLocalFileAccessController.bind",
        "EmployeeLocalFileAccessController.create",
        "EmployeeLocalFileAccessController.decide",
        "EventSubscriptionController.remove",
        "EventSubscriptionController.replay",
        // 批量重放订阅死信：同 replay 校验订阅属主或 ADMIN 并落 'event-subscription:write' 证据。
        "EventSubscriptionController.replayAll",
        "EventSubscriptionController.update",
        // 失败执行归因后一键发起数字员工排障会话：按任务读权限与员工有效授权校验落证。
        "ExecutionTriageController.launchEmployee",
        "KbSharesController.create",
        "KbSharesController.remove",
        "KbSharesController.restore",
        "KbSharesController.revoke",
        "KbSharesController.updateTtl",
        // N-02③（ADR-013 2026-10-02 温和下放）：元数据面写权限下沉
        // ExecutorController.assertCanManageMetadata（ADMIN 短路 + 所属项目
        // editor+，落证 'executor:write'）——取代原 @Roles(ADMIN) 声明。
        "ExecutorController.reloadConfig",
        "ExecutorController.update",
        // R285-C：私人记忆删除。归属校验就是条件 DELETE 的
        // `owner_user_id = $2 AND scope='private'` 谓词（0 行 404，不泄露存在性），
        // 成功删除后由 MemoryService.deletePrivate 落 `memory:write` 证据。
        "MemoryController.remove",
        // Wave 3：私人记忆更新条件 UPDATE（owner_user_id + scope='private'）后落 'memory:write' 证据。
        "MemoryController.updatePrivate",
        // Wave 3：员工目标 7 条写端点均走 EmployeeGoalService 属主/授权校验并落 'employee-goal:write' 证据。
        "EmployeeGoalController.create",
        "EmployeeGoalController.update",
        "EmployeeGoalController.transition",
        "EmployeeGoalController.addMilestone",
        "EmployeeGoalController.updateMilestone",
        "EmployeeGoalController.removeMilestone",
        "EmployeeGoalController.toggleMilestone",
        // Wave 3：知识文档更新/归档/恢复均走属主或 ADMIN 校验并在 kb-doc.service 落 'kb-doc:write' 证据。
        "KbDocController.update",
        "KbDocController.archive",
        "KbDocController.restore",
        // Wave 6 W6-8：文档复审改期/复审/延后均按「复审负责人本人或 ADMIN」校验，
        // 成功后由 KbDocReviewService 落 'kb-doc-review:write' 证据。
        "KbDocReviewController.update",
        "KbDocReviewController.review",
        "KbDocReviewController.snooze",
        // Wave 4 W4-3：预设更新/删除校验属主或 ADMIN 并落 'run-preset:write' 证据。
        "RunPresetsController.update",
        "RunPresetsController.remove",
        // 提示词片段更新/删除/版本回滚：按片段属主（private 仅本人，team 需属主或 ADMIN）校验落证。
        "PromptSnippetsController.remove",
        "PromptSnippetsController.restoreVersion",
        "PromptSnippetsController.update",
        // 会话级模型偏好设置/清除：按会话属主或 ADMIN 校验后落写面证据。
        "SessionModelPreferenceController.clearPreference",
        "SessionModelPreferenceController.setPreference",
        // 会话画布与置顶产物 CRUD/置顶/排序/版本回滚/晋升：按会话属主或 ADMIN 校验并落 'session_workspace:write' 证据。
        "SessionWorkspaceController.create",
        "SessionWorkspaceController.pin",
        "SessionWorkspaceController.promote",
        "SessionWorkspaceController.remove",
        "SessionWorkspaceController.reorder",
        "SessionWorkspaceController.restore",
        "SessionWorkspaceController.update",
        // Wave 55 计划卡逐步骤勾选审批与进度追踪：均校验会话写归属或 ADMIN 并落 'agent-session:write' 证据。
        "StepDecisionsController.applyStepDecisions",
        "StepDecisionsController.updateStepProgress",
        // 成功后由 ShiftHandoffService 落 'shift-handoff:write' 证据。
        // Wave 4 W4-4：资产移交 5 端点先校验发起人/接收人/属主/ADMIN，成功后落 'asset-transfer:write' 证据。
        "AssetTransferController.preview",
        "AssetTransferController.create",
        "AssetTransferController.confirm",
        "AssetTransferController.reject",
        "AssetTransferController.cancel",
        "TaskBatchController.batchDelete",
        "TaskController.analyzeExecution",
        "TaskController.batchDelete",
        "TaskController.killExecution",
        "TaskController.remove",
        // W40-8（r76 X-8）：改派重试是**写**面（把这次执行重投到另一台机器），
        // 属主校验由服务层 `assertCanWriteProjectAware`（ADMIN / 属主 / 项目
        // editor+，落 `task:write` 证）执行，其后紧跟 `assertCanOperate` 保留
        // 执行类写面的 viewer 拒绝口径（落 `task:operate` 证）。
        // ⚠️ 只留 assertCanOperate 会 500：ownership 要的是 'write' 证据，
        // 而 assertCanOperate 落的是 'operate'（ADR-013）。
        "TaskController.retryExecution",
        "TaskController.rollback",
        "TaskController.rollbackToVersion",
        "TaskController.suggestSchedule",
        "TaskController.update",
        "TaskController.updateGlue",
      ].sort(),
    );
  });

  it("声明与落证对账：每个受强制的 resource 都真的有对应种类的落证方", () => {
    // A2-B: 声明 ownership 却没人落 'write' 证 → 该端点上线即 500；反向删掉
    // service 里的落证调用而保留声明 → 同样 500。本断言让这两种漂移在 CI 就红。
    const recorders = collectRecorders();
    // 规模下界：扫描器一旦失效（路径/正则写错）会静默变永真断言
    expect(recorders.size).toBeGreaterThanOrEqual(4);
    expect([...recorders].sort()).toEqual(
      expect.arrayContaining([
        "application:write",
        "event-subscription:write",
        "task:operate",
        "task:write",
      ]),
    );

    const missing = endpoints
      .filter((e) => e.writeGuard?.scope === "ownership")
      .filter((e) => !recorders.has(`${e.writeGuard!.resource}:write`))
      .map(
        (e) =>
          `${e.id}: 声明 ownership(resource='${e.writeGuard!.resource}') 但源码中无对应的 write 落证方`,
      )
      .concat(
        endpoints
          .filter((e) => e.writeGuard?.scope === "project-role")
          .filter((e) => !recorders.has(`${e.writeGuard!.resource}:operate`))
          .map(
            (e) =>
              `${e.id}: 声明 project-role(resource='${e.writeGuard!.resource}') 但源码中无对应的 operate 落证方`,
          ),
      );

    expect(missing).toEqual([]);
  });

  it("project-role 端点清单钉死（弱于 ownership：只拒 viewer，不校验属主）", () => {
    // 与上一断言同源：这里登记的是「已确认**没有**属主校验」的执行类写面
    // （ADR-013：trigger/pause/resume 的宽松语义待产品拍板后收紧）。新端点
    // 挂上 project-role 会让本断言红，强制说明为什么此处不做属主校验。
    const ids = endpoints
      .filter((e) => e.writeGuard?.scope === "project-role")
      .map((e) => e.id)
      .sort();

    expect(ids).toEqual(
      [
        "TaskBatchController.batchPause",
        "TaskBatchController.batchResume",
        "TaskBatchController.batchTrigger",
        "TaskController.batchPause",
        "TaskController.batchResume",
        "TaskController.batchTrigger",
        "TaskController.pause",
        "TaskController.resume",
        "TaskController.trigger",
        // FEAT-21：webhook 管理（enable/rotate/disable）——同 trigger 的 operate 口径
        //（service 内 assertCanOperate；属主收紧随 ADR-013 一并拍板）。
        "TaskController.webhookDisable",
        "TaskController.webhookEnable",
        "TaskController.webhookRotate",
        // R203-A1：DAG 根节点触发与 trigger 同一执行面口径——service.trigger
        // 内 assertCanOperate 拒 viewer 并落 task:operate 证据；控制器已收口为
        // 仅 JwtAuthGuard + handler @WriteGuard(project-role)，无角色声明共存。
        // 属主收紧随 ADR-013 拍板。
        "TaskDagChainController.triggerRoots",
      ].sort(),
    );
  });
});
