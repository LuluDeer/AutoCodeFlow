/**
 * W5-5：压缩 checkpoint 标记单测。
 *
 * 覆盖：生成/解析 roundtrip、约束索引、strip 取回正文、非 checkpoint 原样、
 * 关键约束抽取、二次压缩识别。
 */
import {
  buildCheckpointContent,
  parseCheckpoint,
  stripCheckpoint,
  isCheckpointContent,
  extractConstraints,
  fnv1aHex,
} from "../checkpoint";

describe("checkpoint 标记", () => {
  const digestText = "【早期对话摘要】· 调用 #c1 list_tasks() → 3 台在线";

  it("生成与解析 roundtrip：digest 与约束条目一致", () => {
    const content = buildCheckpointContent(digestText, [
      "范围：仅本项目",
      "预算：20 步",
    ]);
    const info = parseCheckpoint(content);
    expect(info.isCheckpoint).toBe(true);
    expect(info.digest).toBe(fnv1aHex(digestText));
    expect(info.constraintCount).toBe(2);
    expect(info.constraints).toEqual(["范围：仅本项目", "预算：20 步"]);
    expect(isCheckpointContent(content)).toBe(true);
  });

  it("无约束条目时 constraints=0，正文仍在", () => {
    const content = buildCheckpointContent(digestText, []);
    const info = parseCheckpoint(content);
    expect(info.constraintCount).toBe(0);
    expect(info.constraints).toEqual([]);
    expect(stripCheckpoint(content)).toBe(digestText);
  });

  it("stripCheckpoint 取回底层摘要正文", () => {
    const content = buildCheckpointContent(digestText, ["约束：只读"]);
    expect(stripCheckpoint(content)).toBe(digestText);
  });

  it("非 checkpoint 内容原样返回，不识别为标记", () => {
    const plain = "普通用户消息";
    expect(isCheckpointContent(plain)).toBe(false);
    expect(parseCheckpoint(plain).isCheckpoint).toBe(false);
    expect(stripCheckpoint(plain)).toBe(plain);
  });

  it("extractConstraints 抽取关键词行并去重保序", () => {
    const constraints = extractConstraints([
      "本次范围：仅操作本项目任务",
      "无关的寒暄行",
      "预算上限：20 步",
      "本次范围：仅操作本项目任务",
    ]);
    expect(constraints).toHaveLength(2);
    expect(constraints[0]).toContain("范围");
    expect(constraints[1]).toContain("预算");
  });

  it("二次压缩：既有 checkpoint 可被识别为摘要而非原始事实", () => {
    const content = buildCheckpointContent(digestText, ["约束：只读"]);
    const info = parseCheckpoint(content);
    expect(info.isCheckpoint).toBe(true);
    // 再次 strip 后正文仍可用于合并。
    expect(stripCheckpoint(content)).toBe(digestText);
  });
});
