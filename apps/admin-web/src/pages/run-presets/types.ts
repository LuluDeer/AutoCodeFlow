/**
 * W4-3：运行预设前端契约类型（对齐后端 `modules/run-presets`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；不在此处复制后端错误码分片。
 */

/** 参数字段类型封闭枚举（与后端 `PRESET_PARAM_TYPES` 对齐）。 */
export type PresetParamType =
  | 'text'
  | 'number'
  | 'select'
  | 'boolean'
  | 'textarea';

/** 单条参数模式（对齐后端 `PresetParamSchema`）。 */
export interface PresetParamSchema {
  name: string;
  label: string;
  type: PresetParamType;
  required?: boolean;
  defaultValue?: unknown;
  options?: string[];
  pattern?: string;
  min?: number;
  max?: number;
  maxLength?: number;
}

/** 目标类型（对齐后端 `PRESET_TARGET_KINDS`）。 */
export type PresetTargetKind = 'sop' | 'task_template';

/** 可见性（对齐后端 `PRESET_VISIBILITIES`）。 */
export type PresetVisibility = 'private' | 'team';

/** 预设列表行 / 详情视图（对齐后端 `RunPresetView`）。 */
export interface RunPreset {
  id: string;
  name: string;
  description: string | null;
  targetKind: PresetTargetKind;
  targetId: string;
  paramsSchema: PresetParamSchema[];
  values: Record<string, unknown>;
  visibility: PresetVisibility;
  ownerUserId: number;
  createdAt: string;
  updatedAt: string;
}

/** 运行结果（对齐后端 `RunPresetRunResult`）。 */
export interface RunPresetRunResult {
  kind: 'sop_assignment' | 'task';
  id: string;
}

/** 保存预设请求体（对齐 `CreateRunPresetDto`）。 */
export interface CreateRunPresetPayload {
  name: string;
  description?: string;
  targetKind: PresetTargetKind;
  targetId: string;
  paramsSchema: PresetParamSchema[];
  values: Record<string, unknown>;
  visibility?: PresetVisibility;
}

/** 局部更新请求体（对齐 `UpdateRunPresetDto`）。 */
export type UpdateRunPresetPayload = Partial<Omit<CreateRunPresetPayload, 'targetKind' | 'targetId'>>;

/** 列表查询参数（对齐 `ListRunPresetsQueryDto`）。 */
export interface RunPresetListQuery {
  targetKind?: PresetTargetKind;
  targetId?: string;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

/** 触发执行请求体（对齐 `RunPresetRunDto`）。 */
export interface RunPresetRunPayload {
  values?: Record<string, unknown>;
  executorId?: string;
  executorAddress?: string;
  name?: string;
}

/** 从目标扫描出的初始模式（对齐 `schemaTemplate` 响应）。 */
export interface SchemaTemplateResult {
  targetKind: PresetTargetKind;
  targetId: string;
  targetName: string;
  paramsSchema: PresetParamSchema[];
}

/** 计划最近一次执行结果（对齐后端 `SCHEDULE_LAST_STATUSES`）。 */
export type ScheduleLastStatus = 'triggered' | 'failed' | 'skipped';

/** 定时计划视图（对齐后端 `RunPresetScheduleView`）。 */
export interface RunPresetSchedule {
  id: string;
  presetId: string;
  cronExpression: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: ScheduleLastStatus | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 新建计划请求体（对齐 `CreateRunPresetScheduleDto`）。 */
export interface CreateSchedulePayload {
  presetId: string;
  cronExpression: string;
  enabled?: boolean;
}

/** 局部更新计划请求体（对齐 `UpdateRunPresetScheduleDto`）。 */
export type UpdateSchedulePayload = Partial<
  Pick<CreateSchedulePayload, 'cronExpression' | 'enabled'>
>;
