/**
 * R18 · task-70：执行器 ↔ admin 三处**数值契约**的 admin 侧唯一事实源。
 *
 * 这三处此前只有注释与各自端的字面量，没有任何一处会在任意一端漂移时变红。
 * 本文件把 admin 侧的值集中定义；跨端关系由
 * `src/common/utils/__tests__/executor-numeric-contract.spec.ts` 直接读
 * node/python 源码文本断言（沿用 R16/task-63、R17/task-67 的源码契约闸形态，
 * 不 import / 不执行跨端代码）。
 *
 * ## 为什么都不是「三端相等」
 *
 * ① **回调日志长度**：admin 的 `CallbackItemDto.logs` 的 `@MaxLength` 是
 *    **接收上限**，保护的是 JSON 解析后的字符串内存与 `task_executions.logs`
 *    text 列的落库体积；执行器侧的 `CALLBACK_LOG_MAX_LENGTH`（node 硬编码）/
 *    `Settings.callback_logs_max_chars`（python 默认 10k、可配）是**发送前的
 *    裁剪预算**。关系是 `执行器发送上限 ≤ admin 接收上限`，不是相等：默认 10k
 *    是两侧共同的诊断日志量，512k 是给「显式配大」的部署留的接收余量；把两端
 *    都钉成 512k 会把默认日志量放大 51 倍（jsonb/事件载荷/网络全跟着涨）。
 *
 * ② **死信对账窗口**：admin 的 `TERMINAL_STATES_MAX_LOOKBACK_MS` 是服务端对
 *    `since` 的**钳位**；node/python 的 `DEAD_LETTER_MAX_LOOKBACK_MS` 是执行器
 *    查询水位的**自身下界**。一次查询的有效窗口 =
 *    `[now - min(admin, node, python), now]`（server 与 client 都会把 since
 *    往后钳）。所以契约是**覆盖下界**：三端窗口都不得低于死信最大存活期
 *    `DEAD_LETTER_LOOKBACK_FLOOR_MS`；任一端更大都只是多扫一点、无害，**不要求
 *    相等**。真正会漏对账的是最小窗口小于死信年龄——那时终态行落在查询窗口
 *    之外，执行器会把「已终态」误判成「未终态」并反复重投。
 *
 *    R19/task-77：TTL 是**可配的**（node `LOG_RETENTION_DAYS` / python
 *    `DISK_CLEANUP_TTL_DAYS`，两侧都只有下界、无上界），配到 >30d 时死信可
 *    存活到窗口之外。裁定为**方案 C：TTL 钳到 30d + 文档写明**——
 *    为什么不选 B（lookback 跟随 TTL）：admin 的 `since` 是硬钳，执行器单改
 *    突破不了；若连 admin 一起放宽，就多出「admin 窗口 / node TTL / python
 *    TTL」三个必须同步的旋钮，任一漏配即静默回到缺口。方案 C 把不变式收敛
 *    成单值：**死信最大存活期 ≤ DEAD_LETTER_LOOKBACK_FLOOR_MS**。
 *
 * ③ **实时日志单行长度**：admin 的 `AppendLogChunkDto.lines` 的 `@MaxLength`
 *    是**单行接收上限**；执行器 pusher 的 `MAX_BYTES_PER_CHUNK` 是**整片
 *    UTF-8 字节预算**（不是单行上限，也不可与字符上限直接比较）。正确关系是
 *    `pusher 单行字符数 ≤ LOG_LINE_MAX_LENGTH`。当前 node/python 两侧 pusher
 *    都**没有单行截断**，而 1MB 字节片可容纳 1,000,000 个 ASCII 字符的单行
 *    ⇒ 512,001 字符的单行会在 admin 触发 400，整片（最多 100 行）一起丢。
 *    这是 R18/task-70 确认的**真缺陷**；本常量只锁定 admin 接收边界，执行器
 *    侧修复（逐行截断 + 可见 marker）由给 node/python owner 的指令承接。
 *
 * ## 单位
 *
 * class-validator 的 `@MaxLength` 走 validator.js `isLength()`：按 Unicode
 * **码点**计（surrogate pair 计 1，非 UTF-16 code unit；也不是 UTF-8 字节）。
 * Python `len()` 同样是码点。`MAX_BYTES_PER_CHUNK` 按 UTF-8 字节，所以
 * ASCII 下 1 byte = 1 char，多字节字符下 bytes ≥ chars——「1MB 字节片」能装
 * 下的 ASCII 单行长度可达 1,000,000 字符，远高于 512,000 的接收上限。
 */

/**
 * `CallbackItemDto.logs` 的接收上限（Unicode 码点）。
 *
 * 512,000 = 500 KiB 量级，与协议只读段
 * `packages/executor-protocol/protocol.json` 的
 * `callbackLogRetention.finalCallbackChars.adminCap` 同值。超限由
 * `ParseArrayPipe` 在进入业务 handler 前整批 400（不是截断）——一批最多 100
 * 条，同批其它执行的终态也会一起丢，随后落盘重发 150 轮全败 → 死信。
 */
