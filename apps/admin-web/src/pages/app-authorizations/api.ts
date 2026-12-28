/**
 * R39：第三方应用授权的前端窄契约（同意页 + 我的授权）。
 *
 * 为什么单独放一个页面局部 api 模块、不复用 src/api/* 共享模块：本轮授权码流程
 * 只有这两页消费，后端契约仍在冻结期；把窄接口留在页面目录里，契约一变只影响
 * 本切片，也不会让共享 api 图多出一条对未启用端点的依赖。
 *
 * 错误语义：后端失败返回 JSON 错误体（顶层 errorCode），api/client.ts 的响应拦截器
 * 把 reject 值统一成响应体本身——所以页面 catch 到的是 { errorCode, message, params }
 * 而不是 AxiosError，见 api/client.ts 的 reject 形态说明。
 */
import { client } from '../../api/client';

/** GET /oauth/authorize 的查询口径（与后端参数名逐字对齐，便于排障时对照日志）。 */
export interface AuthorizeQuery {
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope: string;
  state?: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

/** 授权请求里的一条权限：label 由后端给（前端不维护权限词表，避免两侧漂移）。 */
export interface ScopeGrant {
  key: string;
  label: string;
}

/** 同意页展示所需的授权请求快照。 */
export interface AuthorizeView {
  appName: string;
  clientId: string;
  redirectUri: string;
  state?: string;
  scopes: ScopeGrant[];
  riskNotes: string[];
}

export type AuthorizeDecision = 'allow' | 'deny';

/** POST /oauth/authorize 的请求体（决定 + 原样回传的 PKCE 挑战）。 */
export interface DecisionBody {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state?: string;
  codeChallenge: string;
  decision: AuthorizeDecision;
}

/** 我的授权列表行；revokedAt 非空即「已撤销」，此时不再提供撤销动作。 */
export interface MyAuthorizationItem {
  id: string;
  appName: string;
  clientId: string;
  scopes: string[];
  grantedAt: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

export interface MyAuthorizationList {
  items: MyAuthorizationItem[];
  total: number;
}

export const appAuthzApi = {
  loadConsent(query: AuthorizeQuery, signal?: AbortSignal): Promise<AuthorizeView> {
    // skipGlobalToast：失败态由页面自己渲染成「不可继续」的原因说明，再叠一条全局
    // toast 只会把同一件事说两遍。
    return client.get<AuthorizeView>('/oauth/authorize', {
      params: {
        client_id: query.clientId,
        redirect_uri: query.redirectUri,
        response_type: query.responseType,
        scope: query.scope,
        state: query.state,
        code_challenge: query.codeChallenge,
        code_challenge_method: query.codeChallengeMethod,
      },
      signal,
      skipGlobalToast: true,
    });
  },

  /** 提交允许/拒绝；成功返回应用侧回跳地址，由页面交给浏览器整页跳转。 */
  submitDecision(body: DecisionBody): Promise<{ redirectTo: string }> {
    return client.post<{ redirectTo: string }>('/oauth/authorize', body, { skipGlobalToast: true });
  },

  /**
   * 我的授权（服务端分页：后端 pageSize 默认 20、上限 100，不给参数会静默丢行）。
   * 返回信封是 { list, items, total, ... } 的双键形态，这里只取前端用得到的两个键。
   */
  listAuthorizations(
    params: { page: number; pageSize: number },
    signal?: AbortSignal,
  ): Promise<MyAuthorizationList> {
    return client.get<MyAuthorizationList>('/me/authorizations', {
      params,
      signal,
      skipGlobalToast: true,
    });
  },

  /** 撤销：后端 204 无正文，前端按 row.id 置已撤销态。 */
  revokeAuthorization(id: string): Promise<void> {
    return client.delete<void>(`/me/authorizations/${encodeURIComponent(id)}`);
  },
};
