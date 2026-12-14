import { Injectable, Logger } from "@nestjs/common";
import type { AgentToolSpec } from "./tool-registry";

/**
 * 终态会话拒绝续跑时的统一文案（Agent 工具面 / 交互面共用）。
 *
 * 事实是「先判终态、再 appendStep」：拒绝路径零 step、零事件、零队列，
 * 所以消息**未写入**。旧文案「消息已落库」会让调用方以为内容还在，
 * 从而不再重试——这是假事实，必须改。
 */
export const rejectedTerminalReason = (status: string): string =>
  `会话已处于终态（${status}），消息未写入，不触发续跑`;

/**
 * P3：Agent 工具的执行体（设计文档 10 §调整1）。
 *
 * ## 为什么 in-process 而不是绕 HTTP 调自己的 API
 * 中台 Agent 就在 admin-api 进程内。若走 HTTP 调本机 3105：
 *   · 多一次序列化 + 一次网络往返 + 一次鉴权（纯浪费）；
 *   · 需要给 Agent 签发凭据——而 `JWT_ONLY_API_KEY_PATHS` 明确把
 *     `config` 面排除在 API Key 之外，Agent 用 API Key 根本碰不到
 *     system_configs（设计文档 10 §缺口2）。
 *
 * 因此本客户端直接调用 Service 层。这与 mcp-server 的设计同构——
 * 它的 handler 只做 `call(method, path, body)`，具体传输由注入的 `call`
 * 决定；这里 `call` 的实现是「路由到内部 service」而非 fetch。
 *
 * ## 装配范围（当前）
 * 声明在 `tool-registry.ts` 里的工具，除 `hardDisabled` 的审批类工具外，
 * 都由 `ToolBinderService.onModuleInit` 在进程内注册执行体——只读、触发、
 * 创建、部署、回滚都已接线。硬禁用工具由边界闸门在 `invoke` 之前拦截，
 * 不会走到这里；**任何走到这里的声明工具都必须有 handler**。
 *
 * 没有 handler 是装配缺陷（漏 register），不是「本阶段不支持」；如实返回
 * `isError: true`，不抛异常、不静默成功。文案只说事实（工具名 + tier +
 * 「未绑定执行体」），不再声称「只接了只读工具」这类会误导模型的阶段叙事。
 */

/** 工具调用结果。 */
export interface ApiCallResult {
  data: unknown;
  isError: boolean;
  errorMessage?: string;
}

/**
 * 只读工具的路由表：工具名 → 内部服务调用。
 *
 * 值是一个返回 `unknown` 的函数，由 `AgentApiClient` 在构造时注入依赖后
 * 绑定。这样做的理由：这些 service 属于不同模块，逐一注入会让
 * AgentModule 的依赖列表很长且随工具增长；用「注册表 + 懒解析」把增长
 * 点收在一处。
 */
/**
 * 执行体调用上下文（可选第二参）。
 *
 * 为什么是**可选**：取消通道不要求一次性改造全部 handler（现有 handler 多为
 * `(args) => …` 形态）。声明了 `ctx` 并检查
 * `ctx.signal.aborted` / 监听 `abort` 的 handler 会真正停下；未声明第二参
 * 的 handler 行为完全不变——**但也不会被取消**（Promise 无法被外部杀死，
 * 见 ToolExecutorService.execute 的残差注释）。
 */