export const CALLBACK_LOGS_ADMIN_MAX_CHARS = 512_000;

/** 两侧执行器默认的回调日志裁剪长度（node 硬编码 / python Settings 默认）。 */
export const CALLBACK_LOGS_DEFAULT_MAX_CHARS = 10_000;

/**
 * 死信文件在盘上的**最大存活天数**（30 天）。
 *
 * R19/task-77 的方案 C 把「TTL 上限」与「对账窗口下界」钉成同一个数：
 * node `LOG_RETENTION_DAYS` / python `DISK_CLEANUP_TTL_DAYS` 配到 31d 时
 * 必须**钳到 30d + warn**（拒绝启动也可以，但两侧现状都是「钳制而不是让
 * 执行器起不来」的活性优先口径）。这样默认 7d 仍有 23d 余量，而任意配置
 * 都无法让死信活过 30d 查询窗口。
 *
 * 注意：admin 本身不消费执行器 TTL（admin 的 `LOG_RETENTION_DAYS` 是 DB
 * `execution_log_lines` 保留期，与死信文件无关）；本常量是**跨端契约的
 * admin 侧事实源**，由 `clampDeadLetterTtlDays` 给出可执行口径。
 */
export const DEAD_LETTER_TTL_MAX_DAYS = 30;

/**
 * 死信对账窗口的**覆盖下界**（30 天）。
 *
 * 由 `DEAD_LETTER_TTL_MAX_DAYS` 派生——两侧必须同时改才可能漂移。取 30 天是
 * 既有设计口径：admin 侧 `TERMINAL_STATES_MAX_LOOKBACK_MS` 的注释明确「30 天
 * 足够覆盖最长场景——死信文件本身会被执行器侧 TTL 清理」；node / python 的
 * `DEAD_LETTER_MAX_LOOKBACK_MS` 也各自按 30 天实现。实际默认
 * node `LOG_RETENTION_DAYS=7` / python `DISK_CLEANUP_TTL_DAYS=7` 会把死信文件
 * 清得更早，30 天留 23 天余量。
 *
 * 注意这是**多个上界的下限**，不是三端共享的同一个值：任何一端调到 45 天都
 * 仍然正确（服务端会钳住，执行器只是多请求一段），低于 30 天才可能让「死信
 * 最大存活期」超出有效查询窗口。
 */
export const DEAD_LETTER_LOOKBACK_FLOOR_MS =
  DEAD_LETTER_TTL_MAX_DAYS * 24 * 60 * 60 * 1000;

/**
 * 死信 TTL 的跨端可执行口径（node/python 必须镜像同一算法）。
 *
 * 语义（与两侧现有「活性优先」风格一致）：
 *   - 空/非数字 → 默认 7d（与 node `parseInt(... || '7')`、python 默认一致）；
 *   - ≤0 → 钳到 1d（0/负值不能让清理停摆或删未来文件）；
 *   - >30 → 钳到 `DEAD_LETTER_TTL_MAX_DAYS` 并须 warn（R19 方案 C）。
 *
 * admin 生产代码不消费该值（执行器 TTL 是执行器进程的环境变量）；它是
 * 契约测试的 oracle，也是给 node/python owner 的逐字实现规格。
 */
export function clampDeadLetterTtlDays(raw: unknown, fallbackDays = 7): number {
  const parsed =
    typeof raw === "number"
      ? raw
      : Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isFinite(parsed)) return fallbackDays;
  return Math.min(Math.max(Math.trunc(parsed), 1), DEAD_LETTER_TTL_MAX_DAYS);
}

/**
 * `GET /executors/:address/terminal-states` 对 `since` 的钳位上界。
 *
 * 与死信覆盖下界同值（当前 30 天）；`parseTerminalSince` 用
 * `Math.max(parsed, now - 该值)` 钳位。单独导出这个名字是因为 controller /
 * service 的语义是「服务端接收窗口」，与执行器侧的 `DEAD_LETTER_MAX_LOOKBACK`
 * 不是同一个量（见文件头注②）。
 */
export const TERMINAL_STATES_MAX_LOOKBACK_MS = DEAD_LETTER_LOOKBACK_FLOOR_MS;

/**
 * `AppendLogChunkDto.lines` 的单行接收上限（Unicode 码点）。
 *
 * 与 `CallbackItemDto.logs` 同量级（512k）是刻意选择：执行器 pusher 按原始
 * stdout/stderr 行推送，正常任务可能产生 base64 / 单行 JSON dump 这类长行；
 * 上限必须给足，避免给正常流量新增 400。超限同样由 ValidationPipe 拒绝**整片**
 * （同片其余行一起丢实时视图）。
 */
export const LOG_LINE_MAX_LENGTH = 512_000;
