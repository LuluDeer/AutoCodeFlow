/**
 * W4-3：参数模式纯函数层单测。
 *
 * 覆盖：模式结构校验（标识 / 类型 / 选项 / 正则 / 范围）、取值规范化与边界
 * （必填 / 类型 / 范围 / 枚举 / 正则 / 长度）、未知键剔除、占位符渲染与扫描。
 * 不依赖 Nest / TypeORM / DB。
 */
import {
  buildTextSchemaFromPlaceholders,
  isPresetParamsFail,
  isPresetSchemaFail,
  renderConfigParams,
  renderTemplateParams,
  scanTemplatePlaceholders,
  validatePresetParams,
  validatePresetSchema,
  type PresetParamSchema,
} from "../param-schema.util";

const textField = (
  over: Partial<PresetParamSchema> = {},
): PresetParamSchema => ({
  name: "topic",
  label: "主题",
  type: "text",
  ...over,
});

describe("validatePresetSchema", () => {
  it("接受合法文本模式", () => {
    const result = validatePresetSchema([textField()]);
    expect(result.ok).toBe(true);
  });

  it("非数组模式判失败", () => {
    const result = validatePresetSchema({ name: "x" });
    expect(isPresetSchemaFail(result)).toBe(true);
    if (isPresetSchemaFail(result))
      expect(result.fieldErrors._schema).toBeTruthy();
  });

  it("拒绝非法字段名标识 / 空展示名 / 非法类型", () => {
    const result = validatePresetSchema([
      { name: "1bad", label: "", type: "text" },
      { name: "ok_name", label: "名称", type: "color" },
    ]);
    expect(isPresetSchemaFail(result)).toBe(true);
    if (isPresetSchemaFail(result)) {
      expect(Object.keys(result.fieldErrors).length).toBeGreaterThan(0);
    }
  });

  it("select 必须有非空字符串选项", () => {
    const noOptions = validatePresetSchema([
      { name: "env", label: "环境", type: "select", options: [] },
    ]);
    expect(isPresetSchemaFail(noOptions)).toBe(true);
    const badOptions = validatePresetSchema([
      {
        name: "env",
        label: "环境",
        type: "select",
        options: [1 as unknown as string],
      },
    ]);
    expect(isPresetSchemaFail(badOptions)).toBe(true);
  });

  it("正则表达式超长或语法非法在保存期拒绝", () => {
    const longPattern = "a".repeat(201);
    const tooLong = validatePresetSchema([textField({ pattern: longPattern })]);
    expect(isPresetSchemaFail(tooLong)).toBe(true);
    const broken = validatePresetSchema([textField({ pattern: "([unclosed" })]);
    expect(isPresetSchemaFail(broken)).toBe(true);
  });

  it("min / max / maxLength 非数字拒绝", () => {
    const result = validatePresetSchema([
      { name: "n", label: "数量", type: "number", min: "x" },
    ]);
    expect(isPresetSchemaFail(result)).toBe(true);
  });
});

