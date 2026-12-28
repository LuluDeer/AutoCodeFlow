/**
 * R40-S6：凭据保管库页面局部 api 模块。
 *
 * 为什么放页面目录、不复用 `src/api/*`：与 app-authorizations 同口径——后端契约
 * 仍在冻结期，窄接口留在页面目录，契约一变只影响本切片，也不在共享 api 图里
 * 引入对未启用端点的依赖。
 *
 * reject 形态：client 响应拦截器把 reject 值统一成响应体本身（带可选 `errorCode` /
 * `message` / `__status` / `__toastedByClient` 标记），页面 catch 用 `getErrMsg` /
 * `showApiError` 归一，见 utils/error.ts。
 */
import { client } from '../../api/client';
import type {
  CreateCredentialBody,
  CreateGrantBody,
  CredentialGrant,
  CredentialGrantPage,
  CredentialKind,
  CredentialPage,
  CredentialStatusFilter,
  RevokeCredentialBody,
  RotateCredentialBody,
  UserCredential,
} from './types';

/** 列表分页 + 服务端过滤参数（后端 SQL 过滤；kind/status 缺省 = 不限）。 */
export interface CredentialListParams {
  page: number;
  pageSize: number;
  kind?: CredentialKind;
  status?: CredentialStatusFilter;
}

export const myCredentialsApi = {
  /** 分页列出本人凭据（掩码读面）。失败态由页面渲染成错误块，列表请求跳过全局 toast。 */
  list(
    params: CredentialListParams,
    signal?: AbortSignal,
  ): Promise<CredentialPage> {
    return client.get<CredentialPage>('/me/credentials', {
      params,
      signal,
      skipGlobalToast: true,
    });
  },

  /** 分页列出某份凭据的授权记录（含已撤销历史；SQL 分页，失败态由抽屉自行渲染）。 */
  listGrants(
    credentialId: string,
    params: { page: number; pageSize: number },
    signal?: AbortSignal,
  ): Promise<CredentialGrantPage> {
    return client.get<CredentialGrantPage>(
      `/me/credentials/${encodeURIComponent(credentialId)}/grants`,
      { params, signal, skipGlobalToast: true },
    );
  },

  /** 新建凭据；响应只有掩码元数据，不含明文。 */
  create(body: CreateCredentialBody): Promise<UserCredential> {
    return client.post<UserCredential>('/me/credentials', body);
  },

  /** 轮换凭据：版本 +1、refreshState 回 none；已撤销行按不存在同形报错。 */
  rotate(id: string, body: RotateCredentialBody): Promise<UserCredential> {
    return client.post<UserCredential>(
      `/me/credentials/${encodeURIComponent(id)}/rotate`,
      body,
    );
  },

  /** 撤销凭据（终态，204）；重复撤销幂等。 */
  revoke(id: string, body?: RevokeCredentialBody): Promise<void> {
    return client.post<void>(
      `/me/credentials/${encodeURIComponent(id)}/revoke`,
      body ?? {},
    );
  },

  /** 签发一条授权。 */
  createGrant(
    credentialId: string,
    body: CreateGrantBody,
  ): Promise<CredentialGrant> {
    return client.post<CredentialGrant>(
      `/me/credentials/${encodeURIComponent(credentialId)}/grants`,
      body,
    );
  },

  /** 撤销一条授权（终态，204）；重复撤销幂等。 */
  revokeGrant(credentialId: string, grantId: string): Promise<void> {
    return client.delete<void>(
      `/me/credentials/${encodeURIComponent(credentialId)}/grants/${encodeURIComponent(grantId)}`,
    );
  },
};
