#!/usr/bin/env node
/**
 * 员工工位 v3 · 切片 A 演示种子：ask → 批准 → 重放闭环的真栈前置数据。
 *
 * 对运行中的 admin-api 幂等造一套「两个全局员工 + 一条 ask 闭环 + 一条 deny 闭环」
 * 的最小数据，供 `apps/admin-web/e2e/employee-desk-approval-real-stack.spec.ts`
 * 做第 4 级（真 Chromium）验收。契约冻结在 `docs/plan/employee-desk-v3.md` §2.1/§3/§6，
 * 本脚本只写 A 的写域，不改任何产品代码 / 迁移 / 既有 v2 种子。
 *
 * ## 造数清单
 *
 * 1. 能力注册表：
 *    - `notify.send`：scope `{mode:"supervised", guidance:"L2"}`（write 模式 ⇒ ask 分层）；
 *    - `report.daily`：只读能力（≥1 只读能力，与 v2 口径一致）。
 * 2. ask 员工（全局，projectId 为空）：能力集 `[notify.send, report.daily]`，已发布版本。
 * 3. deny 员工（全局，projectId 为空）：能力集 `[report.daily]`——**不含**
 *    `notify.send`。本仓库没有「同能力、按员工覆盖策略」的写面（approvalPolicy 是
 *    Phase 0 只存不用）；工具→能力键映射在产品代码里钉死 `notify.send`，故 deny 分支
 *    落到「有效能力集交集不含该能力」的 `NOT_IN_EMPLOYEE` 拒绝路径（审计 rejected、
 *    零发送、无审批单），与既有真 PG 用例 `employee-chat-governance-real-pg` ② 同口径。
 * 4. 业务用户（role=user），对两名员工各一条 active grant。
 * 5. mock provider 注册（transport=openai，baseUrl 指向 mock LLM）+ agent 路由指向它；
 * 6. webhook 渠道启用且 config.url 指向 mock `/hook`（私网地址，配合 API 进程的
 *    `AI_ALLOW_PRIVATE_NETWORK=true` / `NOTIF_ALLOW_PRIVATE_NETWORK=true`）。
 *
 * ## 恢复语义
 *
 *  provision 前快照 system_configs（provider 注册表 + agent 路由）与 webhook 渠道原值；
 *  `restore()` / `--clean` 逐条回滚：撤销授权 → 归档员工 → 删除演示用户 → 恢复
 *  provider/路由/渠道。能力注册表是共享资源，仅在本脚本本次新建时删除（幂等复用的保留）。
 *
 * ## 用法
 *
 *   MOCK_LLM_BASE_URL=http://192.168.1.229:4100/v1 \
 *   node scripts/demo-employee-desk-approval-seed.mjs \
 *     --base-url http://localhost:3105 --username admin --password '<ADMIN 口令>'
 *
 *   --clean 回滚上述全部写面；环境变量别名与 flag 一一对应（见 CONNECTION_ENV_ALIASES）。
 *
 * 输出契约：正常跑完最后一行必为机器可读摘要
 *   ACF_EMPLOYEE_DESK_APPROVAL_SEED_SUMMARY {...}
 */

import process from "node:process";

import { isMainEntry } from "./lib/script-entry.mjs";
import { startMockServer } from "./mock-llm-server.mjs";

export const DEFAULT_BASE_URL = "http://localhost:3105";
export const DEFAULT_USERNAME = "admin";

/** mock provider 注册 id / 模型名（与 mock-llm-server 响应 model 对齐）。 */
export const MOCK_PROVIDER_ID = "mock-llm";
export const MOCK_MODEL = "mock-1";

/** 能力键（ask 写能力 + 只读能力）。 */
export const NOTIFY_CAP_KEY = "notify.send";
export const READONLY_CAP_KEY = "report.daily";

/** 两名演示员工名（全局员工；幂等复用与 --clean 定位依据）。 */
export const ASK_EMPLOYEE_NAME = "demo-employee-approval-ask";
export const ASK_EMPLOYEE_TITLE = "演示审批通知工位";
export const DENY_EMPLOYEE_NAME = "demo-employee-approval-deny";
export const DENY_EMPLOYEE_TITLE = "演示拒绝工位";

/** 业务用户（role=user）。 */
export const DEMO_USERNAME = "demo-employee-user-approval";
export const DEMO_USER_EMAIL = "demo-employee-user-approval@autoflow.local";
export const DEMO_USER_PASSWORD_DEFAULT = "Demo@123456";

