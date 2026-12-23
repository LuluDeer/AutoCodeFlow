import {
  isAppClientUsable,
  type AppClient,
} from "./entities/app-client.entity";

/**
 * 回调地址白名单的**纯判定**（无 DI / 无 IO / 可单测）。
 *
 * ## 为什么是「精确字符串相等」而不是前缀或通配
 *
 * 回调地址是将来发放授权码的唯一出口（`/oauth/authorize` → `redirect_uri`）。
 * 一旦匹配规则放宽（前缀、通配、子域），攻击者只要注册 `https://a.com` 或
 * `https://a.com/cb`，就能把**别人的**授权码接走：开放重定向在这个面上等价于
 * 令牌分发。所以本文件只做两件事：
 *   ① 把「什么算合法回调地址」写成**唯一**一份判据（注册与匹配共用）；
 *   ② 匹配 = 逐字节相等。
 *
 * ## 规范化检查（`not_canonical`）是这条防线的关键
 *
 * `https://a.com/cb/../evil` 这类变形本身不等于任何已登记值，逐字节比对自然不
 * 命中；但**登记侧**若原样收下，将来匹配侧若做任何 `new URL()` 归一化再比较，
 * 就会命中 `https://a.com/evil`。两种做法要么放行变形、要么两侧口径不一致。
 * 故统一为：**两侧都只接受「已经是 WHATWG 规范形态」的字符串**
 * （`new URL(raw).href === raw`）。这一条同时挡掉：
 *   · `..` / `.` 相对段（规范化后会变短）
 *   · 大写主机名（规范化后 变小写）
 *   · 默认端口 `https://a.com:443/cb`（规范化后省略）
 *   · 空路径 `https://a.com`（规范化后补 `/`）
 * 任何「同一地址的另一种写法」在登记时就被拒，因此「逐字节相等」不会误伤
 * ——库里的值恒为规范形态，请求里的值也必须先过同一条判据。
 *
 * ## 明确拒绝的形态
 *
 * - 非 https（含 http / 自定义 scheme）——`not_https`。
 * - 含 `*`（通配写法）——`wildcard_not_allowed`。
 * - 含 fragment（`#...`，浏览器端不发给服务端，等于把参数丢进黑洞）——`has_fragment`。
 * - 含 userinfo（`https://user:pw@a.com/cb`，钓鱼展示）——`has_userinfo`。
 * - 超长 / 空 / 非字符串。
 */

/** 单个应用允许登记的回调地址数量上限。 */
export const MAX_REDIRECT_URIS = 10;

/** 单个回调地址长度上限（对照浏览器/常见网关的现实上限）。 */
export const MAX_REDIRECT_URI_LENGTH = 2048;

/** 判据的失败原因（稳定枚举，可进错误码参数与测试断言）。 */
export type RedirectUriRejection =
  | "not_a_string"
  | "blank"
  | "too_long"
  | "wildcard_not_allowed"
  | "invalid_url"
  | "not_https"
  | "has_userinfo"
  | "has_fragment"
  | "not_canonical";

export type RedirectUriAccepted = { ok: true; uri: string };
export type RedirectUriRejected = { ok: false; reason: RedirectUriRejection };
export type RedirectUriCheck = RedirectUriAccepted | RedirectUriRejected;

/**
 * 显式类型守卫（**不是**啰嗦写法）。
 *
 * 本仓 `tsconfig` 的 `strictNullChecks: false`（见 `tsconfig.json` 头注，由
 * `check-strictness.mjs` 钉住），在这个设置下「按字面量判别属性自动收窄」
 * 不成立——`if (!checked.ok)` 之后 `checked.reason` 仍被判为不存在
 * （实测 TS2339）。自定义守卫可以无条件收窄，语义与判别联合一致。
 */
export function isRedirectUriRejected(
  check: RedirectUriCheck,
): check is RedirectUriRejected {
  return check.ok === false;
}

/**
 * 校验单条回调地址并返回**规范形态**。
 *
 * 只修剪首尾空白（用户从文档里复制粘贴的常见噪声），其余任何差异都拒——
 * 见文件头「规范化检查」。
 */
