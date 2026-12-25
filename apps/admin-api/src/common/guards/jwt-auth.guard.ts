import {
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGuard } from "@nestjs/passport";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { isApiKeyUser } from "../interfaces/auth-user.interface";

/**
 * AUTH-03: bearer credentials with this prefix are dispatched to the API-Key
 * validation branch instead of passport-jwt. Every platform key starts with
 * `acf_`; JWTs are base64 segments and can never start with this prefix.
 */
export const API_KEY_PREFIX = "acf_";

/**
 * AUTH-03: DI token for the API-Key branch implementation (provided by
 * ApiKeysModule, exported into app.module's injector where the global
 * APP_GUARD is registered).
 */
export const API_KEY_AUTH_FACADE = "API_KEY_AUTH_FACADE";

/**
 * AUTH-03: JWT-only surfaces. A request authenticated with an API Key is
 * refused on these path prefixes regardless of scope — a leaked key must
 * never be able to manage credentials (including its own) or touch the
 * account/session layer. Matched against the request path AFTER stripping
 * the global `api` prefix (and query string).
 *
 * SEC-KEY-CFG（本轮审计）：`config` 此前不在本表内，于是**任何 `manage`
 * scope 的 API Key 都能改系统配置**——api-key-scope.util 的矩阵是
 * method×path 的，`manage` 直接 `return { allowed: true }` 放行所有写；
 * 而 RolesGuard 补偿不了：ApiKeyUser 没有 role 字段，requiredRoles.includes
 * (undefined) 恒为 false。可写面包括 PUT /api/config（改 ai.openaiBaseUrl
 * 即把出站 AI 调用重定向到攻击者主机）、POST /config/executor-shared-token/
 * generate、配置回滚、DELETE /config/:key。
 * 该文件自身的注释声称「这类面不可达」，但只对原先列出的三个前缀成立；
 * 配置存储与凭据管理层同级敏感，一并纳入。
 */
export const JWT_ONLY_API_KEY_PATHS: readonly string[] = [
  "api-keys",
  "auth",
  "users",
  "config",
  // P0-1（应用注册表）：注册/撤销接入客户端等于铸造或停用「平台的对外身份」。
  // RolesGuard 虽然对 ApiKeyUser 恒拒（无 role 字段），但那是**字段缺失的副作用**
  // 而非显式裁定（见本文件 SEC-KEY-CFG 的同一结论）；把它并进本表后，任何
  // `acf_` 凭据打到这里直接 401，连作用域矩阵都不进。
  "app-clients",
  // R39 AUTHZ-P0-2/P0-3：凭据库与「我在授权谁」。控制器已逐请求显式拒 API Key，
  // 这里在守卫层再钉一次——凭据明文（主机白名单、轮换、授权下发）与授权关系
  // 都是**账号本体**语义，`acf_` 凭据不该具备，哪怕是别人的泄漏串。
  "me/credentials",
  "me/authorizations",
  // R40：以「人」或「管理面身份」为语义的新写面/读面，不向 acf_ API Key 开放。
  "employee-goals",
  "employee-delegations",
  "mcp-servers",
  "a2a-callbacks",
  "approval-center",
  "kb-shares",
  "incident-postmortems",
  "event-subscriptions",
  "agent-evals/candidates",
  "retention",
  "cost-attribution",
  "me/favorite-capabilities",
  "me/skill-hub/review-summary",
  "agent/subagents",
  "agent/deliveries",
  "oncall",
  "approval-im",
  "notification-prefs",
  "ai/ops",
  "agent-plan",
  "ai/llm-gateway",
  "change-ledger",
  "bulk-ops",
  "memory-governance",
  "employee-duty",
  "workbench-pins",
  "asset-transfers",
  "run-presets",
  "me/todo",
  // R43 Wave 6：企业场景新模块——委托关系、交接单、入职清单、回答反馈、全局搜索、
  // 团队提示词库、文档复审、隐私请求、会议纪要都是「人或管理面身份」语义；
  // 知识库网页导入是服务端出站抓取（SSRF 面），同样不向 acf_ API Key 开放。
  "approval-delegations",
  "shift-handoffs",
  "onboarding",
  "agent-feedback",
  "search",
  "prompt-templates",
  "kb-docs/ingest",
  "kb-docs/sources",
  "kb-doc-reviews",
  "privacy-requests",
  "meeting-notes",
  // R44 Wave 7：企业场景第二辑——公告/反馈/服务台/个人规则等均为「人或管理面身份」
  // 语义；内容护栏、合规巡检、评测集与文档评论同样是组织治理动作，不向 acf_ Key 开放。
  "announcements",
  "kb-ingest-schedules",
  "guardrails",
  "agent-evals",
  "shift-swaps",
  "user-feedback",
  "kb-comments",
  "service-requests",
  "compliance-checks",
  "personal-automations",
  "operation-quality",
  "kb-comment-annotations",
  "compliance-evidence",
  // R53 Wave 16 企业治理与员工场景面
  "scim",
  "executor-network-policies",
];

