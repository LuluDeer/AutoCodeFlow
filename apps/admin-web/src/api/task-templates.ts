import type { components } from '../types/generated/api-types';
import { hasOwn, isJsonObject, splitStoredTemplateConfig } from '../utils/templateConfig';
import { TEMPLATE_MANIFEST_VERSION_RE } from '../utils/templateImport';
import { client } from './client';

/**
 * CORE-03：任务模板前端契约。config 是合法 CreateTaskDto 子集（后端落库前已校验），
 * 省略 name——实例化任务时由用户提供。key/五个官方模板与 mcp-server TASK_TEMPLATES 对齐。
 *
 * B-3（契约空壳修复）：本类型此前是手写 interface——后端 openapi 对该实体只
 * emit 空壳 schema（{"type":"object"}），生成类型 Record<string, never> 不可用，
 * 手写与后端的漂移无任何检测。响应 DTO（TaskTemplateResponseDto）落地后直接
 * 取生成类型：字段名逐一相同，无需映射；相对手写版仅多出 `createdBy?: string | null`
 * （后端一直返回，手写版漏记——这正是漂移检测失效的实例）。
 */
export type TaskTemplate = components['schemas']['TaskTemplateResponseDto'];

/**
 * `POST /task-templates/{id}/instantiate` 的 201 响应（创建出的任务最小面：
 * 标识/状态/触发字段）。此前该响应在 openapi 里零 schema，前端无法类型化。
 */
export type InstantiateTaskResult =
  components['schemas']['InstantiateTaskResponseDto'];

/** 创建自定义模板的请求体（生成层 CreateTaskTemplateDto 的别名，语义同源）。 */
export type CreateTaskTemplatePayload =
  components['schemas']['CreateTaskTemplateDto'];

/** PATCH /task-templates/:id 的局部更新请求体（生成层 UpdateTaskTemplateDto）。 */
export type UpdateTaskTemplatePayload =
  components['schemas']['UpdateTaskTemplateDto'];

/** POST /task-templates/import 的清单载荷（生成层 ImportTaskTemplateManifestDto）。 */
export type ImportTemplatePayload =
  components['schemas']['ImportTaskTemplateManifestDto'];

type ExportedDeclaration = Pick<components['schemas']['ImportTaskTemplateManifestDto'], 'version' | 'capabilities' | 'params' | 'entrypoints'>;
type ManifestCapability = components['schemas']['ImportTaskTemplateManifestDto']['capabilities'][number];
type ManifestParam = components['schemas']['ImportTaskTemplateManifestDto']['params'][string];

function isManifestCapability(value: unknown): value is ManifestCapability {
  return value === 'browser' || value === 'gui' || value === 'filesystem' || value === 'http';
}

/** 只镜像 API 清单导入的静态判据；不做路径规范化或文件系统校验。 */
function isManifestEntrypoint(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !value.includes('\0') &&
    !value.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..');
}

function isParamValue(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value));
}

/** 逐项投影旧的声明参数；可疑条目不进入新清单，业务 config.params 不经过这里。 */
function exportManifestParams(value: unknown): ExportedDeclaration['params'] {
  if (!isJsonObject(value)) return {};
  const params: Array<[string, ManifestParam]> = [];
  for (const [name, param] of Object.entries(value)) {
    if (!isJsonObject(param)) continue;
    const { type, required, title, description, default: fallback, options } = param;
    if (type !== 'string' && type !== 'number' && type !== 'boolean') continue;
    if (required !== undefined && typeof required !== 'boolean') continue;
    if (title !== undefined && typeof title !== 'string') continue;
    if (description !== undefined && typeof description !== 'string') continue;
    if (fallback !== undefined && (!isParamValue(fallback) || typeof fallback !== type)) continue;

    const projected: ManifestParam = { type };
    if (required !== undefined) projected.required = required;
    if (title !== undefined) projected.title = title;
    if (description !== undefined) projected.description = description;
    if (fallback !== undefined) projected.default = fallback;
    if (options !== undefined) {
      if (!Array.isArray(options)) continue;
      const values: unknown[] = [...options];
      if (values.length === 0 || !values.every(isParamValue)) continue;
      if (fallback !== undefined && !values.includes(fallback)) continue;
      projected.options = values;
    }
    params.push([name, projected]);
  }
  return Object.fromEntries(params);
}

