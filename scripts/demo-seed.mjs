#!/usr/bin/env node
/**
 * AutoFlow 演示数据种子脚本（DOC-03，Node 原生零依赖，需 Node >= 18）
 *
 * 对运行中的 admin-api 造一套可立即演示的数据，新用户 5 分钟看到完整 UI：
 *   1) 登录取 JWT
 *   2) 创建 3 个演示任务（幂等：按 name 查找，已存在则复用）：
 *      - demo-hello-fixed：fixed_rate 15s，node glue（持续产生成功执行）
 *      - demo-cron-report：cron 每 5 分钟，python glue
 *      - demo-fragile：manual，node glue，故意抛错（产生失败样本供详情页/失败分类演示）
 *   3) 触发 demo-fragile 与 demo-cron-report 各一次（fixed_rate 会自行跑起来）
 *   4) 起草并发布 3 条演示 SOP（demo-sop- 前缀，幂等：按 slug 查找，已发布不再动；
 *      platform 验收锚点引用步骤 2 建的任务 id——教程 05 的零配置演示包）
 *   5) 创建 1 个演示应用（demo-app，幂等按 name 复用）：走上传端点落
 *      application_versions 快照 ⇒ 应用详情深链 /applications/:id?tab=versions
 *      的版本追溯抽屉有真实数据可取证；上传失败即硬失败，不降级纯 JSON 建应用；
 *      复用既有 app 时先查 :id/versions，无版本行视为 incomplete 并重传补快照
 *   6) 打印摘要与后续操作提示
 *
 * 用法：
 *   node scripts/demo-seed.mjs --base-url http://localhost:3105 \
 *     --username admin --password 'Admin@123456'
 *   环境变量（与 flag 一一对应，别名见 CONNECTION_ENV_ALIASES）：
 *     --base-url ← ACF_BASE_URL | ACF_API_URL
 *     --username ← ACF_USERNAME | ACF_USER
 *     --password ← ACF_PASSWORD
 *   CLI flag 优先于环境变量；都没有时 base-url 回退 http://localhost:3105、
 *   username 回退 admin（password 无默认值，缺了直接非零退出）。
 *
 * 输出契约：正常跑完时最后一行必为机器可读计数（demo.sh 据此打印收尾文案，
 * 不解析任何人类可读文案）：
 *   ACF_SEED_SUMMARY {"tasks":3,"tasksFailed":0,"expectedTasks":3,
 *                     "sops":3,"sopFailed":0,"sopSkipped":0,"expectedSops":3,
 *                     "apps":1,"appFailed":0,"expectedApps":1}
 * 任一条任务创建失败、或任一 SOP 未真正就位（draft/publish 失败、因缺平台
 * 锚点被整批跳过）、或演示应用未建成时退出码为 1——收尾不会再出现
 * 「3 SOP 已 seed」而 SOP 页面为空、「app 已 seed」而应用列表为空的情况。
 *
 * 卸载：脚本创建的任务都在 demo- 前缀、SOP 都在 demo-sop- 前缀下、
 * 演示应用为 demo-app，`acf task delete` / UI 删除即可。
 */
import process from "node:process";

import { isMainEntry } from "./lib/script-entry.mjs";

const DEMO_PREFIX = "demo-";
export const API_PAGE_SIZE = 100;
/** admin-api 默认地址（与 scripts/demo.sh 的默认 --api-port 3105 对齐）。 */
export const DEFAULT_BASE_URL = "http://localhost:3105";
/** 默认登录名（demo 全栈唯一的初始账号）。 */
export const DEFAULT_USERNAME = "admin";
/**
 * 演示 SOP 条数（demoSopDefs 的条目数）。
 * 单独导出是为了「SOP 整批被跳过」时仍能报 expectedSops——此时
 * demoSopDefs 会抛错、拿不到数组，没有这个常量就只剩一个 0，收尾文案
 * 无法回答「少了 / 本该有几条」。selftest 断言两者相等，改一处忘另一处会红。
 */
export const DEMO_SOP_COUNT = 3;

/**
 * 演示应用（ApplicationDetail 深链 / 版本追溯抽屉取证的最小种子）。
 * 名字带 demo- 前缀便于幂等复用与清理；version 必填——上传端点用它落
 * application_versions 快照，抽屉才有真实版本行可看。
 */
export const DEMO_APP_NAME = `${DEMO_PREFIX}app`;
export const DEMO_APP_VERSION = "1.0.0";

/**
 * 环境变量别名表：flag → 候选 env（越靠前越优先）。
 *
 * 故障形态（本轮实证）：头注写的是 ACF_API_URL / ACF_USER / ACF_PASSWORD，
 * 而旧实现按「ACF_ + flag 去 -- 大写」拼名字，只认 ACF_BASE_URL /
 * ACF_USERNAME（ACF_PASSWORD 恰好同名才碰巧可用）。于是
 *   ACF_API_URL=http://ci-host:3105 node scripts/demo-seed.mjs
 * 既不报错、也不连 ci-host，而是静默连默认的 localhost:3105 —— CI 与远端
 * 演示全部打进空气，还照样打印「done」。别名表让文档写法与实现同时生效；
 * 删掉任何一项，对应写法就重新变成静默失效，这正是本表的判据。
 */