export const CONNECTION_ENV_ALIASES = {
  "--base-url": ["ACF_BASE_URL", "ACF_API_URL"],
  "--username": ["ACF_USERNAME", "ACF_USER"],
  "--password": ["ACF_PASSWORD"],
  "--user-password": ["ACF_DEMO_USER_PASSWORD"],
  "--mock-base-url": ["MOCK_LLM_BASE_URL"],
};

/** 纯函数：`--help` 文案。 */
export function usageText() {
  return [
    "node scripts/demo-employee-desk-approval-seed.mjs [options]",
    "  --base-url <url>   admin-api 基址（ACF_BASE_URL|ACF_API_URL，默认 http://localhost:3105）",
    "  --username <name>  管理员账号（ACF_USERNAME|ACF_USER，默认 admin）",
    "  --password <pw>    管理员口令（ACF_PASSWORD，无默认值，缺失非零退出）",
    "  --user-password <pw> 演示业务用户口令（ACF_DEMO_USER_PASSWORD，内置强口令）",
    "  --mock-base-url <url> mock LLM 基址（MOCK_LLM_BASE_URL，含 /v1）",
    "  --clean            撤销授权 → 归档员工 → 删除演示用户 → 恢复 provider/路由/渠道",
  ].join("\n");
}

/** 纯函数：CLI flag > env 候选链 > fallback。 */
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
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  }
  return fallback;
}

/** 纯函数：解析连接参数，尾斜杠统一削掉。 */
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
  const userPassword = resolveOption({
    args, env, flag: "--user-password", envKeys: CONNECTION_ENV_ALIASES["--user-password"],
    fallback: DEMO_USER_PASSWORD_DEFAULT,
  });
  const mockBaseUrl = resolveOption({
    args, env, flag: "--mock-base-url", envKeys: CONNECTION_ENV_ALIASES["--mock-base-url"],
    fallback: env?.MOCK_LLM_BASE_URL,
  });
  return {
    baseUrl: (baseUrl ?? "").replace(/\/+$/, ""),
    username,
    password,
    userPassword,
    mockBaseUrl: mockBaseUrl ? mockBaseUrl.replace(/\/+$/, "") : undefined,
  };
}

/** 纯函数：由 mock LLM 基址（含 /v1）推导 hook 接收端地址。 */
export function hookUrlFromMockBase(mockBaseUrl) {
  return `${(mockBaseUrl ?? "").replace(/\/v1\/?$/, "")}/hook`;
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
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, ok: res.ok, data };
}

/** 拆包全局 {code,message,data} 信封；非信封 passthrough。 */
export function unwrap(raw) {
  if (raw && typeof raw === "object" && "data" in raw && ("code" in raw || "message" in raw)) {
    return raw.data;
  }
  return raw;
}

function listItems(raw) {
  const data = unwrap(raw);
  const items = Array.isArray(data) ? data : (data?.items ?? data?.list ?? data?.data);
  if (!Array.isArray(items)) throw new Error("list response missing items/list/data array");
  return items;
}

