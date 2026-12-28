/**
 * Wave 21（w21-spill）· spill.util 纯函数单测：阈值边界、定位符、分页与 grep。
 */
import {
  SPILL_DEFAULT_MAX_CHARS,
  assertSpillDirectory,
  buildSpillLocator,
  parseSpillLocator,
  shouldSpill,
  sliceSpillText,
  spillArtifactPath,
} from "../spill.util";

describe("spill.util · shouldSpill 阈值边界", () => {
  it("默认 8000 字：恰好等于不溢写，多 1 字才溢写", () => {
    expect(SPILL_DEFAULT_MAX_CHARS).toBe(8000);
    expect(shouldSpill("x".repeat(8000))).toBe(false);
    expect(shouldSpill("x".repeat(8001))).toBe(true);
  });

  it("自定义 maxChars 同口径：> maxChars 才溢写", () => {
    expect(shouldSpill("x".repeat(10), { maxChars: 10 })).toBe(false);
    expect(shouldSpill("x".repeat(11), { maxChars: 10 })).toBe(true);
    expect(shouldSpill("", { maxChars: 0 })).toBe(false);
    expect(shouldSpill("x", { maxChars: 0 })).toBe(true);
  });

  it("非字符串内容不溢写（防御）", () => {
    expect(shouldSpill(null as unknown as string)).toBe(false);
  });
});

describe("spill.util · 定位符", () => {
  const id = "12345678-1234-4123-8123-123456789012";

  it("buildSpillLocator 生成 [SPILL:<id>]，parseSpillLocator 可逆", () => {
    expect(buildSpillLocator(id)).toBe(`[SPILL:${id}]`);
    expect(parseSpillLocator(buildSpillLocator(id))).toBe(id);
  });

  it("非法 / 缺失的定位符返回 null", () => {
    expect(parseSpillLocator("")).toBeNull();
    expect(parseSpillLocator("abc")).toBeNull();
    expect(parseSpillLocator("[SPILL:]")).toBeNull();
    expect(parseSpillLocator("[OTHER:abc]")).toBeNull();
  });

  it("解析可容忍前后文字，但不把别的形式当定位符", () => {
    expect(parseSpillLocator(`前面 [SPILL:${id}] 后面`)).toBe(id);
    expect(parseSpillLocator(`[SPILL:${id}`)).toBeNull();
  });
});

describe("spill.util · sliceSpillText 分页", () => {
  const text = "0123456789";

  it("按 offset/limit 切片并给出 nextOffset 与 total", () => {
    expect(sliceSpillText(text, { offset: 0, limit: 4 })).toEqual({
      text: "0123",
      nextOffset: 4,
      total: 10,
    });
    expect(sliceSpillText(text, { offset: 4, limit: 4 })).toEqual({
      text: "4567",
      nextOffset: 8,
      total: 10,
    });
    expect(sliceSpillText(text, { offset: 8, limit: 4 })).toEqual({
      text: "89",
      nextOffset: null,
      total: 10,
    });
  });

  it("offset 越界返回空文本且 nextOffset=null", () => {
    expect(sliceSpillText(text, { offset: 50, limit: 4 })).toEqual({
      text: "",
      nextOffset: null,
      total: 10,
    });
  });

  it("offset 须为非负整数、limit 须为正整数", () => {
    expect(() => sliceSpillText(text, { offset: -1 })).toThrow(RangeError);
    expect(() => sliceSpillText(text, { limit: 0 })).toThrow(RangeError);
    expect(() => sliceSpillText(text, { limit: 1.5 })).toThrow(RangeError);
  });
});

describe("spill.util · sliceSpillText grep 纯文本包含", () => {
  const text = "alpha\nneedle one\nbeta\nneedle two\nend";

  it("只返回包含子串的行并给 1 起行号", () => {
    const out = sliceSpillText(text, { grep: "needle" });
    expect(out.text).toBe("needle one\nneedle two");
    expect(out.matchLines).toEqual([2, 4]);
    expect(out.total).toBe(text.length);
    expect(out.nextOffset).toBeNull();
  });

  it("grep 是字面量不是正则：'.' 只命中含点号的行", () => {
    const dotted = "v1.0\nv20\nv3.1";
    const out = sliceSpillText(dotted, { grep: "." });
    expect(out.text).toBe("v1.0\nv3.1");
    expect(out.matchLines).toEqual([1, 3]);
  });

  it("grep 结果同样可 offset/limit 分页", () => {
    const out = sliceSpillText(text, { grep: "needle", offset: 0, limit: 5 });
    expect(out.text).toBe("needl");
    expect(out.nextOffset).toBe(5);
    expect(out.matchLines).toEqual([2, 4]);
  });

  it("无命中返回空文本与空 matchLines", () => {
    expect(sliceSpillText(text, { grep: "nope" })).toEqual({
      text: "",
      nextOffset: null,
      total: text.length,
      matchLines: [],
    });
  });
});

describe("spill.util · 受控路径", () => {
  it("溢写目录必须是绝对路径", () => {
    expect(() => assertSpillDirectory("relative/dir")).toThrow();
    expect(assertSpillDirectory("/tmp/acf-spill")).toBe("/tmp/acf-spill");
  });

  it("文件路径只能由 UUID id 派生且留在根目录内", () => {
    const id = "12345678-1234-4123-8123-123456789012";
    expect(spillArtifactPath("/tmp/acf-spill", id)).toBe(
      `/tmp/acf-spill/${id}.txt`,
    );
    expect(() =>
      spillArtifactPath("/tmp/acf-spill", "../../etc/passwd"),
    ).toThrow();
    expect(() => spillArtifactPath("/tmp/acf-spill", "not-a-uuid")).toThrow();
  });
});
