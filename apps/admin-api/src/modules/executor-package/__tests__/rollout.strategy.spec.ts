import {
  RING_PERCENT,
  ROLLOUT_RINGS,
  resolveRollout,
  rolloutBucket,
  selectRolloutIds,
  type RolloutRingKey,
} from "../rollout.strategy";

/**
 * W43-F：灰度选台纯函数单测。
 *
 * 锚点口径：
 *  - 同一执行器 id 的桶号必须确定（同一输入 → 同一输出）；
 *  - ring 批次环与百分比档位映射固定；
 *  - 非法 strategy/ring/percent 抛 400 `EXECUTOR_PACKAGE_ROLLOUT_INVALID`；
 *  - 无策略（null）= 全量推送，候选原样返回。
 */
describe("rollout.strategy", () => {
  describe("rolloutBucket 确定性", () => {
    it("同一 id 重复计算桶号一致，且落在 0..99", () => {
      for (let i = 0; i < 50; i += 1) {
        const id = `exec-${i.toString().padStart(3, "0")}`;
        const b1 = rolloutBucket(id);
        const b2 = rolloutBucket(id);
        expect(b1).toBe(b2);
        expect(b1).toBeGreaterThanOrEqual(0);
        expect(b1).toBeLessThan(100);
      }
    });

    it("不同 id 一般落到不同桶（哈希均匀性冒烟）", () => {
      const buckets = new Set(
        Array.from({ length: 60 }, (_, i) => rolloutBucket(`node-${i}`)),
      );
      // 60 个样本在 100 桶上至少分散到 25 个桶（不要求严格均匀）。
      expect(buckets.size).toBeGreaterThanOrEqual(25);
    });
  });

  describe("resolveRollout 校验与归一化", () => {
    it("缺省 strategy → null（旧全量推送语义）", () => {
      expect(resolveRollout({})).toBeNull();
      expect(resolveRollout({ strategy: "" })).toBeNull();
      expect(resolveRollout({ strategy: "   " })).toBeNull();
    });

    it.each(ROLLOUT_RINGS)("ring=%s 归一化到对应百分比", (ring) => {
      const resolved = resolveRollout({ strategy: "ring", ring });
      expect(resolved).toEqual({
        mode: "ring",
        ring,
        percent: RING_PERCENT[ring as RolloutRingKey],
      });
    });

    it("ring 缺省 ring 参数 → canary", () => {
      expect(resolveRollout({ strategy: "ring" })).toEqual({
        mode: "ring",
        ring: "canary",
        percent: 1,
      });
    });

    it("percent 合法整数归一化", () => {
      expect(resolveRollout({ strategy: "percent", percent: 25 })).toEqual({
        mode: "percent",
        ring: null,
        percent: 25,
      });
    });

    // 表内最后一行刻意塞字符串 percent："20"（运行时非法类型）：单测表须允许它，
    // 故按入参类型显式标注并 as unknown as number，而不是让 it.each 推出联合类型。
    const invalidInputs: Array<Parameters<typeof resolveRollout>[0]> = [
      { strategy: "ring", ring: "bogus" },
      { strategy: "percent", percent: 0 },
      { strategy: "percent", percent: 101 },
      { strategy: "percent", percent: 1.5 },
      { strategy: "percent", percent: "20" as unknown as number },
      { strategy: "canary" },
      { strategy: "percent", percent: -3 },
    ];
    it.each(invalidInputs)("非法入参 %j → 400 ROLLOUT_INVALID", (input) => {
      try {
        resolveRollout(input);
        throw new Error("应当抛错");
      } catch (e) {
        expect(e).toMatchObject({
          errorCode: "EXECUTOR_PACKAGE_ROLLOUT_INVALID",
        });
        expect((e as { getStatus(): number }).getStatus()).toBe(400);
      }
    });
  });

  describe("selectRolloutIds 选台", () => {
    const targets = Array.from({ length: 100 }, (_, i) => ({
      id: `exec-${i.toString().padStart(3, "0")}`,
    }));

    it("无策略 → 全部候选原样返回（顺序不变）", () => {
      const ids = selectRolloutIds(targets, null);
      expect(ids).toHaveLength(targets.length);
      expect(ids).toEqual(targets.map((t) => t.id));
    });

    it("percent=100 / ring=100 → 全量", () => {
      const full = selectRolloutIds(
        targets,
        resolveRollout({ strategy: "percent", percent: 100 }),
      );
      expect(full).toHaveLength(100);
      const ring100 = selectRolloutIds(
        targets,
        resolveRollout({ strategy: "ring", ring: "100" }),
      );
      expect(ring100).toHaveLength(100);
    });

    it("小比例档位只选子集，且两次调用结果一致", () => {
      const rollout = resolveRollout({ strategy: "percent", percent: 10 });
      const first = selectRolloutIds(targets, rollout);
      const second = selectRolloutIds(targets, rollout);
      expect(first).toEqual(second);
      expect(first.length).toBeGreaterThan(0);
      expect(first.length).toBeLessThan(100);
    });

    it("ring=canary 与 percent=1 选台口径一致（同桶号阈值）", () => {
      const ring = selectRolloutIds(
        targets,
        resolveRollout({ strategy: "ring", ring: "canary" }),
      );
      const pct = selectRolloutIds(
        targets,
        resolveRollout({ strategy: "percent", percent: 1 }),
      );
      expect(ring).toEqual(pct);
    });

    it("输出顺序沿用候选输入顺序（不按桶号重排）", () => {
      const rollout = resolveRollout({ strategy: "percent", percent: 50 });
      const ids = selectRolloutIds(targets, rollout);
      const expected = targets
        .filter((t) => rolloutBucket(t.id) < 50)
        .map((t) => t.id);
      expect(ids).toEqual(expected);
    });
  });
});
