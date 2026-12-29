/** 清单元数据里的参数声明（对齐后端 manifest.params 的 userConfig 形状）。 */
export interface ManifestParam {
  type?: string;
  title?: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  options?: unknown[];
  enum?: unknown[];
}

export interface TemplateManifestMeta {
  version?: string;
  capabilities?: string[];
  params?: Record<string, ManifestParam>;
  [key: string]: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 从模板 config.metadata.skillManifest 提取参数表；缺失/畸形返回 null。 */
export function readManifestParams(config: unknown): Record<string, ManifestParam> | null {
  if (!isPlainObject(config)) return null;
  const metadata = config.metadata;
  if (!isPlainObject(metadata)) return null;
  const manifest = metadata.skillManifest as TemplateManifestMeta | undefined;
  if (!manifest || !isPlainObject(manifest.params)) return null;
  return manifest.params as Record<string, ManifestParam>;
}

export type SupportedParamType = 'string' | 'number' | 'boolean' | 'select';

export type ManifestParamEntry = { name: string; param: ManifestParam; type: SupportedParamType };

/** 只把清单声明的 string/number/boolean（或 options/enum 的 select）渲染为表单控件。 */
export function normalizeParam(_name: string, raw: ManifestParam): SupportedParamType | null {
  const type = String(raw.type ?? 'string').toLowerCase();
  const options = raw.options ?? raw.enum;
  if (Array.isArray(options) && options.length > 0) return 'select';
  if (type === 'string' || type === 'number' || type === 'boolean') return type;
  return null;
}

function isPlainJsonMap(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** 读面 params 只作业务基线；不把它交给 Form，也不修改其中的值。 */
export function readStoredTemplateParams(config: unknown): Readonly<Record<string, unknown>> {
  if (!isPlainJsonMap(config)) return {};
  const params: unknown = Object.getOwnPropertyDescriptor(config, 'params')?.value;
  return isPlainJsonMap(params) ? { ...params } : {};
}

type ControlValue = string | number | boolean;

function isControlValue(value: unknown): value is ControlValue {
  return typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function toControlValue({ param, type }: ManifestParamEntry, value: unknown): ControlValue | undefined {
  if (!isControlValue(value)) return undefined;
  if (type !== 'select') return typeof value === type ? value : undefined;

  // 与 ManifestParamsFields 的 Select 对齐：选项的控件值是字符串，业务基线不是。
  const token = String(value);
  const options = param.options ?? param.enum ?? [];
  return options.some((option) => {
    const optionValue = isPlainObject(option) && 'value' in option ? option.value : option;
    return isControlValue(optionValue) && String(optionValue) === token;
  }) ? token : undefined;
}

function declaredDefault(param: ManifestParam): unknown {
  return hasOwn(param, 'default') ? param.default : undefined;
}

export function buildStructuredParamInitialValues(
  entries: readonly ManifestParamEntry[],
  stored: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const initial: Array<[string, ControlValue]> = [];
  for (const entry of entries) {
    const { name, param } = entry;
    const source = hasOwn(stored, name) ? stored[name] : declaredDefault(param);
    const value = toControlValue(entry, source);
    if (value !== undefined) initial.push([name, value]);
  }
  return Object.fromEntries(initial);
}

/** 后端整份替换 params：有变化才附上合并后的业务基线，没有变化就继续使用模板配置。 */
export function buildStructuredParamOverlay(
  entries: readonly ManifestParamEntry[],
  stored: Readonly<Record<string, unknown>>,
  values: Record<string, unknown> | undefined,
  isTouched: (name: string) => boolean,
): Record<string, unknown> {
  const delta: Array<[string, unknown]> = [];
  for (const entry of entries) {
    const { name, param, type } = entry;
    const hasStored = hasOwn(stored, name);
    const source = hasStored ? stored[name] : declaredDefault(param);
    if (!isTouched(name)) {
      if (!hasStored && toControlValue(entry, source) !== undefined) delta.push([name, source]);
      continue;
    }

    const value = values && hasOwn(values, name) ? values[name] : undefined;
    const next = type === 'number' && value === null ? null : toControlValue(entry, value);
    // Select 清空是 undefined，不删除业务值，也不补回刚清掉的声明默认值。
    if (next === undefined) continue;
    // 选回同一个 token 不改变初值的 JSON 类型；只有不同的选项发送 Select 字符串。
    const effective = type === 'select' && next === toControlValue(entry, source) ? source : next;
    if (!hasStored || effective !== source) delta.push([name, effective]);
  }
  return delta.length > 0 ? { ...stored, ...Object.fromEntries(delta) } : {};
}

/** 把 params 表单值整体作为任务 params 覆盖项，保证 instantiated task payload 合法。 */
export function buildInstantiateOverlay(
  name: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const overlay: Record<string, unknown> = { name };
  if (Object.keys(params).length > 0) overlay.params = params;
  return overlay;
}