describe("validatePresetParams", () => {
  it("剔除未声明的未知键，返回规范化值", () => {
    const schema: PresetParamSchema[] = [
      textField({ name: "topic", label: "主题" }),
    ];
    const result = validatePresetParams(schema, {
      topic: "发布说明",
      unknown: "被剔除",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.values).toEqual({ topic: "发布说明" });
    }
  });

  it("必填缺失报错", () => {
    const schema: PresetParamSchema[] = [textField({ required: true })];
    const result = validatePresetParams(schema, {});
    expect(isPresetParamsFail(result)).toBe(true);
    if (isPresetParamsFail(result))
      expect(result.fieldErrors.topic).toBeTruthy();
  });

  it("number：非有限数字拒绝，范围校验", () => {
    const schema: PresetParamSchema[] = [
      { name: "count", label: "数量", type: "number", min: 1, max: 10 },
    ];
    const nan = validatePresetParams(schema, { count: "not-a-number" });
    expect(isPresetParamsFail(nan)).toBe(true);
    const inf = validatePresetParams(schema, { count: Infinity });
    expect(isPresetParamsFail(inf)).toBe(true);
    const under = validatePresetParams(schema, { count: 0 });
    expect(isPresetParamsFail(under)).toBe(true);
    const ok = validatePresetParams(schema, { count: 5 });
    expect(ok.ok).toBe(true);
  });

  it("select 取值必须在选项内", () => {
    const schema: PresetParamSchema[] = [
      {
        name: "env",
        label: "环境",
        type: "select",
        options: ["prod", "staging"],
      },
    ];
    const bad = validatePresetParams(schema, { env: "dev" });
    expect(isPresetParamsFail(bad)).toBe(true);
    const ok = validatePresetParams(schema, { env: "prod" });
    expect(ok.ok).toBe(true);
  });

  it("boolean 拒绝非布尔值", () => {
    const schema: PresetParamSchema[] = [
      { name: "dry", label: "试运行", type: "boolean" },
    ];
    const str = validatePresetParams(schema, { dry: "true" });
    expect(isPresetParamsFail(str)).toBe(true);
    const ok = validatePresetParams(schema, { dry: true });
    expect(ok.ok).toBe(true);
  });

  it("text 长度与正则校验；错误消息不回显原值", () => {
    const schema: PresetParamSchema[] = [
      {
        name: "code",
        label: "编码",
        type: "text",
        maxLength: 4,
        pattern: "^[A-Z]+$",
      },
    ];
    const long = validatePresetParams(schema, { code: "ABCDE" });
    expect(isPresetParamsFail(long)).toBe(true);
    const mismatch = validatePresetParams(schema, { code: "abc123" });
    expect(isPresetParamsFail(mismatch)).toBe(true);
    if (isPresetParamsFail(mismatch)) {
      // 错误消息只含字段展示名，不出现输入原文 abc123。
      expect(mismatch.fieldErrors.code).not.toContain("abc123");
      expect(mismatch.fieldErrors.code).toContain("编码");
    }
  });

  it("缺省值在未传值时生效", () => {
    const schema: PresetParamSchema[] = [
      textField({ name: "owner", label: "负责人", defaultValue: "ops" }),
    ];
    const result = validatePresetParams(schema, {});
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.values.owner).toBe("ops");
  });
});

describe("renderTemplateParams / renderConfigParams", () => {
  it("替换带空格的占位符，未知占位符保持原样", () => {
    const text = "发布 {{ topic }} 至 {{ env }}，未填 {{ missing }}";
    const out = renderTemplateParams(text, { topic: "V2", env: "prod" });
    expect(out).toBe("发布 V2 至 prod，未填 {{ missing }}");
  });

  it("递归遍历配置对象与数组替换字符串叶子", () => {
    const config = {
      title: "跑 {{ topic }}",
      nested: { glue: "脚本 {{ env }}" },
      steps: ["步骤 {{ topic }}", 42],
    };
    const out = renderConfigParams(config, {
      topic: "V2",
      env: "staging",
    }) as Record<string, unknown>;
    expect(out.title).toBe("跑 V2");
    expect((out.nested as Record<string, unknown>).glue).toBe("脚本 staging");
    expect((out.steps as unknown[])[0]).toBe("步骤 V2");
    expect((out.steps as unknown[])[1]).toBe(42);
  });
});

describe("scanTemplatePlaceholders", () => {
  it("按出现顺序去重", () => {
    const names = scanTemplatePlaceholders("{{ a }} 与 {{ b }} 再提 {{ a }}");
    expect(names).toEqual(["a", "b"]);
  });

  it("生成初始文本模式", () => {
    const schema = buildTextSchemaFromPlaceholders(["topic", "env"]);
    expect(schema).toHaveLength(2);
    expect(schema[0]).toMatchObject({
      name: "topic",
      label: "topic",
      type: "text",
    });
  });
});
