/**
 * API-I18N · `api-i18n.ts` 四个导出 + 扩展键常量的契约钉子。
 *
 * 该模块是 DTO/controller 装饰器双语 options 的纯函数组装层，也是文档站
 * 读取英文文案的入口；它 0% 覆盖时，键序漂移（openapi.json 字节幂等）、
 * 「缺省字段不产出空壳」以及「读不到回退 null」这三条静默语义无人守护。
 * 本 spec 全部为纯函数，不引导 Nest、不连库。
 */
import {
  I18N_EN_KEY,
  i18nProperty,
  i18nPropertyOptions,
  i18nOperation,
  readI18nEn,
} from "../api-i18n";

describe("API-I18N · api-i18n helpers", () => {
  it("导出唯一的扩展键名常量 x-i18n-en（文档站与守卫的单一事实源）", () => {
    expect(I18N_EN_KEY).toBe("x-i18n-en");
  });

  describe("i18nProperty", () => {
    it("happy path：中文进 description、英文进 x-i18n-en，其余选项原样透传", () => {
      const out = i18nProperty({
        zh: "执行器不存在",
        en: "Executor not found",
        type: "string",
        example: "exec-1",
      });

      expect(out).toEqual({
        type: "string",
        example: "exec-1",
        description: "执行器不存在",
        [I18N_EN_KEY]: "Executor not found",
      });
      // zh/en 是组装入参，不得泄漏进 Swagger options（会变成未知 schema 键）
      expect("zh" in out).toBe(false);
      expect("en" in out).toBe(false);
    });

    it("边界：description / x-i18n-en 恒落在最后，保证生成物键序稳定", () => {
      const out = i18nProperty({ zh: "中", en: "En" });
      expect(Object.keys(out)).toEqual(["description", I18N_EN_KEY]);
    });
  });

  describe("i18nPropertyOptions", () => {
    it("happy path：委托 i18nProperty，非字符串选项原样保留", () => {
      const out = i18nPropertyOptions({
        zh: "用户登录",
        en: "User login",
        required: true,
      });

      expect(out.description).toBe("用户登录");
      expect(out[I18N_EN_KEY]).toBe("User login");
      expect(out.required).toBe(true);
    });
  });

  describe("i18nOperation", () => {
    it("happy path：zh 进 summary/description，en 进 x-i18n-en 对象，其余透传", () => {
      const out = i18nOperation({
        summaryZh: "列出执行器",
        summaryEn: "List executors",
        descriptionZh: "返回全部执行器",
        descriptionEn: "Return all executors",
        tags: "Executor",
      });

      expect(out.summary).toBe("列出执行器");
      expect(out.description).toBe("返回全部执行器");
      expect(out[I18N_EN_KEY]).toEqual({
        summary: "List executors",
        description: "Return all executors",
      });
      expect(out.tags).toBe("Executor");
    });

    it("边界：只给中文时，不产出 x-i18n-en 空壳（避免污染生成物）", () => {
      const out = i18nOperation({ summaryZh: "仅中文标题" });

      expect(out.summary).toBe("仅中文标题");
      expect(I18N_EN_KEY in out).toBe(false);
      expect("description" in out).toBe(false);
    });

    it("边界：只给英文时，产出仅含对应键的 x-i18n-en，且不写中文空键", () => {
      const out = i18nOperation({ descriptionEn: "Only English description" });

      expect(out[I18N_EN_KEY]).toEqual({
        description: "Only English description",
      });
      expect("summary" in out).toBe(false);
      expect("description" in out).toBe(false);
    });

    it("边界：完全空 options → 空对象（一切字段缺席即一切键缺席）", () => {
      expect(i18nOperation({})).toEqual({});
    });
  });

  describe("readI18nEn", () => {
    it("happy path（value）：读取 schema 属性上的裸字符串英文", () => {
      expect(
        readI18nEn({
          description: "执行器地址",
          [I18N_EN_KEY]: "Executor address",
        }),
      ).toBe("Executor address");
    });

    it("happy path（summary / description）：读取 operation 上对象的对应键", () => {
      const operation = {
        [I18N_EN_KEY]: {
          summary: "List executors",
          description: "Return all executors",
        },
      };

      expect(readI18nEn(operation, "summary")).toBe("List executors");
      expect(readI18nEn(operation, "description")).toBe("Return all executors");
      // kind 缺省即 "value"：对象形态的扩展键在 value 模式下不算字符串 → null
      expect(readI18nEn(operation)).toBeNull();
    });

    it("边界：找不到词条回退 null —— 空串/纯空白、非字符串形态均视为缺失", () => {
      expect(readI18nEn({ [I18N_EN_KEY]: "" })).toBeNull();
      expect(readI18nEn({ [I18N_EN_KEY]: "   \t\n" })).toBeNull();
      expect(readI18nEn({ [I18N_EN_KEY]: { summary: "S" } })).toBeNull();
      expect(readI18nEn({ description: "只有中文" })).toBeNull();
    });

    it("边界：节点为空或非对象时直接返回 null（不抛错）", () => {
      expect(readI18nEn(null)).toBeNull();
      expect(readI18nEn(undefined)).toBeNull();
      expect(readI18nEn("not an object")).toBeNull();
      expect(readI18nEn(42)).toBeNull();
    });

    it("边界：对象形态扩展键但字段缺失 / 扩展键类型异常 → null", () => {
      expect(
        readI18nEn({ [I18N_EN_KEY]: { summary: "S" } }, "description"),
      ).toBeNull();
      expect(
        readI18nEn({ [I18N_EN_KEY]: "bare string" }, "summary"),
      ).toBeNull();
      expect(
        readI18nEn({ [I18N_EN_KEY]: { summary: "  " } }, "summary"),
      ).toBeNull();
      // 运行时传入非法 kind（类型参数被绕过）：不命中任何镜像键 → null
      expect(
        readI18nEn({ [I18N_EN_KEY]: { summary: "S" } }, "bogus" as "value"),
      ).toBeNull();
    });
  });
});
