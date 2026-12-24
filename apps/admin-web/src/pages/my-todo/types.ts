/**
 * W4-2 「我的待办」聚合页类型（与后端 `MyTodoListResult` 出参对齐）。
 */

export type MyTodoKind =
  | 'approval'
  | 'delegation'
  | 'work_item'
  | 'credential_expiry'
  | 'subscription_dead_letter'
  | 'transfer';

export type MyTodoSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface MyTodoItem {
  kind: MyTodoKind;
  id: string;
  title: string;
  severity: MyTodoSeverity;
  dueAt: string | null;
  sourceId: string;
  actionUrl: string;
  meta: Record<string, unknown>;
}

export interface MyTodoPartialError {
  source: string;
  message: string;
}

export interface MyTodoListResponse {
  items: MyTodoItem[];
  total: number;
  counts: Partial<Record<MyTodoKind, number>>;
  degradedSources: string[];
  partialErrors: MyTodoPartialError[];
}