export function checkRedirectUri(raw: unknown): RedirectUriCheck {
  if (typeof raw !== "string") return { ok: false, reason: "not_a_string" };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, reason: "blank" };
  if (trimmed.length > MAX_REDIRECT_URI_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  if (trimmed.includes("*")) {
    return { ok: false, reason: "wildcard_not_allowed" };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not_https" };
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "has_userinfo" };
  }
  if (url.hash !== "") return { ok: false, reason: "has_fragment" };
  if (url.href !== trimmed) return { ok: false, reason: "not_canonical" };
  return { ok: true, uri: trimmed };
}

export type RedirectUriListRejected = {
  ok: false;
  index: number;
  reason: RedirectUriRejection | "too_many" | "duplicate";
};
export type RedirectUriListCheck =
  { ok: true; uris: string[] } | RedirectUriListRejected;

/** 同 `isRedirectUriRejected`：`strictNullChecks: false` 下必须显式收窄。 */
export function isRedirectUriListRejected(
  check: RedirectUriListCheck,
): check is RedirectUriListRejected {
  return check.ok === false;
}

/**
 * 校验整份白名单：逐条走 `checkRedirectUri`，并额外拒绝**重复项**与超量。
 *
 * 重复项为什么拒：白名单是安全面，同一地址写两遍只会让人误以为「多一条更保险」；
 * 拒掉能让登记侧的状态可预测（行内容 = 用户看到的列表）。
 */
export function checkRedirectUriList(
  raw: readonly unknown[],
): RedirectUriListCheck {
  if (raw.length > MAX_REDIRECT_URIS) {
    return { ok: false, index: MAX_REDIRECT_URIS, reason: "too_many" };
  }
  const uris: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const checked = checkRedirectUri(raw[i]);
    if (isRedirectUriRejected(checked)) {
      return { ok: false, index: i, reason: checked.reason };
    }
    if (uris.includes(checked.uri)) {
      return { ok: false, index: i, reason: "duplicate" };
    }
    uris.push(checked.uri);
  }
  return { ok: true, uris };
}

/**
 * 精确匹配：`candidate` 是否**逐字节等于**已登记白名单里的某一项。
 *
 * 只做相等比较——不 `startsWith`、不大小写折叠、不归一化。空白名单恒不匹配
 * （空集不构成任何授权，对齐 `capability-scope.gate.ts` 的同一纪律）。
 */
export function matchesRedirectUri(
  registered: readonly string[],
  candidate: string,
): boolean {
  if (registered.length === 0) return false;
  return registered.some((uri) => uri === candidate);
}

/** 回调判定结果（将来 `/oauth/authorize` 的唯一入口判据）。 */
export type RedirectDecision =
  | { allowed: true; redirectUri: string }
  | {
      allowed: false;
      reason:
        | "unknown_client"
        | "client_revoked"
        | "invalid_redirect_uri"
        | "unregistered_redirect_uri";
      /** 校验细节（`invalid_redirect_uri` 时给出具体拒绝原因）。 */
      detail?: RedirectUriRejection;
    };

/**
 * 「这个应用能不能把授权码投递到这个地址」——**唯一**判定点。
 *
 * 顺序刻意固定：先判客户端活性（撤销即拒，与回调地址是否登记无关），再判地址
 * 合法性，最后判是否在白名单里。三步都 fail-closed，没有任何「未知就放行」分支。
 */
export function decideRedirect(
  client: Pick<AppClient, "status" | "revokedAt" | "redirectUris">,
  candidate: unknown,
): RedirectDecision {
  if (!isAppClientUsable(client)) {
    return { allowed: false, reason: "client_revoked" };
  }
  const checked = checkRedirectUri(candidate);
  if (isRedirectUriRejected(checked)) {
    return {
      allowed: false,
      reason: "invalid_redirect_uri",
      detail: checked.reason,
    };
  }
  if (!matchesRedirectUri(client.redirectUris ?? [], checked.uri)) {
    return { allowed: false, reason: "unregistered_redirect_uri" };
  }
  return { allowed: true, redirectUri: checked.uri };
}
