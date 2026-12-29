export function isJsonObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** 从已读取的模板 config 分离内部清单声明；不修改原对象，也不用来清洗用户提交。 */
export function splitStoredTemplateConfig(storedConfig: Record<string, unknown>): {
  config: Record<string, unknown>;
  skillManifest?: unknown;
} {
  const metadata = isJsonObject(storedConfig) && hasOwn(storedConfig, 'metadata')
    ? storedConfig.metadata : undefined;
  if (!isJsonObject(metadata) || !hasOwn(metadata, 'skillManifest')) {
    return { config: storedConfig };
  }

  const { skillManifest, ...otherMetadata } = metadata;
  const config = { ...storedConfig };
  if (Object.keys(otherMetadata).length > 0) config.metadata = otherMetadata;
  else delete config.metadata;
  return { config, skillManifest };
}
