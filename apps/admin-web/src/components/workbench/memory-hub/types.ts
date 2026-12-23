/**
 * R40-S3 · 记忆中心（memoryHub）前端类型。
 *
 * 与后端 DTO 对齐的轻量视图模型；生成物 OpenAPI 到位前不镜像手写 API 合同，
 * 字段以 camelCase 暴露，DB 列名不出现在本层。
 */

/** 记忆域封闭值域（与后端 memory.scope 同口径）。 */
export type DeskMemoryScope = 'private' | 'team' | 'role' | 'task';

/** 记忆种类（fact / episode / experience；聚合接口可能不下发，缺省按 fact 呈现）。 */
export type MemoryKind = 'fact' | 'episode' | 'experience';

/** 终态结果（episode / experience 可选）。 */
export type MemoryOutcome = 'succeeded' | 'failed' | 'cancelled';

/** GET /api/employee-desk/:employeeId/memories 聚合行。 */
export interface DeskMemoryItem {
  id: string;
  employeeId: string;
  scope: DeskMemoryScope;
  content: string;
  sensitivity: string;
  createdAt: string;
  updatedAt: string;
  ttlAt: string | null;
  /** 聚合接口可能不下发；缺省时不渲染徽标。 */
  kind?: MemoryKind;
  tags?: string | null;
  outcome?: MemoryOutcome | null;
}

/** 聚合记忆分页信封。 */
export interface DeskMemoryList {
  data: DeskMemoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 经验条目行（GET /api/memory/experiences / POST /api/memory/experiences）。 */
export interface ExperienceItem {
  id: string;
  employeeId: string;
  content: string;
  outcome: MemoryOutcome | null;
  tags: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 经验条目分页信封。 */
export interface ExperiencePage {
  data: ExperienceItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** PATCH /api/memories/:id 请求体（只允许改本人 private 记忆）。 */
export interface UpdatePrivateMemoryBody {
  content?: string;
  sensitivity?: string;
  tags?: string;
}

/** POST /api/memory/experiences 请求体。 */
export interface CreateExperienceBody {
  employeeId: string;
  content: string;
  tags?: string;
  outcome?: MemoryOutcome;
}