export const CONNECTION_ENV_ALIASES = {
  "--base-url": ["ACF_BASE_URL", "ACF_API_URL"],
  "--username": ["ACF_USERNAME", "ACF_USER"],
  "--password": ["ACF_PASSWORD"],
};

/**
 * 纯函数：解析一个「带取值」的 CLI flag，优先级 CLI > env 候选链 > fallback。
 *
 * 显式写了 flag 却没给值（到结尾，或后面紧跟另一个 --flag）时抛错而不是
 * 回落 env：旧实现此时返回 undefined，接着 ?? fallback 静默生效——用户以为
 * 指定了远端地址，实际连的是 localhost。宁可红，也不要「看起来成功」。
 *
 * @param {{args?: string[], env?: Record<string,string|undefined>, flag: string,
 *          envKeys?: string[], fallback?: string}} spec
 */
export function resolveOption({ args = [], env = {}, flag, envKeys = [], fallback = undefined }) {
  const index = args.indexOf(flag);
  if (index >= 0) {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`${flag} 缺少取值（用法见文件头）`);
    }
    return value;
  }
  for (const key of envKeys) {
    const raw = env?.[key];
    // 空串视同未设置：CI 里 `ACF_API_URL= node ...` 很常见，空串当值会把
    // base-url 变成 ""，请求打到相对路径、报错信息还指不到根因。
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  }
  return fallback;
}

/**
 * 纯函数：解析连接参数（--base-url / --username / --password）。
 *
 * 抽成纯函数是为了让 demo-seed.selftest.mjs 能离线断言三条判据：
 * 别名生效、显式 CLI 优先、都没有时回退默认——否则这几条只能靠真起一套
 * admin-api 才能验证，而它们恰恰是最容易再次退化的地方。
 */
export function resolveConnectionArgs({ args = [], env = {} } = {}) {
  const baseUrl = resolveOption({
    args, env, flag: "--base-url", envKeys: CONNECTION_ENV_ALIASES["--base-url"], fallback: DEFAULT_BASE_URL,
  });
  const username = resolveOption({
    args, env, flag: "--username", envKeys: CONNECTION_ENV_ALIASES["--username"], fallback: DEFAULT_USERNAME,
  });
  const password = resolveOption({
    args, env, flag: "--password", envKeys: CONNECTION_ENV_ALIASES["--password"],
  });
  // 尾斜杠会让 `${baseUrl}/api/auth/login` 出现双斜杠（部分反代直接 404），
  // 在解析这一层统一削掉，调用方不必再各自处理。
  return { baseUrl: baseUrl.replace(/\/+$/, ""), username, password };
}

/** 纯函数：从任务列表里找同名演示任务（幂等复用的依据） */
export function findExisting(tasks, name) {
  return (tasks ?? []).find((t) => t.name === name);
}

/** 纯函数：演示任务定义（参数化 base 以便多环境重复使用） */
export function demoTaskDefs() {
  return [
    {
      name: `${DEMO_PREFIX}hello-fixed`,
      description: "[demo] 15s 固定频率 node glue——持续产生成功执行",
      runtime: "node",
      triggerType: "fixed_rate",
      fixedRate: 15,
      timeout: 30,
      maxRetry: 1,
      glueSource: `const msg = 'hello from AutoCodeFlow at ' + new Date().toISOString();
console.log(msg);
console.log('demo run complete');
return { ok: true, msg };`,
      glueLanguage: "javascript",
    },
    {
      name: `${DEMO_PREFIX}cron-report`,
      description: "[demo] 每 5 分钟 python glue——cron + timezone 演示",
      runtime: "python",
      triggerType: "cron",
      cronExpression: "*/5 * * * *",
      timezone: "Asia/Shanghai",
      timeout: 60,
      maxRetry: 1,
      glueSource: `import json
print('demo cron report')
result = {"ok": True, "rows": 42}
print(json.dumps(result))
`,
      glueLanguage: "python",
    },
    {
      name: `${DEMO_PREFIX}fragile`,
      description: "[demo] 故意失败的任务——供失败分类/告警演示（不重试，避免演示数据出现两条相同失败）",
      runtime: "node",
      triggerType: "manual",
      timeout: 30,
      maxRetry: 0,
      glueSource: `console.log('about to fail on purpose');
throw new Error('demo intentional failure: check failureReason & error message');
`,
      glueLanguage: "javascript",
    },
  ];
}

/**
 * 选择脚本应主动触发的演示任务，并按名称去重。
 * fixed_rate 由调度器负责；其余演示任务每次运行脚本最多触发一次。
 */
