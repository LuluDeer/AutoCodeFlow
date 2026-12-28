import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type {
  ApiKeyPrincipalKind,
  ApiKeyScope,
} from "../api-keys/entities/api-key.entity";
import {
  A2A_SUPPORTED_PROTOCOL_VERSIONS,
  A2A_VERSION_HEADER,
} from "./a2a.constants";

/**
 * A2A 鉴权与版本协商的**纯判定层**（无 IO，单测直接驱动）。
 *
 * ## 为什么不新造令牌
 *
 * 外部调用方复用的就是既有 `acf_<64hex>` API Key：sha256 查表、吊销、过期、
 * 属主失活全部由 `ApiKeysService.authenticate` 负责（`api-key-auth.helper.ts`
 * 的 6 步链里第 2–4 步与 R32-A4 的属主闸）。本文件只补两件事：
 *   1. **扩展域词表**判定（`a2a:task:create|read|cancel`），与 `task:trigger` /
 *      `task:logs` 同一套 `api_keys.scopes` 空格分隔机制；
 *   2. **版本协商**（`A2A-Version` 头）——不认识就明确拒绝并回支持区间。
 *
 * ## 为什么不用 `manage` 粗桶直接放行
 *
 * `manage` 覆盖全部写端点（删任务、改执行器、改凭据除外的所有写面）。一个只该
 * 派活的 CI/业务系统拿到它，等于把整个控制面交出去。故 A2A 端点只认能力词，
 * **不看** scope 三档：readonly 的 key 只要带 `a2a:task:create` 就能派活，
 * 而 manage 的 key 不带该词照样 403。这条取舍写进卡片与文档，外部可预期。
 */

/** 挂在 request 上的 A2A 调用方主体（controller 只读它，不自己解凭据）。 */
export interface A2aPrincipal {
  /** `api_keys.id` —— 幂等作用域与归因的键。 */
  apiKeyId: number;
  /** key 属主（`api_keys.user_id`）——授权链沿用它，不引入第四档身份。 */
  userId: number;
  /** 展示前缀（`acf_xxxx` 前 8 字符），进审计。 */
  keyPrefix: string;
  /** 旧的 scope 三档（只用于展示/日志，不参与 A2A 判定）。 */
  scope: ApiKeyScope;
  /** `api_keys.scopes` 解析出的词表。 */
  words: readonly string[];
  /**
   * 调用方主体类别（`api_keys.principal_kind`，R38 P0-4）：`user` / `system` / `agent`。
   * 归因到具体 agent 时配合 `agentRef`；旧调用方恒为 `user`。
   */
  principalKind: ApiKeyPrincipalKind;
  /** 外部集成方标识（仅 `principalKind=agent` 非空；`user`/`system` 为 null）。 */
  agentRef: string | null;
}

/** request 上的字段名（导出供测试与 controller 共用，避免两处字符串漂移）。 */
export const A2A_PRINCIPAL_REQUEST_KEY = "a2aPrincipal";

/** 能力词判定：精确词匹配（不做前缀/通配——词表只有明列的那些）。 */
export function hasA2aWord(
  words: readonly string[] | null | undefined,
  word: string,
): boolean {
  if (!words || words.length === 0) return false;
  return words.includes(word);
}

/**
 * controller 取主体的唯一入口：缺席即 401（fail-closed）。
 *
 * 为什么不是 `req.a2aPrincipal!`：守卫缺席（模块装配漏了 @UseGuards）时那会是
 * undefined，随后在业务层炸成 500——而正确答案是「未认证」401。让这条路径只有
 * 一个出口，装配漏挂也只会 401，不会变成信息量更少的 500。
 */
export function requireA2aPrincipal(req: unknown): A2aPrincipal {
  const principal = readA2aPrincipal(req);
  if (!principal) throw new AppError(ErrorCode.API_KEY_INVALID);
  return principal;
}

/** 从 request 读已认证的 A2A 主体（缺席即未认证，调用方 fail-closed）。 */
export function readA2aPrincipal(req: unknown): A2aPrincipal | null {
  if (!req || typeof req !== "object") return null;
  const value = (req as Record<string, unknown>)[A2A_PRINCIPAL_REQUEST_KEY];
  return value && typeof value === "object" ? (value as A2aPrincipal) : null;
}

/**
 * 版本协商：不认识的版本 → 400 `A2A_UNSUPPORTED_PROTOCOL_VERSION`。
 *
 * 头缺席 = 按当前版本处理（先能用再严格；P2-1 的区间协商留到真有第二个版本时）。
 * 头值可能是数组（重复头）——一律按「不认识」处理，不给歧义留口子。
 */
export function assertA2aProtocolVersion(
  headerValue: string | string[] | undefined | null,
): void {
  if (headerValue === undefined || headerValue === null) return;
  const declared = Array.isArray(headerValue)
    ? headerValue.join(",")
    : headerValue;
  const normalized = declared.trim();
  if (normalized.length === 0) return;
  if (A2A_SUPPORTED_PROTOCOL_VERSIONS.includes(normalized)) return;
  throw new AppError(ErrorCode.A2A_UNSUPPORTED_PROTOCOL_VERSION, {
    requested: normalized,
    supported: A2A_SUPPORTED_PROTOCOL_VERSIONS.join(" / "),
  });
}

/** 读取请求里的版本头（大小写不敏感；Nest 已把头名规范化成小写）。 */
export function readVersionHeader(req: unknown): string | string[] | undefined {
  if (!req || typeof req !== "object") return undefined;
  const headers = (req as { headers?: Record<string, unknown> }).headers;
  if (!headers) return undefined;
  const raw = headers[A2A_VERSION_HEADER];
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw))
    return raw.filter((v): v is string => typeof v === "string");
  return undefined;
}
