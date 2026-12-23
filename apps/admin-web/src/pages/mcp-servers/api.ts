/**
 * R40-W2：入站 MCP 服务器管理面局部 api 模块。
 *
 * 契约冻结期窄接口留在页面目录（与 my-credentials / app-authorizations 同口径），
 * 契约一变只影响本切片，不在共享 api 图里引入对未启用端点的依赖。
 *
 * reject 形态：client 响应拦截器把 reject 值统一成响应体本身（带可选 `errorCode` /
 * `message` / `__status` / `__toastedByClient` 标记），页面 catch 用 `getErrMsg` /
 * `showApiError` 归一，见 utils/error.ts。
 */
import { client } from '../../api/client';
import type {
  CreateMcpClientBody,
  McpClientListParams,
  McpClientPage,
  McpClientView,
  McpConnectResult,
  McpInvokeResult,
  UpdateMcpClientBody,
} from './types';

export const mcpServersApi = {
  /** 分页列出 MCP 服务器（状态 / 名称过滤；列表失败由页面渲染错误块）。 */
  list(
    params: McpClientListParams,
    signal?: AbortSignal,
  ): Promise<McpClientPage> {
    return client.get<McpClientPage>('/mcp-servers', {
      params,
      signal,
      skipGlobalToast: true,
    });
  },

  /** 服务器详情（脱敏读面，含 toolsCache）。 */
  detail(id: string, signal?: AbortSignal): Promise<McpClientView> {
    return client.get<McpClientView>(`/mcp-servers/${encodeURIComponent(id)}`, {
      signal,
      skipGlobalToast: true,
    });
  },

  /** 登记新服务器。 */
  create(body: CreateMcpClientBody): Promise<McpClientView> {
    return client.post<McpClientView>('/mcp-servers', body);
  },

  /** 更新服务器；未给字段保持原值。 */
  update(id: string, body: UpdateMcpClientBody): Promise<McpClientView> {
    return client.patch<McpClientView>(
      `/mcp-servers/${encodeURIComponent(id)}`,
      body,
    );
  },

  /** 删除服务器（并清理对应 secret）。 */
  remove(id: string): Promise<void> {
    return client.delete<void>(`/mcp-servers/${encodeURIComponent(id)}`);
  },

  /** 测试连接并刷新工具清单缓存，返回结构化结果。 */
  connect(id: string): Promise<McpConnectResult> {
    return client.post<McpConnectResult>(
      `/mcp-servers/${encodeURIComponent(id)}/connect`,
    );
  },

  /** 管理员手动试调工具。 */
  invoke(
    id: string,
    body: { toolName: string; args?: Record<string, unknown> },
  ): Promise<McpInvokeResult> {
    return client.post<McpInvokeResult>(
      `/mcp-servers/${encodeURIComponent(id)}/invoke`,
      body,
    );
  },
};