export function triggerTargets(created) {
  const seen = new Set();
  return (created ?? []).filter((entry) => {
    const name = entry?.def?.name;
    const triggerType = entry?.def?.triggerType;
    if (!name || !["manual", "cron"].includes(triggerType) || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

/** 纯函数：按 slug 找 SOP（幂等复用的依据；任务按 name，SOP 按 slug）。 */
export function findSop(sops, slug) {
  return (sops ?? []).find((s) => s.slug === slug);
}

/**
 * 纯函数：演示 SOP 定义（参数化演示任务 id）。
 *
 * 三条 SOP 的验收锚点全部用 kind=platform 的平台任务——这是唯一能
 * 「零配置机器可验」的形态：中台复核会话按 acceptance 真触发一次任务
 * （demo-cron-report / demo-hello-fixed 由本脚本先建好），演示域
 * example.com 只出现在叙事里，不构成外部依赖。
 * task 字段必须传**任务 id**（uuid）：复核会话的 scope 闸门按 id 放行
 * （agent-boundary.service validateScope 精确比对），传任务名会被拒。
 *
 * front-matter 是机器契约（04 §1 / sop-frontmatter.ts 严格校验）：
 * 未知键拒绝、capabilities 枚举封闭、acceptance 发布必填——这里的每条
 * YAML 都按发布门全绿写，教程改字段时对着 sop-frontmatter.ts 的规则改。
 */
export function demoSopDefs(taskIds) {
  const helloId = taskIds?.["demo-hello-fixed"];
  const cronId = taskIds?.["demo-cron-report"];
  if (!helloId || !cronId) {
    throw new Error(
      "demoSopDefs 需要 demo-hello-fixed 与 demo-cron-report 的任务 id（platform 验收锚点）",
    );
  }
  return [
    {
      slug: "demo-sop-portal-morning-check",
      title: "[demo] 门户晨检（browser 能力域）",
      frontMatterYaml: `target:
  application: Chrome
capabilities:
  - browser
acceptance:
  - kind: platform
    check: trigger_task_and_expect_status
    task: ${cronId}
    expect: SUCCEEDED
    timeoutSec: 300
constraints:
  maxDurationSec: 900
  allowedDomains:
    - example.com
clarification:
  owner: center-agent
  maxRounds: 3
`,
      bodyMarkdown: `## 要做什么
检查演示门户 https://example.com 是否可访问：打开首页、确认标题包含
"Example Domain"、记录页面响应时间。这是 browser 能力域的最小演示 SOP。

## 验收
- 平台任务 \`demo-cron-report\` 触发并到 SUCCEEDED（演示形态的机器可验锚点：
  真实 SOP 的 platform 验收会挂业务任务本身；演示里用种子任务代表「门户健康」
  的平台侧事实源）

## 已知情况
- example.com 是 IANA 演示域，稳定可达；真实部署换成企业门户域名并同步
  front-matter 的 \`constraints.allowedDomains\`（裸域名，不含协议/路径）
- allowedDomains 是浏览器工具的导航闸——域外导航会被平台直接拒绝

## 你不必照做
上面没说怎么实现。可以用 Playwright 打开页面，也可以先 curl 探活再决定
是否值得开浏览器——**以平台验收通过为准**。
`,
    },
    {
      slug: "demo-sop-incident-log-archiver",
      title: "[demo] 失败执行归档（filesystem 能力域）",
      frontMatterYaml: `target:
  runtime: node
capabilities:
  - filesystem
acceptance:
  - kind: platform
    check: trigger_task_and_expect_status
    task: ${helloId}
    expect: SUCCEEDED
    timeoutSec: 300
constraints:
  maxDurationSec: 600
clarification:
  owner: human
  maxRounds: 2
`,
      bodyMarkdown: `## 要做什么
把执行记录里最近一条失败执行（任务 \`demo-fragile\`，seed 会先触发它一次）
的失败分类与错误信息整理成一份归档笔记，写到执行器工作区
\`incident-notes/notes.md\`（不存在则创建目录）。

## 验收
- 平台任务 \`demo-hello-fixed\` 触发并到 SUCCEEDED（演示形态的机器可验锚点，
  代表「归档动作完成后的健康检查」；真实 SOP 的 platform 验收会挂业务任务）
- 归档笔记包含失败分类（failure 分类枚举之一）与原始错误信息——人工复核时看

## 已知情况
- \`demo-fragile\` 是故意失败的任务：每次触发都抛
  "demo intentional failure"，失败分类与错误信息稳定可复现
- 工作区路径相对执行器 workspace 解析，不需要绝对路径

## 你不必照做
可以调平台 API 拉执行记录，也可以从任务详情页的时间线手工整理（如果这是
一次性值班动作）——**以平台验收通过为准**。
`,
    },
    {
      slug: "demo-sop-gui-x11-hello",
      title: "[demo] X11 会话 GUI 演示（gui 能力域，Linux）",
      frontMatterYaml: `target:
  application: xterm
capabilities:
  - gui
acceptance:
  - kind: platform
    check: trigger_task_and_expect_status
    task: ${helloId}
    expect: SUCCEEDED
    timeoutSec: 300
constraints:
  maxDurationSec: 600
clarification:
  owner: human
  maxRounds: 3
`,
      bodyMarkdown: `## 要做什么
在 X11/XWayland 会话里对 \`xterm\` 完成 GUI 动作演示：聚焦窗口 → 键入
\`echo gui-demo-ok > gui-demo-marker.txt\` → 回车 → 对目标窗口截图留档。

## 前置条件（缺一即如实不可用，能力上报不含 gui）
- Linux 执行器 + X11/XWayland 会话（含 Xvfb 无头形态）；xdotool + ffmpeg 已装
- 执行器本地权限档 \`hostAccess=app-scoped\` 且白名单含 \`xterm\`
- 中台 \`AGENT_SOP_POLICY_ALLOWED\` 已放宽（把 \`app-scoped\` 加入允许集）——
  中台 standard 档会把本地 app-scoped 钳回 none（roadmap §9.9）

## 验收
- 平台任务 \`demo-hello-fixed\` 触发并到 SUCCEEDED（演示形态的机器可验锚点；
  GUI 动作本身的产物 marker 文件留在工作区供人工核对）

## 已知情况
- GNOME Wayland 原生窗口如实不可达（枚举树里看不到、注入不达）——
  XWayland 客户端（xterm/Electron 应用）不受影响，见 12 号侦察稿 §2.2
- GUI 动作受逐动作白名单复核：每步先核对前台窗口进程名 == xterm，
  坐标越出目标窗口矩形即拒

## 你不必照做
可以先聚焦再键入，也可以用剪贴板粘贴路线绕开输入法——**以平台验收
通过为准**，但每步都会被逐动作复核，绕不开白名单。
`,
    },
  ];
}

async function apiFetch(baseUrl, path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, ok: res.ok, data };
}

/** 拆包 admin-api 全局 {code,message,data} 信封（非信封 passthrough） */
export function unwrap(raw) {
  if (raw && typeof raw === "object" && "data" in raw && ("code" in raw || "message" in raw)) {
    return raw.data;
  }
  return raw;
}

/** 后端 PaginationDto 的 total/totalPages 共同决定需要读取的页数。 */
export function pageCount(data, pageSize = API_PAGE_SIZE) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new Error("invalid pagination pageSize");
  }
  const total = Number(data?.total);
  if (!Number.isInteger(total) || total < 0) {
    throw new Error("paginated response missing valid total");
  }
  const expectedPages = Math.ceil(total / pageSize);
  const reportedPages = Number(data?.totalPages);
  if (!Number.isInteger(reportedPages) || reportedPages < 0 || reportedPages !== expectedPages) {
    throw new Error(
      `paginated response totalPages mismatch: expected ${expectedPages}, received ${String(data?.totalPages)}`,
    );
  }
  if (data?.pageSize !== undefined && Number(data.pageSize) !== pageSize) {
    throw new Error(
      `paginated response pageSize mismatch: expected ${pageSize}, received ${String(data.pageSize)}`,
    );
  }
  return expectedPages;
}

function pageItems(data) {
  const items = Array.isArray(data) ? data : data?.items ?? data?.list ?? data?.data;
  if (!Array.isArray(items)) {
    throw new Error("paginated response missing items/list/data array");
  }
  return items;
}

function expectedItemsOnPage(total, totalPages, page) {
  if (total === 0 && page === 1 && totalPages === 0) return 0;
  if (page < 1 || page > totalPages) return null;
  return page < totalPages ? API_PAGE_SIZE : total - API_PAGE_SIZE * (totalPages - 1);
}

function validatePage(data, requestedPage, expectedTotal, expectedTotalPages) {
  const items = pageItems(data);
  if (!Number.isInteger(Number(data?.page)) || Number(data.page) !== requestedPage) {
    throw new Error(
      `paginated response page mismatch: requested ${requestedPage}, received ${String(data?.page)}`,
    );
  }
  if (!Number.isInteger(Number(data?.pageSize)) || Number(data.pageSize) !== API_PAGE_SIZE) {
    throw new Error(
      `paginated response pageSize mismatch: expected ${API_PAGE_SIZE}, received ${String(data?.pageSize)}`,
    );
  }
  if (!Number.isInteger(Number(data?.total)) || Number(data.total) !== expectedTotal) {
    throw new Error(
      `paginated response total mismatch: expected ${expectedTotal}, received ${String(data?.total)}`,
    );
  }
  if (!Number.isInteger(Number(data?.totalPages)) || Number(data.totalPages) !== expectedTotalPages) {
    throw new Error(
      `paginated response totalPages mismatch: expected ${expectedTotalPages}, received ${String(data?.totalPages)}`,
    );
  }
  const expectedItems = expectedItemsOnPage(expectedTotal, expectedTotalPages, requestedPage);
  if (expectedItems === null || items.length !== expectedItems) {
    throw new Error(
      `paginated response incomplete: page ${requestedPage} expected ${String(expectedItems)} items, received ${items.length}`,
    );
  }
  return items;
}

/** 聚合分页结果，严格校验元数据、每页数量和全局唯一 id。 */
export function aggregatePages(firstData, subsequentData) {
  const firstTotal = Number(firstData?.total);
  const totalPages = pageCount(firstData);
  const firstItems = validatePage(firstData, 1, firstTotal, totalPages);
  if (!Array.isArray(subsequentData) || subsequentData.length !== Math.max(0, totalPages - 1)) {
    throw new Error(
      `paginated response incomplete: expected ${Math.max(0, totalPages - 1)} subsequent pages, received ${String(subsequentData?.length)}`,
    );
  }
  const allItems = [firstItems];
  for (let index = 0; index < subsequentData.length; index += 1) {
    allItems.push(validatePage(subsequentData[index], index + 2, firstTotal, totalPages));
  }
  const items = allItems.flat();
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || item.id.length === 0) {
      throw new Error("paginated response item missing valid id");
    }
    if (ids.has(item.id)) {
      throw new Error(`paginated response duplicate id: ${item.id}`);
    }
    ids.add(item.id);
  }
  if (items.length !== firstTotal) {
    throw new Error(`paginated response incomplete: expected ${firstTotal} items, received ${items.length}`);
  }
  return items;
}