function exportStoredDeclaration(value: unknown): Partial<ExportedDeclaration> {
  if (!isJsonObject(value)) return {};
  const version = hasOwn(value, 'version') ? value.version : undefined;
  const capabilities: unknown[] = hasOwn(value, 'capabilities') && Array.isArray(value.capabilities)
    ? [...value.capabilities] : [];
  const entrypoints: unknown[] = hasOwn(value, 'entrypoints') && Array.isArray(value.entrypoints)
    ? [...value.entrypoints] : [];
  return {
    version: typeof version === 'string' && TEMPLATE_MANIFEST_VERSION_RE.test(version) ? version : undefined,
    capabilities: capabilities.every(isManifestCapability) && new Set(capabilities).size === capabilities.length
      ? capabilities : [],
    params: hasOwn(value, 'params') ? exportManifestParams(value.params) : {},
    entrypoints: entrypoints.every(isManifestEntrypoint) ? entrypoints : [],
  };
}

/**
 * 把 DB 模板行拼成一份可被 `POST /task-templates/import` 接受的清单。
 *
 * 自定义导入行的内部 metadata.skillManifest 不是合法执行 config，故在导出
 * 副本中移除，并取回可识别的声明。旧行和官方种子使用既有默认值；entrypoints 只从声明
 * 读取，不从 config.entrypoint 推断。重新导入同名 key 仍被后端 409 拒绝（不覆盖）。
 */
export function buildTemplateExportManifest(
  tpl: TaskTemplate,
): Record<string, unknown> {
  const { config, skillManifest } = tpl.isOfficial
    ? { config: tpl.config, skillManifest: undefined }
    : splitStoredTemplateConfig(tpl.config);
  const declaration = exportStoredDeclaration(skillManifest);
  return {
    name: tpl.key,
    version: declaration.version ?? '1.0.0',
    description: tpl.description?.trim() || tpl.name,
    capabilities: declaration.capabilities ?? [],
    params: declaration.params ?? {},
    entrypoints: declaration.entrypoints ?? [],
    config,
  };
}

export const taskTemplatesApi = {
  // NETOPT-D P3: 与全站 api 层三元形态对齐（其余文件 signal 缺省时传 undefined）。
  list: (signal?: AbortSignal) =>
    client.get('/task-templates', signal ? { signal } : undefined) as Promise<
      TaskTemplate[]
    >,
  get: (id: string) => client.get(`/task-templates/${id}`) as Promise<TaskTemplate>,
  create: (data: CreateTaskTemplatePayload) =>
    client.post('/task-templates', data) as Promise<TaskTemplate>,
  remove: (id: string) => client.delete(`/task-templates/${id}`),
  /** 从模板一键建可运行任务：body 字段覆盖模板 config，至少需 name。 */
  instantiate: (id: string, body: Record<string, unknown>) =>
    client.post(`/task-templates/${id}/instantiate`, body) as Promise<InstantiateTaskResult>,
  /** 导入清单（manifest.json / registry 条目）落成一行自定义模板；key 冲突 409，不覆盖。 */
  importTemplate: (data: ImportTemplatePayload) =>
    client.post('/task-templates/import', data) as Promise<TaskTemplate>,
  /** 编辑自定义模板（名称/说明/分类/config；key、官方标记、属主不可改）。 */
  update: (id: string, data: UpdateTaskTemplatePayload) =>
    client.patch(`/task-templates/${id}`, data) as Promise<TaskTemplate>,
  /**
   * 导出模板为清单 JSON（`buildTemplateExportManifest`）并触发浏览器下载。
   * 后端没有独立导出端点：DB 行字段即导出事实源，清单元数据由前端补齐。
   */
  exportDefinition: (tpl: TaskTemplate): string => {
    const manifest = buildTemplateExportManifest(tpl);
    const blob = new Blob([JSON.stringify(manifest, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tpl.key || 'task-template'}-manifest.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return a.download;
  },
};
