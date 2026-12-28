/**
 * W4-2 「我的待办」API 客户端。
 *
 * 后端路由前缀 `/api/me/todo`（client baseURL 已含 /api，这里不再重复加）。
 */
import { client } from '../../api/client';
import type { MyTodoKind, MyTodoListResponse } from './types';

export interface ListMyTodoParams {
  kind?: MyTodoKind;
  limit?: number;
  offset?: number;
}

/** 聚合当前用户各类待办（分类过滤 + 分页）。 */
export function listMyTodo(
  params: ListMyTodoParams,
  signal?: AbortSignal,
): Promise<MyTodoListResponse> {
  return client.get<MyTodoListResponse>('/me/todo', { params, signal });
}
