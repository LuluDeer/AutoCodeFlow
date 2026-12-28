/**
 * R18 · task-70：执行器 ↔ admin 三处数值契约的**源码文本断言**。
 *
 * 形态沿用 R16/task-63（`artifact-upload-timeout-contract.spec.ts`）与
 * R17/task-67（`executor-pull-wait-contract.spec.ts`）：
 *   · admin 侧的值只从 `common/utils/executor-numeric-contract.util.ts` import；
 *   · node/python 侧**只读源码文本**、解析数值字面量，不 import / 不执行；
 *   · 每条关系都配一个反证（把某一端的值替换成越界值 ⇒ 同一断言函数必须抛错）。
 *
 * ## 三处关系速览（为什么不是「三端相等」）
 *
 * ① 回调日志：`node/python 默认裁剪 10k ≤ admin 接收上限 512k`；python 的
 *    可配置上限被钳到 admin 上限。默认值不要求等于上限——那是两个不同语义
 *    的量（发送裁剪预算 vs 接收内存护栏）。
 * ② 死信窗口：三端 lookback 是**覆盖关系**，有效窗口 = min(三端)。只要
 *    最小者 ≥ `DEAD_LETTER_LOOKBACK_FLOOR_MS`（30d）即可；任何一端更大都无害，
 *    不要求相等。
 * ③ 实时日志单行：admin 单行上限 512k 字符；pusher 的 `MAX_BYTES_PER_CHUNK`
 *    是整片字节预算（1MB），不是单行上限——ASCII 下 1MB 片可装 1,000,000
 *    字符的单行。当前 pusher **没有单行截断**（R18 实测真缺陷），本 spec
 *    把「关系应为 pusher 单行 ≤ admin 上限」和「当前缺口的证据」都钉住，
 *    并给出修复后应接上的断言函数。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  CALLBACK_LOGS_ADMIN_MAX_CHARS,
  CALLBACK_LOGS_DEFAULT_MAX_CHARS,
  clampDeadLetterTtlDays,
  DEAD_LETTER_LOOKBACK_FLOOR_MS,
  DEAD_LETTER_TTL_MAX_DAYS,
  LOG_LINE_MAX_LENGTH,
  TERMINAL_STATES_MAX_LOOKBACK_MS,
} from "../executor-numeric-contract.util";

/** 仓库根：apps/admin-api/src/common/utils/__tests__ → 6 级上。 */
const REPO_ROOT = join(__dirname, "..", "..", "..", "..", "..", "..");

function readSource(rel: string): string {
  return readFileSync(join(REPO_ROOT, rel), "utf-8");
}

/** 只解析不执行：数字字面量或 `a * b * c` 纯乘法表达式。 */
function parseNumericExpr(raw: string, label: string): number {
  const expr = raw.replace(/_/g, "").trim();
  const factors = expr.split("*").map((s) => s.trim());
  if (!factors.every((factor) => /^\d+(\.\d+)?$/.test(factor))) {
    throw new Error(`${label} 不是可解析的数值字面量：${raw}`);
  }
  return factors.reduce((acc, factor) => acc * Number(factor), 1);
}

/** 读 TS 源码里的 `const NAME = <数值表达式>;`（允许 export / 类型标注）。 */
function readTsConstant(rel: string, name: string): number {
  const source = readSource(rel);
  const match = new RegExp(
    `(?:export\\s+)?(?:const|let)\\s+${name}\\s*(?::[^=]+)?=\\s*([^;\\n]+);`,
  ).exec(source);
  if (!match) throw new Error(`${rel} 里找不到 TS 常量 ${name}`);
  return parseNumericExpr(match[1]!, `${rel}::${name}`);
}

/** 读 Python 模块级常量 `NAME = <数值表达式>`。 */
function readPythonConstant(rel: string, name: string): number {
  const source = readSource(rel);
  const match = new RegExp(`^${name}\\s*=\\s*([\\d_.\\s*]+)`, "m").exec(source);
  if (!match) throw new Error(`${rel} 里找不到 Python 常量 ${name}`);
  return parseNumericExpr(match[1]!, `${rel}::${name}`);
}

/** 读 Python `Settings` 字段默认值 `name: int = 123`。 */
function readPythonSettingDefault(rel: string, field: string): number {
  const source = readSource(rel);
  const match = new RegExp(`${field}\\s*:\\s*int\\s*=\\s*(\\d+)`).exec(source);
  if (!match) throw new Error(`${rel} 里找不到 Settings 字段 ${field}`);
  return Number(match[1]);
}