/** Extract the raw bearer credential from the Authorization header. */
export function extractBearerCredential(
  req: Record<string, any>,
): string | null {
  const header = req?.headers?.["authorization"];
  if (typeof header !== "string") return null;
  const [scheme, token] = header.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) return null;
  return token.trim();
}

/**
 * AUTH-03: normalize a request path for scope/exclusion matching — strips
 * the global `api` prefix (with or without a leading slash) and the query
 * string, so guards are independent of mount/prefix details.
 *
 * **CASE-01（审计 P2，2026-10-17）**：结果统一转小写。Express 的路由匹配
 * 默认 **大小写不敏感**（`caseSensitive: false`），所以 `POST /api/API-KEYS`
 * 会命中 `@Controller("api-keys")` 的处理器；而本函数此前按原样返回
 * `API-KEYS`，`isJwtOnlyPath` 拿它跟小写白名单比必然不匹配 → 该请求被
 * 判定为「非 JWT-only 面」，于是**持 API Key 也能打 api-keys / auth /
 * users / config 这些本该只认 JWT 的端点**（API Key 通常权限更低、更易
 * 泄漏，这正是 AUTH-03 要隔离的面）。转小写后两种写法归一到同一判据。
 */
export function normalizeApiPath(req: Record<string, any>): string {
  const raw: string = req?.path ?? req?.url ?? "";
  const noQuery = raw.split("?")[0];
  return noQuery
    .replace(/^\//, "")
    .replace(/^api\//i, "")
    .toLowerCase();
}

/** True when the normalized path lands on a JWT-only surface. */
export function isJwtOnlyPath(normalizedPath: string): boolean {
  return JWT_ONLY_API_KEY_PATHS.some(
    (p) => normalizedPath === p || normalizedPath.startsWith(`${p}/`),
  );
}

/**
 * A-03 global auth guard (JWT), extended by AUTH-03 with an API-Key branch:
 *
 * - @Public() routes pass untouched (callbacks / machine endpoints keep
 *   their existing auth — execution callback tokens, executor tokens, HMAC
 *   webhooks — and never reach either credential branch).
 * - `Authorization: Bearer acf_...` → API-Key validation
 *   (sha256 lookup + expiry/revocation + scope enforcement, req.user =
 *   { type:'apiKey', userId, scope, ... }).
 * - anything else → the original passport-jwt flow, unchanged
 *   (SSE ?ticket= short-lived ticket fallback included via the strategy extractor).
 *
 * The API-Key branch logic is injected as `apiKeyAuth` (provided by
 * ApiKeysModule) so this guard keeps zero TypeORM/direct-repo coupling and
 * existing guard-only test assemblies stay green (optional parameter).
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {
  constructor(
    private reflector: Reflector,
    // AUTH-03: optional — absent in legacy guard unit tests / passport-only paths.
    @Optional()
    @Inject(API_KEY_AUTH_FACADE)
    private apiKeyAuth?: ApiKeyAuthFacade,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const credential = extractBearerCredential(req);
    if (
      credential &&
      credential.startsWith(API_KEY_PREFIX) &&
      this.apiKeyAuth
    ) {
      return this.apiKeyAuth.authenticate(context, credential);
    }
    return (await super.canActivate(context)) as boolean;
  }

  handleRequest(err: any, user: any) {
    if (err || !user) {
      throw err || new UnauthorizedException("Invalid or expired token");
    }
    return user;
  }
}

/**
 * AUTH-03: decoupled API-Key authentication + scope enforcement contract.
 * Implemented in api-key-auth.helper.ts (ApiKeysModule provider).
 */
export interface ApiKeyAuthFacade {
  authenticate(context: ExecutionContext, credential: string): Promise<boolean>;
}

/** Shared 403 builder — denial message carries the current scope. */
export function apiKeyScopeDenied(reason: string): ForbiddenException {
  return new ForbiddenException(reason);
}

export { isApiKeyUser };