async function listAll(baseUrl, path, token) {
  const res = await apiFetch(baseUrl, path, { token });
  if (!res.ok) throw new Error(`GET ${path} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  return listItems(res.data);
}

/** 登录取 JWT（ADMIN）。 */
export async function login(baseUrl, username, password) {
  const res = await apiFetch(baseUrl, "/api/auth/login", {
    method: "POST",
    body: { username, password },
  });
  if (!res.ok) throw new Error(`login failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  const token = unwrap(res.data)?.accessToken;
  if (!token) throw new Error("login response missing accessToken");
  return token;
}

function findByKey(rows, key) {
  return (rows ?? []).find((r) => r?.key === key);
}

/** 确保能力存在；返回 {createdKeys, reusedKeys}。ask 能力行带 supervised/L2 scope。 */
export async function ensureCapabilities(baseUrl, token) {
  const existing = await listAll(baseUrl, "/api/capabilities", token);
  const created = [];
  const reused = [];
  const defs = [
    {
      key: NOTIFY_CAP_KEY,
      kind: "skill",
      label: "通知发送",
      visibility: "global",
      description: "[demo] 受控通知外发（员工工位 v3 审批闭环种子）",
      scope: { mode: "supervised", guidance: "L2" },
      manifest: { name: NOTIFY_CAP_KEY, description: "受控通知外发能力" },
    },
    {
      key: READONLY_CAP_KEY,
      kind: "skill",
      label: "日报生成",
      visibility: "global",
      description: "[demo] 只读日报能力（员工工位 v3 种子）",
      scope: { mode: "self_service", guidance: "L1" },
      manifest: { name: READONLY_CAP_KEY, description: "只读日报能力" },
    },
  ];
  for (const def of defs) {
    const found = findByKey(existing, def.key);
    if (found) {
      reused.push(def.key);
      continue;
    }
    const res = await apiFetch(baseUrl, "/api/capabilities", { method: "POST", token, body: def });
    if (!res.ok) throw new Error(`create capability ${def.key} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
    const row = unwrap(res.data);
    if (!row?.id) throw new Error(`create capability ${def.key}: response missing id`);
    created.push(def.key);
  }
  return { created, reused };
}

/** 确保一名全局员工（projectId 省略 ⇒ null）+ 一条已发布版本。 */
export async function ensureEmployee(baseUrl, token, { name, title, capabilitySet }) {
  const existing = await listAll(baseUrl, "/api/employees", token);
  const found = existing.find((e) => e?.name === name && e?.status !== "archived");
  let employeeId;
  let employeeReused = false;
  if (found) {
    employeeId = found.id;
    employeeReused = true;
  } else {
    const res = await apiFetch(baseUrl, "/api/employees", {
      method: "POST",
      token,
      body: { name, title },
    });
    if (!res.ok) throw new Error(`create employee ${name} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
    const row = unwrap(res.data);
    if (!row?.id) throw new Error(`create employee ${name}: response missing id`);
    employeeId = row.id;
  }

  const versions = await listAll(baseUrl, `/api/employees/${employeeId}/versions`, token);
  const published = versions.find((v) => v?.status === "published");
  let versionId;
  let versionReused = false;
  if (published) {
    versionId = published.id;
    versionReused = true;
  } else {
    const draft = await apiFetch(baseUrl, `/api/employees/${employeeId}/versions`, {
      method: "POST",
      token,
      body: {
        personaPrompt: "[demo] 你是演示工位员工，只在被授权能力范围内做事。",
        capabilitySet,
        changelog: "demo approval seed 初版",
      },
    });
    if (!draft.ok) throw new Error(`create draft version failed (${draft.status}): ${JSON.stringify(draft.data).slice(0, 200)}`);
    const draftRow = unwrap(draft.data);
    if (!draftRow?.id) throw new Error("create draft version: response missing id");
    const publish = await apiFetch(baseUrl, `/api/employees/${employeeId}/versions/${draftRow.id}/publish`, {
      method: "POST",
      token,
      body: { changelog: "demo approval seed 发布" },
    });
    if (!publish.ok) throw new Error(`publish version failed (${publish.status}): ${JSON.stringify(publish.data).slice(0, 200)}`);
    const publishedRow = unwrap(publish.data);
    if (!publishedRow?.id) throw new Error("publish version: response missing id");
    versionId = publishedRow.id;
  }
  return { employeeId, versionId, reused: employeeReused && versionReused };
}

/** 确保业务用户存在；复用并对齐口令，返回 userId。 */
export async function ensureUser(baseUrl, token, userPassword) {
  const existing = await listAll(baseUrl, "/api/users", token);
  const found = existing.find((u) => u?.username === DEMO_USERNAME);
  if (found) {
    await apiFetch(baseUrl, `/api/users/${found.id}`, {
      method: "PATCH",
      token,
      body: { password: userPassword },
    });
    return { userId: found.id, reused: true };
  }
  const res = await apiFetch(baseUrl, "/api/users", {
    method: "POST",
    token,
    body: {
      username: DEMO_USERNAME,
      email: DEMO_USER_EMAIL,
      password: userPassword,
      role: "user",
    },
  });
  if (!res.ok) throw new Error(`create demo user failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  const row = unwrap(res.data);
  if (!row?.id) throw new Error("create demo user: response missing id");
  return { userId: row.id, reused: false };
}

/** 确保某员工对业务用户有一条 active grant。 */
export async function ensureGrant(baseUrl, token, employeeId, userId) {
  const existing = await listAll(baseUrl, `/api/employees/${employeeId}/grants`, token);
  const found = existing.find(
    (g) => g?.principalKind === "user" && Number(g?.userId) === Number(userId) && g?.status === "active",
  );
  if (found) return { grantId: found.id, reused: true };
  const res = await apiFetch(baseUrl, `/api/employees/${employeeId}/grants`, {
    method: "POST",
    token,
    body: { principalKind: "user", userId, capabilitySubset: [] },
  });
  if (!res.ok) throw new Error(`create grant failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  const row = unwrap(res.data);
  if (!row?.id) throw new Error("create grant: response missing id");
  return { grantId: row.id, reused: false };
}

/**
 * 纯函数：判断快照里的值是否已被上一轮（或本脚本更早一次运行）污染成 mock。
 *
 * 为什么需要：restore 是「按快照回写」，而快照本身可能在被污染之后才取到
 * （进程崩溃、Ctrl-C、或在 mock 生效期间再跑一次 seed）。此时回写等于把
 * `ai.routes.agent.provider=mock-llm` 与指向 mock 端口的 webhook URL 固化下来，
 * 之后所有真模型调用都会打到已经停掉的 mock 端口上——静默坏掉，比报错更难查。
 * 因此 restore 对「看起来就是 mock」的取值一律不认，改为产品默认值。
 */
export function isContaminatedBaseline(baseline) {
  const provider = baseline?.ai?.agentRoute?.provider ?? "";
  const url = baseline?.webhook?.config?.url ?? "";
  return {
    route: provider === MOCK_PROVIDER_ID,
    webhook: typeof url === "string" && /\/hook(\?|$)/.test(url.trim()),
  };
}

/** 快照 provider 注册表 + agent 路由 + webhook 渠道原值（恢复依据）。 */
export async function snapshotBaseline(baseUrl, token) {
  const aiView = unwrap((await apiFetch(baseUrl, "/api/ai/providers", { token })).data);
  const channels = await listAll(baseUrl, "/api/notification/channels", token);
  const webhook = channels.find((c) => c?.key === "webhook") ?? null;
  return {
    ai: {
      providers: (aiView?.providers ?? []).map((p) => ({ ...p })),
      agentRoute: aiView?.routes?.agent ?? { provider: "", model: "" },
    },
    webhook: webhook ? { enabled: !!webhook.enabled, config: { ...(webhook.config ?? {}) } } : null,
  };
}

/** 注册 mock provider 并把 agent 路由切过去。 */
async function provisionAiAndChannel(baseUrl, token, mockBaseUrl, mockHookUrl) {
  await apiFetch(baseUrl, "/api/ai/providers", {
    method: "PUT",
    token,
    body: {
      id: MOCK_PROVIDER_ID,
      label: "Mock LLM（v3 审批闭环演示）",
      transport: "openai",
      baseUrl: mockBaseUrl,
      model: MOCK_MODEL,
      enabled: true,
      apiKey: "mock",
    },
  });
  await apiFetch(baseUrl, "/api/ai/routes", {
    method: "PUT",
    token,
    body: { purpose: "agent", providerId: MOCK_PROVIDER_ID, model: MOCK_MODEL },
  });
  await apiFetch(baseUrl, "/api/notification/channels/webhook", {
    method: "PATCH",
    token,
    body: { enabled: true, config: { url: mockHookUrl } },
  });
}

/**
 * 主 provision 流程：能力 → 两名员工 → 业务用户 → 授权 → mock provider/路由/渠道。
 * 返回摘要与 baseline（供 restore）。
 *
 * @param {object} opts
 * @param {string} opts.baseUrl admin-api 基址
 * @param {string} opts.token ADMIN JWT
 * @param {string} opts.mockBaseUrl mock LLM 基址（含 /v1）
 * @param {string} [opts.mockHookUrl] mock hook 地址；缺省由 base 推导
 * @param {string} [opts.userPassword] 业务用户口令
 * @param {(msg:string)=>void} [opts.onLog]
 */
export async function provision({ baseUrl, token, mockBaseUrl, mockHookUrl, userPassword, onLog = () => {} }) {
  if (!mockBaseUrl) throw new Error("provision 需要 mockBaseUrl（MOCK_LLM_BASE_URL）");
  const hookUrl = mockHookUrl ?? hookUrlFromMockBase(mockBaseUrl);
  const baseline = await snapshotBaseline(baseUrl, token);

  const caps = await ensureCapabilities(baseUrl, token);
  onLog(`[seed] capabilities created=${caps.created.join(",") || "-"} reused=${caps.reused.join(",") || "-"}`);

  const ask = await ensureEmployee(baseUrl, token, {
    name: ASK_EMPLOYEE_NAME,
    title: ASK_EMPLOYEE_TITLE,
    capabilitySet: [NOTIFY_CAP_KEY, READONLY_CAP_KEY],
  });
  onLog(`[seed] ask employee ${ask.reused ? "reused" : "created"}: ${ask.employeeId}`);

  const deny = await ensureEmployee(baseUrl, token, {
    name: DENY_EMPLOYEE_NAME,
    title: DENY_EMPLOYEE_TITLE,
    capabilitySet: [READONLY_CAP_KEY],
  });
  onLog(`[seed] deny employee ${deny.reused ? "reused" : "created"}: ${deny.employeeId}`);

  const user = await ensureUser(baseUrl, token, userPassword ?? DEMO_USER_PASSWORD_DEFAULT);
  onLog(`[seed] demo user ${user.reused ? "reused" : "created"}: ${user.userId}`);

  const askGrant = await ensureGrant(baseUrl, token, ask.employeeId, user.userId);
  const denyGrant = await ensureGrant(baseUrl, token, deny.employeeId, user.userId);
  onLog(`[seed] grants ask=${askGrant.grantId} deny=${denyGrant.grantId}`);

  await provisionAiAndChannel(baseUrl, token, mockBaseUrl, hookUrl);
  onLog(`[seed] mock provider/route/webhook → ${mockBaseUrl} / ${hookUrl}`);

  return {
    baseline,
    askEmployee: { employeeId: ask.employeeId, versionId: ask.versionId, grantId: askGrant.grantId },
    denyEmployee: { employeeId: deny.employeeId, versionId: deny.versionId, grantId: denyGrant.grantId },
    userId: user.userId,
    created: { capabilities: caps.created, user: user.reused ? null : user.userId },
    reused: { capabilities: caps.reused, user: user.reused ? user.userId : null },
  };
}

/**
 * 恢复 baseline：撤授权 → 归档员工 → 删演示用户 → 恢复 provider/路由/渠道。
 * 仅删除本脚本本次新建的能力（createdCapabilityKeys 由调用方回传）。
 */
export async function restore({ baseUrl, token, baseline, createdCapabilityKeys = [] }) {
  const cleaned = [];
  const restoredWarnings = [];
  const employees = await listAll(baseUrl, "/api/employees", token);
  for (const emp of employees) {
    if (emp?.name !== ASK_EMPLOYEE_NAME && emp?.name !== DENY_EMPLOYEE_NAME) continue;
    const grants = await listAll(baseUrl, `/api/employees/${emp.id}/grants`, token);
    for (const g of grants) {
      if (g?.status === "active") {
        await apiFetch(baseUrl, `/api/employees/${emp.id}/grants/${g.id}/revoke`, { method: "POST", token });
        cleaned.push(`grant:${g.id}`);
      }
    }
    await apiFetch(baseUrl, `/api/employees/${emp.id}/archive`, { method: "POST", token });
    cleaned.push(`employee:${emp.id}`);
  }

  const users = await listAll(baseUrl, "/api/users", token);
  const demoUser = users.find((u) => u?.username === DEMO_USERNAME);
  if (demoUser) {
    await apiFetch(baseUrl, `/api/users/${demoUser.id}`, { method: "DELETE", token });
    cleaned.push(`user:${demoUser.id}`);
  }

  // 恢复 provider：mock 条目是本脚本本次注入的，无论 baseline 里是否残留同名条目都删除
  // （deleteProvider 会一并清掉 `ai.providers.<id>.apiKey` 密钥行）。
  await apiFetch(baseUrl, `/api/ai/providers/${MOCK_PROVIDER_ID}`, { method: "DELETE", token });

  // 快照本身可能已污染（见 isContaminatedBaseline 注释）：污染时不回写 mock 值，
  // 回到「跟随全局 AI_PROVIDER」的空路由 + 关渠道，并留痕在 restoredWarnings。
  const contaminated = isContaminatedBaseline(baseline);
  const routeProvider = contaminated.route ? "" : (baseline?.ai?.agentRoute?.provider ?? "");
  const routeModel = contaminated.route ? "" : (baseline?.ai?.agentRoute?.model ?? "");
  if (contaminated.route) {
    restoredWarnings.push(
      `ai.routes.agent 快照指向 ${MOCK_PROVIDER_ID}（上一轮污染），已改为空路由（跟随全局 AI_PROVIDER）`,
    );
  }
  await apiFetch(baseUrl, "/api/ai/routes", {
    method: "PUT",
    token,
    body: { purpose: "agent", providerId: routeProvider, model: routeModel },
  });

  if (baseline?.webhook) {
    const config = { ...(baseline.webhook.config ?? {}) };
    let enabled = baseline.webhook.enabled;
    if (contaminated.webhook) {
      config.url = "";
      enabled = false;
      restoredWarnings.push("webhook 渠道快照指向 mock /hook 端口（上一轮污染），已清空 url 并关闭渠道");
    }
    await apiFetch(baseUrl, "/api/notification/channels/webhook", {
      method: "PATCH",
      token,
      body: { enabled, config },
    });
  }

  for (const key of createdCapabilityKeys) {
    const existing = await listAll(baseUrl, "/api/capabilities", token);
    const row = findByKey(existing, key);
    if (row) {
      await apiFetch(baseUrl, `/api/capabilities/${row.id}`, { method: "DELETE", token });
      cleaned.push(`capability:${key}`);
    }
  }
  return { cleaned, restoredWarnings };
}

/** 纯函数：拼装摘要（机器可读最后一行）。 */
export function buildSummary(parts) {
  const { baseline, askEmployee, denyEmployee, userId, created, reused, cleaned = [] } = parts;
  return {
    askEmployeeId: askEmployee?.employeeId ?? null,
    askVersionId: askEmployee?.versionId ?? null,
    askGrantId: askEmployee?.grantId ?? null,
    denyEmployeeId: denyEmployee?.employeeId ?? null,
    denyVersionId: denyEmployee?.versionId ?? null,
    denyGrantId: denyEmployee?.grantId ?? null,
    userId: userId ?? null,
    mockProviderId: MOCK_PROVIDER_ID,
    mockModel: MOCK_MODEL,
    created: { capabilities: created?.capabilities ?? [], user: created?.user ?? null },
    reused: { capabilities: reused?.capabilities ?? [], user: reused?.user ?? null },
    cleaned,
    baselineRestored: !baseline ? null : true,
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usageText());
    return;
  }
  const { baseUrl, username, password, userPassword, mockBaseUrl } = resolveConnectionArgs({ args, env: process.env });
  if (!password) throw new Error("缺少管理员口令（--password 或 ACF_PASSWORD）");
  const wantClean = args.includes("--clean");

  const token = await login(baseUrl, username, password);

  if (wantClean) {
    const baseline = await snapshotBaseline(baseUrl, token);
    const { cleaned } = await restore({ baseUrl, token, baseline, createdCapabilityKeys: [] });
    console.log(`[seed] clean 完成: ${cleaned.join(", ") || "-"}`);
    console.log(`ACF_EMPLOYEE_DESK_APPROVAL_SEED_SUMMARY ${JSON.stringify({ cleaned })}`);
    return;
  }

  let localMock = null;
  let resolvedMockBaseUrl = mockBaseUrl;
  if (!resolvedMockBaseUrl) {
    localMock = await startMockServer();
    resolvedMockBaseUrl = localMock.baseUrl;
    console.log(`[seed] 未提供 MOCK_LLM_BASE_URL，已就地启动 mock: ${resolvedMockBaseUrl}`);
  }

  const provisioned = await provision({
    baseUrl,
    token,
    mockBaseUrl: resolvedMockBaseUrl,
    userPassword,
    onLog: (msg) => console.log(msg),
  });

  const summary = buildSummary({ ...provisioned, baseline: provisioned.baseline });
  console.log(`ACF_EMPLOYEE_DESK_APPROVAL_SEED_SUMMARY ${JSON.stringify(summary)}`);

  if (localMock) {
    // CLI 就地起的 mock 随本进程常驻；收到中断信号后关闭。
    await new Promise((resolve) => {
      const stop = () => {
        void localMock.close().finally(resolve);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    });
  }
}

if (isMainEntry(import.meta.url)) {
  main().catch((err) => {
    console.error("[demo-employee-desk-approval-seed] fatal:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
