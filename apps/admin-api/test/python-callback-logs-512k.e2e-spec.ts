/**
 * R19/task-77：python「配到 512k」的跨语言端到端验证。
 *
 * R18 修了 `_truncate_logs` 的 marker overshoot（`half = max_length // 2` →
 * `(max_length - len(marker)) // 2`），但只做了 10k/512k 的 python 单测，
 * 没证明**真实 python 输出**进入 admin 的 DTO 校验后不会被 400。本 e2e 用
 * `fixtures/python-callback-logs-512k.fixture.json.gz`——由
 * `generate_python_callback_logs_512k_fixture.py` 直接 import executor-python
 * 的真实函数生成——走两条链路：
 *
 *   ① 回调日志：`_truncate_logs('HEAD-' + 600k 字符 + '-TAIL')` → `CallbackItemDto.logs`
 *      → 真 Nest `POST /executions/callback`（期望 401=已进 handler，不是 400）。
 *   ② 实时日志：`LogStreamPusher.add_line(同一条 600k 行)` → chunk 的
 *      `{fromLine, lines}`（正是 `_push_chunk` 的 body）→ `AppendLogChunkDto`
 *      → 真 Nest `POST /executions/:id/logs`（期望 401，不是 400）。
 *
 * 反证：fixture 里同时保存了**旧公式** `half = max_length // 2` 的 python
 * 输出（512,039 字符）。它必须被 admin DTO 拒绝（400）——证明如果 python
 * 回退，这套用例会红，而不是「fixture 永远绿」。
 *
 * 为什么用 fixture 而不是在 admin 侧用 node 复刻：node 复刻只能验证我们对
 * python 的想象；真实 import python 函数才能证明跨语言。夹具生成需要
 * executor-python 的 .venv（另一个 owner 执行），admin e2e 本身不依赖 python。
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import request from "supertest";
import { createTestApp } from "./helpers/app.helper";
import { AppendLogChunkDto } from "../src/modules/task/dto/append-log-chunk.dto";
import { CallbackItemDto } from "../src/modules/task/dto/execution-callback.dto";

const REPO_ROOT = join(__dirname, "..", "..", "..");
const FIXTURE_PATH = join(
  __dirname,
  "fixtures",
  "python-callback-logs-512k.fixture.json.gz",
);

interface PythonLogFixture {
  schemaVersion: number;
  maxChars: number;
  input: { totalChars: number; headProbe: string; tailProbe: string };
  callbackLogs: { length: number; sha256: string; text: string };
  pushChunk: {
    fromLine: number;
    lengths: number[];
    sha256: string;
    lines: string[];
  };
  redControlOldFormula: {
    description: string;
    length: number;
    sha256: string;
    text: string;
  };
}

function loadFixture(): PythonLogFixture {
  return JSON.parse(
    gunzipSync(readFileSync(FIXTURE_PATH)).toString("utf-8"),
  ) as PythonLogFixture;
}

describe("R19/task-77：python 512k 日志经真实截断链路到 admin DTO 的 e2e", () => {
  let app: INestApplication;
  let fixture: PythonLogFixture;

  beforeAll(async () => {
    fixture = loadFixture();
    app = await createTestApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("夹具由 python 实际函数生成，且固定了 600k→截断后的真实长度", () => {
    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.maxChars).toBe(512_000);
    expect(fixture.input.totalChars).toBe(600_000);
    // `_truncate_logs` 扣掉 marker 后输出 511,999（不是旧算法的 512,039）。
    expect(fixture.callbackLogs.length).toBe(511_999);
    expect(fixture.callbackLogs.text.length).toBe(511_999);
    expect(fixture.callbackLogs.text.startsWith("HEAD-")).toBe(true);
    expect(fixture.callbackLogs.text.endsWith("-TAIL")).toBe(true);
    expect(
      createHash("sha256").update(fixture.callbackLogs.text).digest("hex"),
    ).toBe(fixture.callbackLogs.sha256);
    // `add_line` 的单行截断刚好占满 512,000 字符预算。
    expect(fixture.pushChunk.lines).toHaveLength(1);
    expect(fixture.pushChunk.lengths).toEqual([512_000]);
    expect(
      createHash("sha256")
        .update(fixture.pushChunk.lines.join("\n"))
        .digest("hex"),
    ).toBe(fixture.pushChunk.sha256);
    // 反证夹具：旧公式确实超限（这是 R18 修掉的那 39 字符）。
    expect(fixture.redControlOldFormula.length).toBe(512_039);
    expect(
      createHash("sha256")
        .update(fixture.redControlOldFormula.text)
        .digest("hex"),
    ).toBe(fixture.redControlOldFormula.sha256);
  });

  it("python 源码仍是修复后的公式，且 add_line 先截断再算字节（夹具不会与源码脱节）", () => {
    const executeSource = readFileSync(
      join(REPO_ROOT, "apps/executor-python/routers/execute.py"),
      "utf-8",
    );
    expect(executeSource).toContain("half = (max_length - len(marker)) // 2");
    // 旧公式只允许出现在函数 docstring 的历史说明里；真实赋值行必须为 0。
    const oldFormulaAssignments = executeSource
      .split("\n")
      .filter((line) =>
        /^\s{0,8}half\s*=\s*max_length\s*\/\/\s*2;?\s*$/.test(line),
      );
    expect(oldFormulaAssignments).toEqual([]);
    const pusherSource = readFileSync(
      join(REPO_ROOT, "apps/executor-python/log_stream_pusher.py"),
      "utf-8",
    );
    const clipAt = pusherSource.indexOf("content = _clip_log_line(content)");
    const bytesAt = pusherSource.indexOf("line_bytes = _utf8_len(content)");
    expect(clipAt).toBeGreaterThan(-1);
    expect(bytesAt).toBeGreaterThan(clipAt);
  });

  it("① `_truncate_logs` 的真实输出通过 CallbackItemDto 校验", async () => {
    const dto = plainToInstance(CallbackItemDto, {
      executionId: randomUUID(),
      status: "success",
      logs: fixture.callbackLogs.text,
    });
    expect(await validate(dto, { forbidUnknownValues: false })).toEqual([]);
    expect(fixture.callbackLogs.text.length).toBeLessThanOrEqual(
      fixture.maxChars,
    );
  });

  it("① 真 Nest：真实 python 回调日志不会被整批 400（401=进入 handler）", async () => {
    const res = await request(app.getHttpServer())
      .post("/executions/callback")
      .send([
        {
          executionId: randomUUID(),
          status: "success",
          logs: fixture.callbackLogs.text,
        },
      ]);
    expect(res.status).toBe(401);
  });

  it("② `add_line` 的真实 chunk 通过 AppendLogChunkDto 校验，每行 ≤512000", async () => {
    const dto = plainToInstance(AppendLogChunkDto, {
      fromLine: fixture.pushChunk.fromLine,
      lines: fixture.pushChunk.lines,
    });
    expect(await validate(dto, { forbidUnknownValues: false })).toEqual([]);
    expect(
      fixture.pushChunk.lines.every((line) => line.length <= 512_000),
    ).toBe(true);
  });

  it("两条 python 真实输出互相跨过另一个 admin DTO（512k 边界对称）", async () => {
    // `_truncate_logs` 的输出作为实时日志单行：511,999 ≤ 512k，合法。
    expect(
      await validate(
        plainToInstance(AppendLogChunkDto, {
          fromLine: 0,
          lines: [fixture.callbackLogs.text],
        }),
        { forbidUnknownValues: false },
      ),
    ).toEqual([]);
    // `add_line` 的输出作为回调日志字符串：512,000 ≤ 512k，合法。
    expect(
      await validate(
        plainToInstance(CallbackItemDto, {
          executionId: randomUUID(),
          status: "success",
          logs: fixture.pushChunk.lines[0],
        }),
        { forbidUnknownValues: false },
      ),
    ).toEqual([]);
  });

  it("② 真 Nest：真实 python 推送片不会被 400（401=进入 handler）", async () => {
    const res = await request(app.getHttpServer())
      .post(`/executions/${randomUUID()}/logs`)
      .send({
        fromLine: fixture.pushChunk.fromLine,
        lines: fixture.pushChunk.lines,
      });
    expect(res.status).toBe(401);
  });

  it("反证：旧公式的 512,039 字符输出被 admin DTO 拒绝（若 python 回退则用例红）", async () => {
    const oldText = fixture.redControlOldFormula.text;
    expect(oldText.length).toBeGreaterThan(fixture.maxChars);

    const callbackDto = plainToInstance(CallbackItemDto, {
      executionId: randomUUID(),
      status: "success",
      logs: oldText,
    });
    const callbackErrors = await validate(callbackDto, {
      forbidUnknownValues: false,
    });
    expect(callbackErrors.some((e) => e.property === "logs")).toBe(true);

    const chunkDto = plainToInstance(AppendLogChunkDto, {
      fromLine: 0,
      lines: [oldText],
    });
    const chunkErrors = await validate(chunkDto, {
      forbidUnknownValues: false,
    });
    expect(chunkErrors.some((e) => e.property === "lines")).toBe(true);

    const res = await request(app.getHttpServer())
      .post("/executions/callback")
      .send([
        {
          executionId: randomUUID(),
          status: "success",
          logs: oldText,
        },
      ]);
    expect(res.status).toBe(400);
  });
});