/** 分页拉全资源；每次请求遵守后端 page-size 上限，不静默截断。 */
export async function listAll(baseUrl, path, token, { paginated = true } = {}) {
  const getPage = async (page) => {
    const requestPath = paginated
      ? `${path}${path.includes("?") ? "&" : "?"}page=${page}&pageSize=${API_PAGE_SIZE}`
      : path;
    const res = await apiFetch(baseUrl, requestPath, { token });
    if (!res.ok) {
      throw new Error(`GET ${path} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
    }
    return unwrap(res.data);
  };

  const first = await getPage(1);
  if (!paginated || Array.isArray(first)) return pageItems(first);

  const pages = [];
  for (let page = 2; page <= pageCount(first); page += 1) {
    pages.push(await getPage(page));
  }
  return aggregatePages(first, pages);
}

/**
 * 演示应用定义（最小字段：能撑起 ApplicationDetail 概览 + ?tab=versions 抽屉）。
 * 单独导出便于 selftest 钉住 shape，也便于失败计数报 expectedApps。
 */
export function demoAppDefs() {
  return [
    {
      name: DEMO_APP_NAME,
      version: DEMO_APP_VERSION,
      runtime: "node",
      description: "[demo] 应用详情/版本追溯演示应用（seed 幂等，版本 1.0.0 由上传落快照）",
    },
  ];
}

// ── 最小 zip 生成器（零依赖，structurally-valid：local + CD + EOCD）───────────
// 上传端点 POST /api/applications/upload 是公开 API 里唯一「建应用 + 同时落
// application_versions 快照」的路径（见 application.controller.ts:627/654）。
// 没有直接建版本的 JSON 端点，故种子用这段纯字节构造的 zip 走上传。
// 算法与 admin-api 测试夹具 zip-samples.ts:buildZip 同构，stored(method 0)
// 单条目 manifest.json，比例 1.0、1 条，必过 SEC-05 zip-guard 默认闸。
const ZIP_CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function zipCrc32(buf) {
  let c = 0 ^ -1;
  for (let i = 0; i < buf.length; i += 1) {
    c = (c >>> 8) ^ ZIP_CRC_TABLE[(c ^ buf[i]) & 0xff];
  }
  return (c ^ -1) >>> 0;
}

/** 产出只含 manifest.json 的最小合法 zip（Buffer），供 seed 上传。 */
export function buildDemoZip() {
  const nameBuf = Buffer.from("manifest.json", "utf8");
  const data = Buffer.from('{"runtime":"node","entrypoint":"index.js"}', "utf8");
  const crc = zipCrc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0, 6); // flags
  local.writeUInt16LE(0, 8); // stored
  local.writeUInt16LE(0, 10); // time
  local.writeUInt16LE(0x21, 12); // date: 1980-01-01
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28); // extra len

  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
  cd.writeUInt16LE(20, 4); // version made by
  cd.writeUInt16LE(20, 6); // version needed
  cd.writeUInt16LE(0, 8); // flags
  cd.writeUInt16LE(0, 10); // stored
  cd.writeUInt16LE(0, 12); // time
  cd.writeUInt16LE(0x21, 14); // date
  cd.writeUInt32LE(crc, 16);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt16LE(0, 30); // extra len
  cd.writeUInt16LE(0, 32); // comment len
  cd.writeUInt16LE(0, 34); // disk start
  cd.writeUInt16LE(0, 36); // internal attrs
  cd.writeUInt32LE(0, 38); // external attrs
  cd.writeUInt32LE(0, 42); // local header offset

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // PK\x05\x06
  eocd.writeUInt16LE(0, 4); // disk
  eocd.writeUInt16LE(0, 6); // CD disk
  eocd.writeUInt16LE(1, 8); // entries this disk
  eocd.writeUInt16LE(1, 10); // total entries
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12); // CD size (含条目名，缺了=坏 zip)
  eocd.writeUInt32LE(local.length + nameBuf.length + data.length, 16); // CD offset
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([local, nameBuf, data, cd, nameBuf, eocd]);
}

/**
 * 复用既有 app 前的「版本行存在性」校验（抽屉空假绿的收口）。
 *
 * GET /api/applications/:id/versions 与应用详情抽屉同源（返回已持久化版本
 * 快照，历史数据回退到部署记录）：空数组 ⇒ 抽屉无数据 ⇒ 视为 incomplete。
 * 该端点只读、类级 JwtAuthGuard、无分页/无限流，与 upload 同一套 token 即可。
 * 非 2xx 或信封里不是数组一律 false（fail-closed：宁可重传也不假绿）。
 * @returns {Promise<boolean>} 是否至少有一条版本行
 */
export async function hasAppVersions(baseUrl, token, appId) {
  const res = await apiFetch(
    baseUrl,
    `/api/applications/${encodeURIComponent(String(appId))}/versions`,
    { token },
  );
  if (!res.ok) return false;
  const rows = unwrap(res.data);
  return Array.isArray(rows) && rows.length > 0;
}

/**
 * 幂等播种演示应用：按 name 复用（与 tasks/sops 同一口径）。
 * 唯一建应用路径是 upload（建应用 + 落 application_versions 版本快照）。
 * 上传失败 = 硬失败：不降级为纯 JSON 建应用（那会留下「抽屉无版本行」的
 * 假成功），该 app 计入 appFailed、不计入 apps；下次重跑仍会重试上传。
 *
 * 复用分支不能「名字在就算成功」：旧 fallback 可能在真实库留下无版本 app，
 * 命中即复用会让抽屉空着却永久假绿。复用前先查 GET :id/versions（抽屉同源
 * 端点）：有版本行才复用；无版本行走同一条 upload 补快照（同名 app 幂等复用
 * 并 recordUploadVersion），补不成则计入 appFailed。
 */
export async function seedApplications(baseUrl, token) {
  const existingApps = await listAll(baseUrl, "/api/applications", token, { paginated: false });
  const results = [];
  for (const def of demoAppDefs()) {
    const existing = findExisting(existingApps, def.name);
    if (existing) {
      let hasVersions;
      try {
        hasVersions = await hasAppVersions(baseUrl, token, existing.id);
      } catch (err) {
        // 读面异常不能当成功——否则又是「app 在、抽屉空」的假绿。
        console.error(
          `[demo-seed] ${def.name} version check error: ${err instanceof Error ? err.message : String(err)}`,
        );
        results.push({ def, id: null, reused: false, failed: true });
        continue;
      }
      if (hasVersions) {
        console.log(`[demo-seed] application exists with version rows, reusing: ${def.name}`);
        results.push({ def, id: existing.id, reused: true });
        continue;
      }
      // 旧 fallback 留下的无版本 app 不能按成功计。走同一条 upload 路径补快照：
      // upload 对同名 app 幂等复用并 recordUploadVersion；补不成落到下方 appFailed。
      console.log(
        `[demo-seed] ${def.name} exists but has no version rows — re-uploading to fill snapshot`,
      );
    }

    let app = null;
    try {
      const form = new FormData();
      form.append("file", new Blob([buildDemoZip()], { type: "application/zip" }), "demo-app.zip");
      form.append("name", def.name);
      form.append("runtime", def.runtime);
      form.append("version", def.version);
      const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/applications/upload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      if (res.ok) {
        app = unwrap(data);
      } else {
        console.error(
          `[demo-seed] upload ${def.name} failed (${res.status}): ${JSON.stringify(data).slice(0, 200)}`,
        );
      }
    } catch (err) {
      console.error(
        `[demo-seed] upload ${def.name} error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!app) {
      // 严格模式：不降级建应用。无版本快照的 app 等于演示抽屉为空，按失败计；
      // 不落半个 app 也保证下次 seed 不会误当成「已存在」而永久假绿。
      console.error(
        `[demo-seed] ${def.name} not seeded: upload failed, no version snapshot (hard failure)`,
      );
      results.push({ def, id: null, reused: false, failed: true });
      continue;
    }

    console.log(
      `[demo-seed] application ${existing ? "repaired" : "created"}: ${def.name} (${app?.id})`,
    );
    results.push({
      def,
      id: app?.id,
      reused: false,
      ...(existing ? { healed: true } : {}),
    });
  }
  return results;
}

/**
 * ACF_SEED_SUMMARY.apps / appFailed 的唯一计数口径。
 * 单独导出便于 selftest 用「upload 500」反证钉住：无版本快照的 app 必须
 * 计入 appFailed 且不计入 apps，demo.sh 就位断言据此非零退出。
 */
export function appSeedSummary(seededApps) {
  const rows = Array.isArray(seededApps) ? seededApps : [];
  return {
    apps: rows.filter((r) => !r.failed).length,
    appFailed: rows.filter((r) => r.failed).length,
  };
}

/**
 * SOP 列表的页数（{items,total} 形态：无 totalPages/pageSize 元数据，页数由
 * total 推导——与 tasks 端点全元数据形态不同，故不走 pageCount 的严格校验）。
 */
export function sopPageCount(data, pageSize = API_PAGE_SIZE) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new Error("invalid sop pageSize");
  }
  const total = Number(data?.total);
  if (!Number.isInteger(total) || total < 0) {
    throw new Error("sop list response missing valid total");
  }
  return Math.ceil(total / pageSize);
}

