import type {
  InstructionPromptBlockResult,
  ResolveWorkspaceInstructionsOptions,
  WorkspaceInstructionSessionLike,
} from "./workspace-instruction.util";

/**
 * Wave 45（W45-4）：工作区指令的运行时注入门面。
 *
 * 与 `private-memory-context.ts` 同风格的轻端口注册：
 * - `WorkspaceInstructionsModule.onModuleInit` 启动时自动登记默认端口（亦可由 `AgentModule` 显式覆盖）；
 * - `rebuildMessages()` 只需一行 `await resolveInstructionPromptBlock(session)`（或 `withWorkspaceInstructionPromptBlock`）；
 * - 强不变量：**严格 fail-open**——端口缺席、会话无匹配作用域或底层查询异常均回落空结果，绝不抛错打断会话重建。
 */

export interface WorkspaceInstructionRuntimePort {
  resolveInstructionPromptBlock(
    session: WorkspaceInstructionSessionLike | null | undefined,
    options?: ResolveWorkspaceInstructionsOptions,
  ): Promise<InstructionPromptBlockResult>;
}

export interface ResolveInstructionPromptBlockOptions extends ResolveWorkspaceInstructionsOptions {
  /** 可选：单次调用覆盖端口（优先于模块级默认端口；单测可免改全局状态）。 */
  port?: WorkspaceInstructionRuntimePort | null;
  /** 可选：端口异常时的告警回调（回调自身抛错也会被隔离）。 */
  onError?: (error: unknown) => void;
}

export interface WithWorkspaceInstructionPromptResult extends InstructionPromptBlockResult {
  content: string;
}

function emptyPromptBlock(): InstructionPromptBlockResult {
  return { block: null, sha256: null, matchedDocIds: [] };
}

let activePort: WorkspaceInstructionRuntimePort | null = null;

/** 登记进程内工作区指令运行时端口（传 null 清除）。 */
export function setWorkspaceInstructionRuntimePort(
  port: WorkspaceInstructionRuntimePort | null,
): void {
  activePort = port;
}

/** 仅当当前登记的端口就是 `port` 时才清除（避免多测试模块并发销毁误清）。 */
export function clearWorkspaceInstructionRuntimePort(
  port: WorkspaceInstructionRuntimePort,
): void {
  if (activePort === port) {
    activePort = null;
  }
}

/** 查询当前已登记的运行时端口（供诊断或测试断言）。 */
export function getWorkspaceInstructionRuntimePort(): WorkspaceInstructionRuntimePort | null {
  return activePort;
}

/**
 * 按会话解析工作区指令提示词块（确定性拼接 `user` / `project`、超长截断、严格 fail-open）。
 *
 * 返回 `{ block: string | null, sha256: string | null, matchedDocIds: string[] }`。
 */
export async function resolveInstructionPromptBlock(
  session: WorkspaceInstructionSessionLike | null | undefined,
  options: ResolveInstructionPromptBlockOptions = {},
): Promise<InstructionPromptBlockResult> {
  if (!session) return emptyPromptBlock();
  const port = options.port !== undefined ? options.port : activePort;
  if (!port || typeof port.resolveInstructionPromptBlock !== "function") {
    return emptyPromptBlock();
  }

  try {
    const resolved = await port.resolveInstructionPromptBlock(session, {
      maxBytes: options.maxBytes,
    });
    if (!resolved || typeof resolved.block !== "string" || !resolved.block) {
      return emptyPromptBlock();
    }
    return {
      block: resolved.block,
      sha256: typeof resolved.sha256 === "string" ? resolved.sha256 : null,
      matchedDocIds: Array.isArray(resolved.matchedDocIds)
        ? resolved.matchedDocIds.filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          )
        : [],
    };
  } catch (error) {
    try {
      options.onError?.(error);
    } catch {
      // 吞掉观测回调异常，严格维持 fail-open。
    }
    return emptyPromptBlock();
  }
}

/**
 * 便捷包装：在 `rebuildMessages()` 中一行把工作区指令拼到 system 提示词尾部。
 * 无命中或失败时原样返回 `baseSystemContent`。
 */
export async function withWorkspaceInstructionPromptBlock(
  session: WorkspaceInstructionSessionLike | null | undefined,
  baseSystemContent: string,
  options: ResolveInstructionPromptBlockOptions = {},
): Promise<WithWorkspaceInstructionPromptResult> {
  const result = await resolveInstructionPromptBlock(session, options);
  if (!result.block) {
    return { ...result, content: baseSystemContent };
  }
  const content = baseSystemContent
    ? `${baseSystemContent}\n\n${result.block}`
    : result.block;
  return { ...result, content };
}