function extractBetween(
  source: string,
  startMarker: string,
  endMarker: string,
  label: string,
): string {
  const start = source.indexOf(startMarker);
  if (start < 0) throw new Error(`${label} 里找不到起始标记 ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end < 0) throw new Error(`${label} 里找不到结束标记 ${endMarker}`);
  return source.slice(start, end);
}

/**
 * ① 回调日志长度的关系断言。
 *
 * 三端不是同一个量：node/python 的是发送前裁剪预算，admin 的是接收上限。
 * 关系 = 两个发送预算都 ≤ admin 上限，且 python 的钳位硬帽必须等于 admin 上限
 * （否则配置放大后会绕过 admin 的 DTO 校验，整批 400）。
 */
function assertCallbackLogsContract(values: {
  nodeMax: number;
  pythonDefault: number;
  pythonAdminCap: number;
}): void {
  expect(values.nodeMax).toBe(CALLBACK_LOGS_DEFAULT_MAX_CHARS);
  expect(values.pythonDefault).toBe(CALLBACK_LOGS_DEFAULT_MAX_CHARS);
  expect(values.pythonAdminCap).toBe(CALLBACK_LOGS_ADMIN_MAX_CHARS);
  // 两个默认值都远低于接收上限：默认值不是上限的副本，而是诊断日志预算。
  expect(values.nodeMax).toBeLessThanOrEqual(CALLBACK_LOGS_ADMIN_MAX_CHARS);
  expect(values.pythonDefault).toBeLessThanOrEqual(
    CALLBACK_LOGS_ADMIN_MAX_CHARS,
  );
  // 相等 = 默认日志量被放大 51 倍（jsonb/事件/网络），明确拒绝。
  expect(values.nodeMax).not.toBe(CALLBACK_LOGS_ADMIN_MAX_CHARS);
  expect(values.pythonDefault).not.toBe(CALLBACK_LOGS_ADMIN_MAX_CHARS);
}

/**
 * ② 死信窗口的覆盖关系断言。
 *
 * 有效窗口 = min(admin, node, python)。只要最小者 ≥ floor 就成立；不要求三端
 * 相等（任一端更大只是多扫一段，服务端会钳到自己的窗口）。
 */
function assertDeadLetterLookbackContract(values: number[]): void {
  expect(values.length).toBeGreaterThanOrEqual(3);
  for (const value of values) {
    expect(value).toBeGreaterThanOrEqual(DEAD_LETTER_LOOKBACK_FLOOR_MS);
  }
  expect(Math.min(...values)).toBeGreaterThanOrEqual(
    DEAD_LETTER_LOOKBACK_FLOOR_MS,
  );
}

/**
 * ③ 实时日志单行上限的关系断言（**修复后**应由 pusher 提供单行常量接入）。
 *
 * 当前 pusher 没有这个常量，故本函数只在反证用例里使用，证明「单行上限超过
 * admin cap ⇒ 关系失败」这条判据真的有牙；修复后把 pusher 的常量传进来即可。
 */
function assertPusherLineCapContract(lineCaps: number[]): void {
  expect(lineCaps.length).toBeGreaterThanOrEqual(2);
  for (const cap of lineCaps) {
    expect(cap).toBeLessThanOrEqual(LOG_LINE_MAX_LENGTH);
  }
}

describe("R18/task-70：执行器数值契约（admin 侧源码断言）", () => {
  describe("① CALLBACK_LOGS_ADMIN_MAX_CHARS：发送裁剪预算 ≤ admin 接收上限", () => {
    const nodeRel = "apps/executor-node/src/routes/execute-process-run.ts";
    const pythonRel = "apps/executor-python/routers/execute.py";
    const dtoRel =
      "apps/admin-api/src/modules/task/dto/execution-callback.dto.ts";

    it("admin 值 / DTO 单一事实源 / 单位：512_000 字符接收上限", () => {
      expect(CALLBACK_LOGS_ADMIN_MAX_CHARS).toBe(512_000);
      expect(CALLBACK_LOGS_DEFAULT_MAX_CHARS).toBe(10_000);
      const dto = readSource(dtoRel);
      expect(dto).toContain("@MaxLength(CALLBACK_LOGS_ADMIN_MAX_CHARS)");
      expect(dto).not.toMatch(/@MaxLength\(512_000\)/);
    });

    it("node 10k / python 默认 10k / python 钳位硬帽 512k：默认 ≤ 上限，且钳位 = admin", () => {
      const nodeMax = readTsConstant(nodeRel, "CALLBACK_LOG_MAX_LENGTH");
      const pythonDefault = readPythonSettingDefault(
        "apps/executor-python/config.py",
        "callback_logs_max_chars",
      );
      const pythonAdminCap = readPythonConstant(
        pythonRel,
        "CALLBACK_LOGS_ADMIN_MAX_CHARS",
      );
      assertCallbackLogsContract({
        nodeMax,
        pythonDefault,
        pythonAdminCap,
      });
    });

    it("node 截断函数自身有界：头 5k < 总上限 10k，且截断结果不超过 10k", () => {
      const nodeMax = readTsConstant(nodeRel, "CALLBACK_LOG_MAX_LENGTH");
      const head = readTsConstant(nodeRel, "CALLBACK_LOG_HEAD_LENGTH");
      expect(head).toBe(5_000);
      expect(head).toBeLessThan(nodeMax);
      const fn = extractBetween(
        readSource(nodeRel),
        "export function truncateCallbackLogs",
        "export function truncateCallbackErrorMessage",
        nodeRel,
      );
      // 反证形态：截断函数必须同时裁头、裁尾并插入 marker；没有这些就无法
      // 保证「长度 ≤ CALLBACK_LOG_MAX_LENGTH」。
      expect(fn).toContain("slice(0, CALLBACK_LOG_HEAD_LENGTH)");
      expect(fn).toContain("slice(-tailLength)");
      expect(fn).toContain(
        "CALLBACK_LOG_MAX_LENGTH - CALLBACK_LOG_HEAD_LENGTH - marker.length",
      );
    });

    it("python 读取侧确实把配置钳到 CALLBACK_LOGS_ADMIN_MAX_CHARS（不是只写注释）", () => {
      const source = readSource(pythonRel);
      const fn = extractBetween(
        source,
        "def _callback_logs_max_chars()",
        "\ndef _truncate_logs",
        pythonRel,
      );
      expect(fn).toContain("if value > CALLBACK_LOGS_ADMIN_MAX_CHARS:");
      expect(fn).toContain("return CALLBACK_LOGS_ADMIN_MAX_CHARS");
    });

    it("protocol.json 的默认/上限与 admin util、两侧执行器一致", () => {
      const protocol = JSON.parse(
        readSource("packages/executor-protocol/protocol.json"),
      ) as {
        callbackLogRetention: {
          finalCallbackChars: { default: number; adminCap: number };
        };
      };
      const final = protocol.callbackLogRetention.finalCallbackChars;
      expect(final.default).toBe(CALLBACK_LOGS_DEFAULT_MAX_CHARS);
      expect(final.adminCap).toBe(CALLBACK_LOGS_ADMIN_MAX_CHARS);
    });

    it("反证：node 默认值放大到 600k / python 钳位改 500k ⇒ 关系断言必然抛红", () => {
      expect(() =>
        assertCallbackLogsContract({
          nodeMax: 600_000,
          pythonDefault: 10_000,
          pythonAdminCap: 512_000,
        }),
      ).toThrow();
      expect(() =>
        assertCallbackLogsContract({
          nodeMax: 10_000,
          pythonDefault: 10_000,
          pythonAdminCap: 500_000,
        }),
      ).toThrow();
      // 对照：当前真实值通过。
      expect(() =>
        assertCallbackLogsContract({
          nodeMax: 10_000,
          pythonDefault: 10_000,
          pythonAdminCap: 512_000,
        }),
      ).not.toThrow();
    });
  });

  describe("② DEAD_LETTER_MAX_LOOKBACK：三端覆盖下界，不是相等", () => {
    const nodeRel = "apps/executor-node/src/callback.ts";
    const pythonRel = "apps/executor-python/routers/execute.py";

    it("admin 的 terminal-states 钳位 = 30d，且等于覆盖下界", () => {
      expect(DEAD_LETTER_LOOKBACK_FLOOR_MS).toBe(30 * 24 * 60 * 60 * 1000);
      expect(TERMINAL_STATES_MAX_LOOKBACK_MS).toBe(
        DEAD_LETTER_LOOKBACK_FLOOR_MS,
      );
    });

    it("node / python 的 30d lookback 都 ≥ floor；有效窗口 min(三端) ≥ floor", () => {
      const node = readTsConstant(nodeRel, "DEAD_LETTER_MAX_LOOKBACK_MS");
      const python = readPythonConstant(
        pythonRel,
        "DEAD_LETTER_MAX_LOOKBACK_SECONDS",
      );
      expect(node).toBe(30 * 24 * 60 * 60 * 1000);
      // python 用秒；换算成毫秒后与 node/admin 同刻度。
      const pythonMs = python * 1_000;
      expect(pythonMs).toBe(30 * 24 * 60 * 60 * 1000);
      assertDeadLetterLookbackContract([
        TERMINAL_STATES_MAX_LOOKBACK_MS,
        node,
        pythonMs,
      ]);
    });

    it("死信 TTL 默认 7d 低于 30d floor（30d 窗口有 23d 余量）", () => {
      // node：R19 起不再是裸 `parseInt(... || '7')`，而是
      // `envInt('LOG_RETENTION_DAYS', 7)` 再钳到 [1, DEAD_LETTER_TTL_MAX_DAYS]。
      // 这里断言的是**默认值仍是 7**（不是断言实现形态）——默认值才是契约。
      const nodeConfig = readSource("apps/executor-node/src/config.ts");
      const nodeTtl = /envInt\('LOG_RETENTION_DAYS',\s*(\d+)\)/.exec(
        nodeConfig,
      );
      expect(nodeTtl?.[1]).toBe("7");
      // 且必须真的被钳到上界（否则「默认 7d」这条断言与「31d 会被钳」会各说各话）。
      expect(nodeConfig).toContain(
        "Math.min(Math.max(parsed, 1), DEAD_LETTER_TTL_MAX_DAYS)",
      );
      // python：`disk_cleanup_ttl_days: int = 7`（env `DISK_CLEANUP_TTL_DAYS`）
      expect(
        readPythonSettingDefault(
          "apps/executor-python/config.py",
          "disk_cleanup_ttl_days",
        ),
      ).toBe(7);
      const weekMs = 7 * 24 * 60 * 60 * 1000;
      expect(weekMs).toBeLessThanOrEqual(DEAD_LETTER_LOOKBACK_FLOOR_MS);
    });

    it("R19/task-77：TTL 配到 31d 必须被钳到 30d（clamp + warn，不是原样放行）", () => {
      // 文档化的不可变式：TTL 上界与对账窗口下界是同一个数。
      expect(DEAD_LETTER_TTL_MAX_DAYS).toBe(30);
      expect(DEAD_LETTER_LOOKBACK_FLOOR_MS).toBe(
        DEAD_LETTER_TTL_MAX_DAYS * 24 * 60 * 60 * 1000,
      );
      // 31d 明确行为：钳到 30d（两侧配置层用同一口径；拒绝启动是另一种
      // 可接受行为，但当前 node/python 的既有风格都是活性优先的 clamp+warn）。
      expect(clampDeadLetterTtlDays(31)).toBe(30);
      expect(clampDeadLetterTtlDays("31")).toBe(30);
      expect(clampDeadLetterTtlDays(30)).toBe(30);
      // 默认/边界不误伤。
      expect(clampDeadLetterTtlDays(7)).toBe(7);
      expect(clampDeadLetterTtlDays(undefined)).toBe(7);
      expect(clampDeadLetterTtlDays("not-a-number")).toBe(7);
      expect(clampDeadLetterTtlDays(0)).toBe(1);
      expect(clampDeadLetterTtlDays(-5)).toBe(1);
    });

    it("反证：31d 原样进入 TTL ⇒ 死信存活期超过 30d 覆盖下界，断言必须抛红", () => {
      const assertTtlWithinLookback = (ttlDays: number): void => {
        if (!Number.isFinite(ttlDays) || ttlDays > DEAD_LETTER_TTL_MAX_DAYS) {
          throw new Error(
            `dead-letter TTL ${ttlDays}d exceeds lookback floor ${DEAD_LETTER_TTL_MAX_DAYS}d`,
          );
        }
      };
      expect(() => assertTtlWithinLookback(31)).toThrow(/exceeds/);
      expect(() => assertTtlWithinLookback(30)).not.toThrow();
      expect(() => assertTtlWithinLookback(7)).not.toThrow();
      // 用钳制结果反推：31d 若被钳到 30d，有效窗口恰好覆盖。
      expect(
        clampDeadLetterTtlDays(31) * 24 * 60 * 60 * 1000,
      ).toBeLessThanOrEqual(DEAD_LETTER_LOOKBACK_FLOOR_MS);
    });

    it("反证：任一端掉到 29d ⇒ min 低于 30d floor，断言抛红", () => {
      const day = 24 * 60 * 60 * 1000;
      expect(() =>
        assertDeadLetterLookbackContract([30 * day, 29 * day, 30 * day]),
      ).toThrow();
      expect(() =>
        assertDeadLetterLookbackContract([30 * day, 30 * day, 30 * day]),
      ).not.toThrow();
    });
  });

  describe("③ LOG_LINE_MAX_LENGTH：pusher 单行 ≤ admin 单行上限", () => {
    const nodePusherRel = "apps/executor-node/src/log-stream-pusher.ts";
    const pythonPusherRel = "apps/executor-python/log_stream_pusher.py";
    const dtoRel =
      "apps/admin-api/src/modules/task/dto/append-log-chunk.dto.ts";

    it("admin 值 / DTO 单一事实源：单行 512_000 字符", () => {
      expect(LOG_LINE_MAX_LENGTH).toBe(512_000);
      const dto = readSource(dtoRel);
      expect(dto).toContain("@MaxLength(LOG_LINE_MAX_LENGTH, { each: true })");
    });

    it("两 pusher 都声明 ADMIN_LOG_LINE_MAX_CHARS 且等于 admin 上限", () => {
      expect(readTsConstant(nodePusherRel, "ADMIN_LOG_LINE_MAX_CHARS")).toBe(
        LOG_LINE_MAX_LENGTH,
      );
      expect(
        readPythonConstant(pythonPusherRel, "ADMIN_LOG_LINE_MAX_CHARS"),
      ).toBe(LOG_LINE_MAX_LENGTH);
    });

    it("截断置前于字节记账：addLine / add_line 先裁剪再算 utf8 长度", () => {
      // R18 真缺陷：此前 addLine/add_line 直接把整行放进 chunk，ASCII 512001–1,000,000
      // 字符的单行会让整片日志 400（admin @MaxLength 拒整批）。现在必须**先裁剪**，
      // 否则字节预算算的是未截断长度（片会被算小但实际发得更大）。
      const nodeAddLine = extractBetween(
        readSource(nodePusherRel),
        "addLine(content: string): number {",
        "addOutput(output: string",
        nodePusherRel,
      );
      expect(nodeAddLine).toMatch(/clipLogLine\(content\)/);
      const nodeClipIdx = nodeAddLine.indexOf("clipLogLine(content)");
      const nodeUtf8Idx = nodeAddLine.indexOf("utf8Len(");
      expect(nodeClipIdx).toBeGreaterThanOrEqual(0);
      expect(nodeUtf8Idx).toBeGreaterThan(nodeClipIdx);

      // 现实现把裁剪与字节记账下沉到 _add_line_locked（add_line 持锁后委托），
      // 源码断言随实现边界走：add_line 必须经 _add_line_locked，且裁剪置于字节
      // 记账之前。
      const pythonSrc = readSource(pythonPusherRel);
      const pythonAddLine = extractBetween(
        pythonSrc,
        "async def add_line(self, content: str)",
        "async def add_output",
        pythonPusherRel,
      );
      expect(pythonAddLine).toMatch(/_add_line_locked\(content\)/);
      const pythonLockedAddLine = extractBetween(
        pythonSrc,
        "def _add_line_locked(self, content: str)",
        "async def add_line",
        pythonPusherRel,
      );
      expect(pythonLockedAddLine).toMatch(/_clip_log_line\(content\)/);
      const pyClipIdx = pythonLockedAddLine.indexOf("_clip_log_line(content)");
      const pyUtf8Idx = pythonLockedAddLine.indexOf("_utf8_len(");
      expect(pyClipIdx).toBeGreaterThanOrEqual(0);
      expect(pyUtf8Idx).toBeGreaterThan(pyClipIdx);
    });

    it("关系式：pusher 单行上限 ≤ admin 上限；越界即抛红", () => {
      // 正例控制组 + 反例（600k > 512k）。
      expect(() =>
        assertPusherLineCapContract([LOG_LINE_MAX_LENGTH, LOG_LINE_MAX_LENGTH]),
      ).not.toThrow();
      expect(() =>
        assertPusherLineCapContract([LOG_LINE_MAX_LENGTH, 600_000]),
      ).toThrow();
    });
  });
});