/** 聚合 SOP 分页结果：total 对账 + 全局唯一 id，缺失/重复显式失败。 */
export function aggregateSopPages(firstData, subsequentData) {
  const firstItems = pageItems(firstData);
  const total = Number(firstData?.total);
  const pages = sopPageCount(firstData);
  if (!Array.isArray(subsequentData) || subsequentData.length !== Math.max(0, pages - 1)) {
    throw new Error(
      `sop list incomplete: expected ${Math.max(0, pages - 1)} subsequent pages, received ${String(subsequentData?.length)}`,
    );
  }
  const items = [firstItems, ...subsequentData.map((d) => pageItems(d))].flat();
  if (items.length !== total) {
    throw new Error(`sop list incomplete: expected ${total} items, received ${items.length}`);
  }
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || item.id.length === 0) {
      throw new Error("sop list item missing valid id");
    }
    if (ids.has(item.id)) {
      throw new Error(`sop list duplicate id: ${item.id}`);
    }
    ids.add(item.id);
  }
  return items;
}

/**
 * 分页拉全 SOP（/api/sop 专用的 {items,total} 契约）。
 * pageSize 请求 100 = 后端钳制上限（sop.service.list Math.min(100, ...)）。
 */
export async function listAllSops(baseUrl, token) {
  const getPage = async (page) => {
    const res = await apiFetch(baseUrl, `/api/sop?page=${page}&pageSize=${API_PAGE_SIZE}`, { token });
    if (!res.ok) {
      throw new Error(`GET /api/sop failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
    }
    return unwrap(res.data);
  };

  const first = await getPage(1);
  const pages = [];
  for (let page = 2; page <= sopPageCount(first); page += 1) {
    pages.push(await getPage(page));
  }
  return aggregateSopPages(first, pages);
}

async function main() {
  const args = process.argv.slice(2);
  // 解析走纯函数（见 resolveConnectionArgs）：别名与优先级都在那里被 selftest
  // 钉住，main 只负责取结果——否则这条链又会退回「按 flag 名拼 env」的写法。
  const { baseUrl, username, password } = resolveConnectionArgs({ args, env: process.env });
  const skipTrigger = args.includes("--skip-trigger");

  if (!password) {
    console.error("[demo-seed] missing --password (or ACF_PASSWORD env)");
    process.exit(1);
  }

  // 计数容器：收尾用 ACF_SEED_SUMMARY 一次性吐给 demo.sh，替换掉此前
  // 「固定文案宣称 3 tasks + 3 SOPs」的谎报。
  const summary = {
    tasks: 0,
    tasksFailed: 0,
    expectedTasks: demoTaskDefs().length,
    sops: 0,
    sopFailed: 0,
    sopSkipped: 0,
    expectedSops: DEMO_SOP_COUNT,
    apps: 0,
    appFailed: 0,
    expectedApps: demoAppDefs().length,
  };

  console.log(`[demo-seed] admin-api: ${baseUrl}`);
  const login = await apiFetch(baseUrl, "/api/auth/login", {
    method: "POST",
    body: { username, password },
  });
  if (!login.ok) {
    console.error(`[demo-seed] login failed (${login.status}): ${JSON.stringify(login.data).slice(0, 200)}`);
    process.exit(1);
  }
  const token = unwrap(login.data)?.accessToken;
  if (!token) {
    console.error("[demo-seed] login response missing accessToken");
    process.exit(1);
  }
  console.log("[demo-seed] logged in");

  // The demo triggers a task right after seeding. If the executor has not sent
  // its first heartbeat yet, that trigger fails with "no online executor" and
  // the dashboard opens on a misleading 0% success rate. Wait for one online
  // executor (max 60s) before creating/triggering anything.
  let executorOnline = false;
  for (let i = 0; i < 30; i += 1) {
    const res = await apiFetch(baseUrl, "/api/executors", { token });
    if (res.ok) {
      const body = unwrap(res.data);
      const rows = Array.isArray(body) ? body : (body?.list ?? body?.items ?? []);
      if (rows.some((e) => e.status === "online")) {
        executorOnline = true;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (!executorOnline) {
    console.warn(
      "[demo-seed] no online executor after 60s — seeded triggers will fail; check executor-node logs",
    );
  }

  const existingTasks = await listAll(baseUrl, "/api/tasks", token);

  const created = [];
  for (const def of demoTaskDefs()) {
    const existing = findExisting(existingTasks, def.name);
    if (existing) {
      console.log(`[demo-seed] task exists, reusing: ${def.name}`);
      created.push({ def, id: existing.id, reused: true });
      continue;
    }
    const res = await apiFetch(baseUrl, "/api/tasks", {
      method: "POST",
      token,
      body: def,
    });
    if (!res.ok) {
      console.error(`[demo-seed] create ${def.name} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
      // 不再当场 exit：剩下两条任务仍可建、收尾才能一次性报出真实计数
      // （否则 demo.sh 只看到非零退出码，无法回答「到底缺什么」）。
      summary.tasksFailed += 1;
      continue;
    }
    const id = unwrap(res.data)?.id;
    if (!id) {
      // 建成但拿不到 id：后续 trigger 会拼出 /api/tasks/undefined/trigger，
      // SOP 锚点也会静默指向空——按失败计，别把它算进「已 seed」。
      console.error(`[demo-seed] create ${def.name}: response missing id`);
      summary.tasksFailed += 1;
      continue;
    }
    console.log(`[demo-seed] task created: ${def.name} (${id})`);
    created.push({ def, id, reused: false });
  }
  summary.tasks = created.length;

  if (!skipTrigger) {
    // fixed_rate 由调度器自动跑；cron/manual 演示任务各只主动触发一次。
    for (const { def, id } of triggerTargets(created)) {
      const res = await apiFetch(baseUrl, `/api/tasks/${id}/trigger`, {
        method: "POST",
        token,
        body: {},
      });
      console.log(`[demo-seed] triggered ${def.name}: ${res.ok ? "ok" : `failed (${res.status})`}`);
    }
  }

  // ── 应用种子（demo-app，application detail / 版本抽屉深链取证）──
  // 上传端点同时建应用 + 落 application_versions 快照；幂等按 name 复用。
  const seededApps = await seedApplications(baseUrl, token);
  const appCounts = appSeedSummary(seededApps);
  summary.apps = appCounts.apps;
  summary.appFailed = appCounts.appFailed;

  // ── SOP 种子（demo-sop- 前缀，N-08）──
  // 三条演示 SOP：draft → 无版本才 publish（幂等：发布态不动、工作副本
  // 不覆盖——演示期间的人工改动不回滚）。指派不做：需要 agent 执行器在
  // 线，属教程 05 的前置步骤，不是 seed 的职责。
  const taskMap = Object.fromEntries(created.map(({ def, id }) => [def.name, id]));
  let sopDefs;
  try {
    sopDefs = demoSopDefs(taskMap);
  } catch (e) {
    // 平台锚点缺任务 id ⇒ 整批 SOP 无法建。此前这里只 console.error 一行
    // 就继续往下跑、最后仍报「3 SOP 已 seed」；现在记成 sopSkipped，收尾
    // 计数会显示 0/3，demo.sh 据此如实告警并非零退出。
    console.error(`[demo-seed] skip SOP seed: ${e instanceof Error ? e.message : String(e)}`);
    sopDefs = [];
    summary.sopSkipped = DEMO_SOP_COUNT;
  }
  const existingSops = await listAllSops(baseUrl, token);
  const sops = [];
  for (const def of sopDefs) {
    const existing = findSop(existingSops, def.slug);
    let sopId;
    if (existing) {
      sopId = existing.id;
      console.log(`[demo-seed] sop exists, reusing: ${def.slug}`);
    } else {
      const res = await apiFetch(baseUrl, "/api/sop", {
        method: "POST",
        token,
        body: {
          slug: def.slug,
          title: def.title,
          frontMatterYaml: def.frontMatterYaml,
          bodyMarkdown: def.bodyMarkdown,
        },
      });
      if (!res.ok) {
        // 单条失败不阻断其余两条：计数里如实记一条 sopFailed，收尾统一交代。
        console.error(`[demo-seed] draft ${def.slug} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
        summary.sopFailed += 1;
        continue;
      }
      sopId = unwrap(res.data)?.id;
      if (!sopId) {
        console.error(`[demo-seed] draft ${def.slug}: response missing id`);
        summary.sopFailed += 1;
        continue;
      }
      console.log(`[demo-seed] sop drafted: ${def.slug} (${sopId})`);
    }
    // listVersions 返回裸数组（非分页）；有版本 = 已发布过，不再发布。
    const versions = await listAll(baseUrl, `/api/sop/${sopId}/versions`, token, { paginated: false });
    if (versions.length === 0) {
      const res = await apiFetch(baseUrl, `/api/sop/${sopId}/publish`, {
        method: "POST",
        token,
        body: { changelog: "demo seed 初版" },
      });
      if (!res.ok) {
        // 草稿在库里但没发布 = 演示时看到的是「草稿态、不能指派」，
        // 与「已 seed」的承诺不符，一律按失败计。
        console.error(`[demo-seed] publish ${def.slug} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
        summary.sopFailed += 1;
        continue;
      }
      // publish 返回 { sop, version: SopVersion 实体 }——版本号在 version.version
      const v = unwrap(res.data)?.version;
      console.log(`[demo-seed] sop published: ${def.slug} v${typeof v === "string" ? v : (v?.version ?? "?")}`);
    } else {
      console.log(`[demo-seed] sop already published (${versions.length} version(s)), keeping: ${def.slug}`);
    }
    sops.push({ slug: def.slug, id: sopId });
  }
  summary.sops = sops.length;

  const sopLines = sops.map(({ slug, id }) => `    - ${slug} (${id})`).join("\n");
  const incomplete =
    summary.tasksFailed > 0 ||
    summary.sopFailed > 0 ||
    summary.sopSkipped > 0 ||
    summary.appFailed > 0;
  console.log(`
[demo-seed] done. Open the admin web URL printed by scripts/demo.sh (demo default http://localhost:8088) and check:
  - 执行记录（demo-fragile 应有一条 failed，含失败分类与错误信息）
  - demo-hello-fixed 将每 15s 产生一条成功执行
  - 任务详情页的「依赖 DAG」/ 配置历史 / 通知设置可继续演示
  - 应用详情 ${DEMO_APP_NAME}：/applications/<id>?tab=versions 版本追溯抽屉（${summary.apps}/${summary.expectedApps} 条）
  - SOP 页面 ${summary.sops}/${summary.expectedSops} 条 demo-sop- 前缀的演示 SOP：
${sopLines || "    （无——见上方 sop 相关报错）"}
    教程：docs/tutorials/05-sop-agent-demo.md（指派/执行/GUI 演示的步骤与前置）
卸载：删除 demo- 前缀任务、demo-sop- 前缀 SOP 与 ${DEMO_APP_NAME} 应用即可。`);

  // 机器可读计数：demo.sh 只认这一行（不解析任何人类可读文案），
  // 所以「文案说成功但实际没有」的情况不可能再出现。
  console.log(`ACF_SEED_SUMMARY ${JSON.stringify(summary)}`);

  if (incomplete) {
    console.error(
      `[demo-seed] 未全部就位：tasks ${summary.tasks}/${summary.expectedTasks}` +
        `（失败 ${summary.tasksFailed}），sops ${summary.sops}/${summary.expectedSops}` +
        `（失败 ${summary.sopFailed}，跳过 ${summary.sopSkipped}），apps ${summary.apps}/${summary.expectedApps}` +
        `（失败 ${summary.appFailed}）`,
    );
    console.error("[demo-seed] 按实际计数非零退出；修好上面的报错后重跑本脚本即可补齐（幂等，已有资源复用）");
    process.exitCode = 1;
  }
}

// 仅直接执行时运行（selftest 可 import 纯函数）
// isMainEntry 两侧 realpath 归一：裸的 `import.meta.url === pathToFileURL(argv[1]).href`
// 在 tmpdir/软链调用下恒假 ⇒ 播种器静默 exit 0 且无输出（最贵的假绿形态）。
if (process.argv[1] && isMainEntry(import.meta.url)) {
  main().catch((e) => {
    console.error("[demo-seed] fatal:", e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