export interface ToolInvokeContext {
  /** 取消信号：执行器超时时 abort；handler 应尽快停止副作用。 */
  signal?: AbortSignal;
  /**
   * 当前会话 id（P4 `get_tool_call_result` 需要按会话隔离查询）。
   *
   * 为什么必须由执行器传而不是从工具参数里取：工具参数是**模型可控**的，
   * 允许模型传 sessionId 就能读别的会话的工具结果（跨会话数据泄漏）。
   */
  sessionId?: string;
  /**
   * 同一次工具调用的确定性幂等键（`<sessionId>:<toolCallId>`，第 6 轮审计）。
   * handler 若要接服务端幂等面，用它在自己的业务面做「同键返回首次结果」。
   */
  idempotencyKey?: string;
  /**
   * P2-B：租约协调器注入的当前 fencing token（模型不可控，handler 不得从
   * 工具参数读取）。仅**单资源键**工具使用；多键工具暂不消费（见
   * `tool-resource-lease.ts` 的注入注释）。
   */
  fencingToken?: string;
  /**
   * 已批准请求上下文注入的**真实操作人**（不是 Agent 自述身份）。
   *
   * 仅用于必须落到「人」的写面（delete_application / get_my_project_roles）。
   * 缺失时这些工具如实报错——绝不伪造 `{id:0, role:ADMIN}`，也不返回空集
   * 假装查询成功。由审批/请求装配层在批准后的重放路径上填充。
   */
  actor?: {
    id: number;
    role: "admin" | "user";
    username?: string;
  };
  /**
   * 本次调用的确定性审批键（`<sessionId>:<toolName>:<argsDigest>`，由 executor
   * 经 `approvals.buildKey` 生成）。仅用于 handler 侧纵深防御门与本次已批准键
   * 做**相等**比对；**不可由模型注入**。
   */
  approvalKey?: string;
  /**
   * 本次调用已由 executor 领取的人工批准键（命中一次性授权或会话级授权时填）。
   *
   * 纵深防御门只在 `approvedApprovalKey === approvalKey` 时才对 `ask` 放行；
   * `deny` 依旧拒绝，缺失/不相等/装配缺失维持 fail-closed。handler **不得**
   * 据此跳过 deny，也不得自行读审批状态（避免第二个真相源）。
   */
  approvedApprovalKey?: string;
}

/**
 * 工具执行体。
 *
 * 第二参 `ctx` 可选：`(args) => …` 是合法实现（既有全部 handler 都是这种
 * 形态），改造是**逐工具增量**的，不是一次性要求。
 */
type ToolHandler = (
  args: Record<string, unknown>,
  ctx?: ToolInvokeContext,
) => Promise<unknown>;

@Injectable()
export class AgentApiClient {
  private readonly logger = new Logger(AgentApiClient.name);

  /** 工具名 → 执行体。未登记的工具视为装配遗漏（invoke 如实报错）。 */
  private readonly handlers = new Map<string, ToolHandler>();

  /**
   * 注册一个工具执行体。
   * 由 AgentModule 在引导时装配（见 agent.module.ts 的 onModuleInit）。
   */
  register(toolName: string, handler: ToolHandler): void {
    this.handlers.set(toolName, handler);
  }

  /** 已实现的工具名（供自检与「能力自述」使用）。 */
  implementedTools(): string[] {
    return [...this.handlers.keys()].sort();
  }

  /**
   * 执行一次工具调用。
   *
   * 未绑定执行体的声明工具返回 `isError: true` —— **不抛异常**（抛异常会让
   * 推理循环的 catch 分支把它当链路故障，收敛为 failed 会话；而「这条工具
   * 没有执行体」是模型可以换路径绕过的装配事实）。
   *
   * `ctx.signal` 是执行器超时后的取消信号：**透传**而非强制——handler 声明
   * 第二参就收得到，不声明就收不到（行为与改造前完全一致）。取消是
   * best-effort：JavaScript 无法从外部杀死一个已在执行的 Promise。
   */
  async invoke(
    spec: AgentToolSpec,
    args: Record<string, unknown> | null,
    ctx?: ToolInvokeContext,
  ): Promise<ApiCallResult> {
    const handler = this.handlers.get(spec.name);
    if (!handler) {
      return {
        data: null,
        isError: true,
        errorMessage:
          `工具 ${spec.name}（tier=${spec.tier}）在当前装配中没有绑定执行体：` +
          `这是内部装配遗漏，不是参数错误。请改用已绑定的工具，或说明需要人工介入。`,
      };
    }

    try {
      // ctx 含 AbortSignal，透传给接受第二参的 handler（不接受的无视之）。
      // 没有 ctx 时仍按**一参**调用：handler 的入参个数是既有契约，不能因为
      // 多传一个 undefined 就变（单测与 mock 断言都按一参写的）。
      const data = ctx
        ? await handler(args ?? {}, ctx)
        : await handler(args ?? {});
      return { data, isError: false };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Tool ${spec.name} failed: ${msg}`);
      return { data: null, isError: true, errorMessage: msg };
    }
  }
}
