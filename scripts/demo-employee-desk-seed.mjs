#!/usr/bin/env node
/**
 * 员工工位 v2 · 演示数据种子（切片 F，Node ≥18 原生零依赖）。
 *
 * 对运行中的 admin-api 造一套「被授权业务用户可开工」的最小演示闭环：
 *   1) 登录取 JWT（ADMIN）；
 *   2) 幂等确保能力注册：`notify.send`（v2 唯一放开的非只读工具）+ 至少一个
 *      只读能力（`report.daily`）；已有则复用，缺了才 POST；
 *   3) 幂等创建员工（`demo-employee-` 前缀）→ 草稿版本（能力集含上面两个 key）
 *      → 发布；已有已发布版本则复用，不覆盖演示期间的人工改动；
 *   4) 幂等创建业务用户（`demo-employee-user-` 前缀，role=user）；已存在则复用，
 *      并把口令对齐到本脚本生成/传入的值（ADMIN 可直改口令，避免复用旧库时
 *      演示账号口令不可知）；
 *   5) 幂等授权：该业务用户对该员工一条 active grant（capabilitySubset 空 = 不
 *      额外收窄，E∩G=E）。
 *
 * 用法：
 *   node scripts/demo-employee-desk-seed.mjs --base-url http://localhost:3105 \
 *     --username admin --password '<ADMIN 口令>'
 *   环境变量（与 flag 一一对应，别名见 CONNECTION_ENV_ALIASES）：
 *     --base-url ← ACF_BASE_URL | ACF_API_URL
 *     --username ← ACF_USERNAME | ACF_USER
 *     --password ← ACF_PASSWORD
 *   --user-password ← ACF_DEMO_USER_PASSWORD（业务用户口令，缺省内置强口令）
 *   CLI flag 优先于环境变量；base-url 回退 http://localhost:3105、username 回退
 *   admin（password 无默认值，缺了直接非零退出）。
 *
 * 输出契约：正常跑完时最后一行必为机器可读摘要：
 *   ACF_EMPLOYEE_DESK_SEED_SUMMARY {"employeeId":…,"versionId":…,"userId":…,
 *     "grantId":…,"capabilityKey":"notify.send","username":…,"created":{…},
 *     "reused":{…}}
 * 任何一步失败（登录失败、能力/员工/版本/用户/授权未真正就位）即非零退出，
 * 并在 stderr 打印缺失的前置；不复用「名字在就算成功」的假绿分支。
 *
 * 卸载：`--clean` 撤销授权 → 归档员工 → 删除演示用户；能力注册表是共享资源，
 * 本脚本不删除能力（可能被其他员工引用），清理结果逐条打印。
 */
import process from "node:process";

import { isMainEntry } from "./lib/script-entry.mjs";

export const API_PAGE_SIZE = 100;
export const DEFAULT_BASE_URL = "http://localhost:3105";
export const DEFAULT_USERNAME = "admin";

/** 员工名前缀（幂等复用与 --clean 定位依据）。 */
export const EMPLOYEE_NAME_PREFIX = "demo-employee-";
export const DEMO_EMPLOYEE_NAME = `${EMPLOYEE_NAME_PREFIX}notify-desk`;
export const DEMO_EMPLOYEE_TITLE = "演示通知工位";

/** 业务用户名前缀。 */
export const DEMO_USER_PREFIX = "demo-employee-user-";
export const DEMO_USERNAME = `${DEMO_USER_PREFIX}1`;
/** 内置业务用户口令（强口令：大写 + 小写 + 数字 + 符号，≥8 位）。 */
export const DEMO_USER_PASSWORD_DEFAULT = "Demo@123456";
export const DEMO_USER_EMAIL = "demo-employee-user-1@autoflow.local";

/** 本切片唯一放开的非只读能力（v2 契约 §2.1）。 */
export const NOTIFY_CAPABILITY_KEY = "notify.send";
/** 版本能力集里搭配的只读能力（至少一个只读能力，见任务书 §2.7）。 */
export const READONLY_CAPABILITY_KEY = "report.daily";

/**
 * 环境变量别名表：flag → 候选 env（越靠前越优先）。
 * 与 demo-seed.mjs 同口径：文档写法与实现同时生效，删掉任何一项对应写法
 * 就重新变成静默连默认地址（那次故障的判据见 demo-seed.mjs 同表注释）。
 */
export const CONNECTION_ENV_ALIASES = {
  "--base-url": ["ACF_BASE_URL", "ACF_API_URL"],
  "--username": ["ACF_USERNAME", "ACF_USER"],
  "--password": ["ACF_PASSWORD"],
  "--user-password": ["ACF_DEMO_USER_PASSWORD"],
};

/** 纯函数：`--help` 文案（自检钉形状，不真连服务）。 */
export function usageText() {
  return [
    "node scripts/demo-employee-desk-seed.mjs [options]",
    "  --base-url <url>   admin-api 基址（ACF_BASE_URL|ACF_API_URL，默认 http://localhost:3105）",
    "  --username <name>  管理员账号（ACF_USERNAME|ACF_USER，默认 admin）",
    "  --password <pw>    管理员口令（ACF_PASSWORD，无默认值，缺失非零退出）",
    "  --user-password <pw> 演示业务用户口令（ACF_DEMO_USER_PASSWORD，内置强口令）",
    "  --clean            撤销授权 → 归档员工 → 删除演示用户；能力注册表保留",
  ].join("\n");
}

/**
 * 纯函数：解析一个「带取值」的 CLI flag，优先级 CLI > env 候选链 > fallback。
 * 显式写了 flag 却没给值（到结尾，或后面紧跟另一个 --flag）时抛错而不是回落 env。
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
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
  }
  return fallback;
}

/** 纯函数：解析连接参数（CLI > env 别名 > 默认），尾斜杠统一削掉。 */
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
  return {
    baseUrl: (baseUrl ?? "").replace(/\/+$/, ""),
    username,
    password,
    userPassword,
  };
}

/** 纯函数：在能力列表里按 key 找既有能力（幂等复用依据）。 */
export function findCapability(capabilities, key) {
  return (capabilities ?? []).find((c) => c?.key === key);
}

/** 纯函数：在员工列表里按 name 找既有在岗员工（archived 软删行不复用）。 */
export function findEmployee(employees, name) {
  return (employees ?? []).find((e) => e?.name === name && e?.status !== "archived");
}

/** 纯函数：在用户列表里按 username 找既有用户。 */
export function findUser(users, username) {
  return (users ?? []).find((u) => u?.username === username);
}

/** 纯函数：在授权列表里找该用户的 active user 授权。 */
export function findActiveUserGrant(grants, userId) {
  return (grants ?? []).find(
    (g) => g?.principalKind === "user" && Number(g?.userId) === Number(userId) && g?.status === "active",
  );
}

/** 纯函数：演示能力定义（可建性字段最小合法集，过 capability service 语义闸）。 */
export function capabilityDefs() {
  return [
    {
      key: NOTIFY_CAPABILITY_KEY,
      kind: "skill",
      label: "通知发送",
      visibility: "global",
      description: "[demo] 受控通知外发（员工工位 v2 演示种子）",
      manifest: { name: NOTIFY_CAPABILITY_KEY, description: "受控通知外发能力" },
    },
    {
      key: READONLY_CAPABILITY_KEY,
      kind: "skill",
      label: "日报生成",
      visibility: "global",
      description: "[demo] 只读日报能力（员工工位演示种子）",
      manifest: { name: READONLY_CAPABILITY_KEY, description: "只读日报能力" },
    },
  ];
}

/** 纯函数：版本能力集（notify.send + 至少一个只读能力，见任务书 §2.7）。 */
export function versionCapabilitySet() {
  return [NOTIFY_CAPABILITY_KEY, READONLY_CAPABILITY_KEY];
}

/** 纯函数：拼装收尾摘要（created/reused 计数与 id 落位，selftest 钉形状）。 */
export function buildSummary(parts) {
  const { capabilityKey, employeeId, versionId, userId, grantId, username, created, reused, cleaned = [] } = parts;
  return {
    employeeId: employeeId ?? null,
    versionId: versionId ?? null,
    userId: userId ?? null,
    grantId: grantId ?? null,
    capabilityKey,
    username: username ?? null,
    created: { ...created },
    reused: { ...reused },
    cleaned,
  };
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

/** 拆包 admin-api 全局 {code,message,data} 信封（非信封 passthrough）。 */
export function unwrap(raw) {
  if (raw && typeof raw === "object" && "data" in raw && ("code" in raw || "message" in raw)) {
    return raw.data;
  }
  return raw;
}

/** 从各种列表信封里取数组；取不到抛错（fail-closed，不静默当空列表复用）。 */
export function listItems(raw) {
  const data = unwrap(raw);
  const items = Array.isArray(data) ? data : (data?.items ?? data?.list ?? data?.data);
  if (!Array.isArray(items)) {
    throw new Error("list response missing items/list/data array");
  }
  return items;
}

async function listAll(baseUrl, path, token) {
  const res = await apiFetch(baseUrl, path, { token });
  if (!res.ok) {
    throw new Error(`GET ${path} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  }
  return listItems(res.data);
}

/** 确保能力存在：已有复用，缺失 POST 创建；返回 { rows, createdKeys, reusedKeys }。 */
export async function ensureCapabilities(baseUrl, token) {
  const existing = await listAll(baseUrl, "/api/capabilities", token);
  const created = [];
  const reused = [];
  for (const def of capabilityDefs()) {
    const found = findCapability(existing, def.key);
    if (found) {
      reused.push(def.key);
      continue;
    }
    const res = await apiFetch(baseUrl, "/api/capabilities", { method: "POST", token, body: def });
    if (!res.ok) {
      throw new Error(`create capability ${def.key} failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
    }
    const row = unwrap(res.data);
    if (!row?.id) throw new Error(`create capability ${def.key}: response missing id`);
    created.push(def.key);
  }
  return { created, reused };
}

/** 确保演示员工存在（draft 也算就位；版本/发布在 ensureVersion 收口）。 */
export async function ensureEmployee(baseUrl, token) {
  const existing = await listAll(baseUrl, "/api/employees", token);
  const found = findEmployee(existing, DEMO_EMPLOYEE_NAME);
  if (found) {
    return { employeeId: found.id, reused: true };
  }
  const res = await apiFetch(baseUrl, "/api/employees", {
    method: "POST",
    token,
    body: { name: DEMO_EMPLOYEE_NAME, title: DEMO_EMPLOYEE_TITLE },
  });
  if (!res.ok) {
    throw new Error(`create employee failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  }
  const row = unwrap(res.data);
  if (!row?.id) throw new Error("create employee: response missing id");
  return { employeeId: row.id, reused: false };
}

/**
 * 确保员工有一条已发布版本，能力集含 notify.send + 只读能力。
 * 已有已发布版本则复用（不覆盖演示期间人工改动）；只有草稿/无版本则建草稿并发布。
 */
export async function ensureVersion(baseUrl, token, employeeId) {
  const versions = await listAll(baseUrl, `/api/employees/${employeeId}/versions`, token);
  const published = versions.find((v) => v?.status === "published");
  if (published) {
    return { versionId: published.id, reused: true };
  }
  const draftBody = {
    personaPrompt:
      "[demo] 你是演示工位员工，负责按用户请求发送受控通知；只在被授权能力范围内做事。",
    capabilitySet: versionCapabilitySet(),
    changelog: "demo seed 初版（notify.send + 只读能力）",
  };
  const draft = await apiFetch(baseUrl, `/api/employees/${employeeId}/versions`, {
    method: "POST",
    token,
    body: draftBody,
  });
  if (!draft.ok) {
    throw new Error(`create draft version failed (${draft.status}): ${JSON.stringify(draft.data).slice(0, 200)}`);
  }
  const draftRow = unwrap(draft.data);
  if (!draftRow?.id) throw new Error("create draft version: response missing id");

  const publish = await apiFetch(baseUrl, `/api/employees/${employeeId}/versions/${draftRow.id}/publish`, {
    method: "POST",
    token,
    body: { changelog: "demo seed 发布" },
  });
  if (!publish.ok) {
    throw new Error(`publish version failed (${publish.status}): ${JSON.stringify(publish.data).slice(0, 200)}`);
  }
  const publishedRow = unwrap(publish.data);
  if (!publishedRow?.id) throw new Error("publish version: response missing id");
  return { versionId: publishedRow.id, reused: false };
}

/** 确保业务用户存在；复用对齐口令（ADMIN 可直改），返回用户 id。 */
export async function ensureUser(baseUrl, token, userPassword) {
  const existing = await listAll(baseUrl, "/api/users", token);
  const found = findUser(existing, DEMO_USERNAME);
  if (found) {
    // 复用分支：把口令对齐到本脚本口径，避免旧库遗留口令导致演示登录失败。
    const patch = await apiFetch(baseUrl, `/api/users/${found.id}`, {
      method: "PATCH",
      token,
      body: { password: userPassword },
    });
    if (!patch.ok) {
      throw new Error(`align demo user password failed (${patch.status}): ${JSON.stringify(patch.data).slice(0, 200)}`);
    }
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
  if (!res.ok) {
    throw new Error(`create demo user failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  }
  const row = unwrap(res.data);
  if (!row?.id) throw new Error("create demo user: response missing id");
  return { userId: row.id, reused: false };
}

/** 确保该用户对该员工有一条 active user 授权；subset 空 = 不额外收窄。 */
export async function ensureGrant(baseUrl, token, employeeId, userId) {
  const existing = await listAll(baseUrl, `/api/employees/${employeeId}/grants`, token);
  const found = findActiveUserGrant(existing, userId);
  if (found) {
    return { grantId: found.id, reused: true };
  }
  const res = await apiFetch(baseUrl, `/api/employees/${employeeId}/grants`, {
    method: "POST",
    token,
    body: { principalKind: "user", userId, capabilitySubset: [] },
  });
  if (!res.ok) {
    throw new Error(`create grant failed (${res.status}): ${JSON.stringify(res.data).slice(0, 200)}`);
  }
  const row = unwrap(res.data);
  if (!row?.id) throw new Error("create grant: response missing id");
  return { grantId: row.id, reused: false };
}

/** --clean：撤销授权 → 归档员工 → 删除演示用户；能力注册表保留并如实说明。 */
export async function cleanSeed(baseUrl, token) {
  const cleaned = [];
  const notes = [];
  const employees = await listAll(baseUrl, "/api/employees", token);
  const employee = findEmployee(employees, DEMO_EMPLOYEE_NAME);
  if (employee) {
    const grants = await listAll(baseUrl, `/api/employees/${employee.id}/grants`, token);
    // 逐条撤销能定位到的 active grant（clean 不依赖 userId 留存）。
    for (const g of grants) {
      if (g?.status !== "active") continue;
      const res = await apiFetch(baseUrl, `/api/employees/${employee.id}/grants/${g.id}/revoke`, {
        method: "POST",
        token,
        body: {},
      });
      if (res.ok) cleaned.push(`grant:${g.id}`);
      else notes.push(`grant ${g.id} revoke failed (${res.status})`);
    }
    const archive = await apiFetch(baseUrl, `/api/employees/${employee.id}/archive`, {
      method: "POST",
      token,
      body: {},
    });
    if (archive.ok) cleaned.push(`employee:${employee.id}`);
    else notes.push(`employee ${employee.id} archive failed (${archive.status})`);
  } else {
    notes.push("demo employee not found");
  }

  const users = await listAll(baseUrl, "/api/users", token);
  const user = findUser(users, DEMO_USERNAME);
  if (user) {
    const del = await apiFetch(baseUrl, `/api/users/${user.id}`, { method: "DELETE", token });
    if (del.ok) cleaned.push(`user:${user.id}`);
    else notes.push(`user ${user.id} delete failed (${del.status})`);
  } else {
    notes.push("demo user not found");
  }
  notes.push("capabilities kept in registry (shared resource; not deleted by --clean)");
  return { cleaned, notes };
}

async function login(baseUrl, username, password) {
  const login = await apiFetch(baseUrl, "/api/auth/login", {
    method: "POST",
    body: { username, password },
  });
  if (!login.ok) {
    throw new Error(`login failed (${login.status}): ${JSON.stringify(login.data).slice(0, 200)}`);
  }
  const token = unwrap(login.data)?.accessToken;
  if (!token) throw new Error("login response missing accessToken");
  return token;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(usageText());
    return;
  }
  const { baseUrl, username, password, userPassword } = resolveConnectionArgs({ args, env: process.env });
  const clean = args.includes("--clean");

  if (!password) {
    console.error("[demo-employee-desk-seed] missing --password (or ACF_PASSWORD env)");
    process.exit(1);
  }

  console.log(`[demo-employee-desk-seed] admin-api: ${baseUrl}`);
  let token;
  try {
    token = await login(baseUrl, username, password);
  } catch (err) {
    console.error(`[demo-employee-desk-seed] prerequisites: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  console.log("[demo-employee-desk-seed] logged in");

  if (clean) {
    const { cleaned, notes } = await cleanSeed(baseUrl, token);
    for (const note of notes) console.warn(`[demo-employee-desk-seed] clean: ${note}`);
    console.log(`[demo-employee-desk-seed] cleaned: ${cleaned.join(", ") || "(none)"}`);
    console.log(`ACF_EMPLOYEE_DESK_SEED_SUMMARY ${JSON.stringify(buildSummary({
      capabilityKey: NOTIFY_CAPABILITY_KEY,
      created: {},
      reused: {},
      cleaned,
    }))}`);
    return;
  }

  const created = {};
  const reused = {};

  const caps = await ensureCapabilities(baseUrl, token);
  created.capabilities = caps.created;
  reused.capabilities = caps.reused;
  console.log(`[demo-employee-desk-seed] capabilities: created [${caps.created.join(", ") || "-"}] reused [${caps.reused.join(", ") || "-"}]`);

  const emp = await ensureEmployee(baseUrl, token);
  if (emp.reused) reused.employee = emp.employeeId;
  else created.employee = emp.employeeId;
  console.log(`[demo-employee-desk-seed] employee ${emp.reused ? "reused" : "created"}: ${DEMO_EMPLOYEE_NAME} (${emp.employeeId})`);

  const version = await ensureVersion(baseUrl, token, emp.employeeId);
  if (version.reused) reused.version = version.versionId;
  else created.version = version.versionId;
  console.log(`[demo-employee-desk-seed] version ${version.reused ? "reused" : "published"}: ${version.versionId}`);

  const user = await ensureUser(baseUrl, token, userPassword);
  if (user.reused) reused.user = user.userId;
  else created.user = user.userId;
  console.log(`[demo-employee-desk-seed] user ${user.reused ? "reused" : "created"}: ${DEMO_USERNAME} (${user.userId})`);

  const grant = await ensureGrant(baseUrl, token, emp.employeeId, user.userId);
  if (grant.reused) reused.grant = grant.grantId;
  else created.grant = grant.grantId;
  console.log(`[demo-employee-desk-seed] grant ${grant.reused ? "reused" : "created"}: ${grant.grantId}`);

  const summary = buildSummary({
    capabilityKey: NOTIFY_CAPABILITY_KEY,
    employeeId: emp.employeeId,
    versionId: version.versionId,
    userId: user.userId,
    grantId: grant.grantId,
    username: DEMO_USERNAME,
    created,
    reused,
  });
  // 演示登录需要业务用户口令：摘要内带出（仅演示环境，与既有 demo-seed 同口径）。
  summary.userPassword = userPassword;

  console.log(`
[demo-employee-desk-seed] done. 演示闭环：
  - 员工 ${DEMO_EMPLOYEE_NAME}（${emp.employeeId}）已发布版本 ${version.versionId}
  - 业务用户 ${DEMO_USERNAME}（口令见摘要 userPassword）已获授权
  - 工作台以该用户登录 → 「我的员工」可见该行 → 开会话即可走 v2 受控做事旅程
卸载：node scripts/demo-employee-desk-seed.mjs --clean`);

  console.log(`ACF_EMPLOYEE_DESK_SEED_SUMMARY ${JSON.stringify(summary)}`);
}

// 仅直接执行时运行（selftest 可 import 纯函数）。
if (process.argv[1] && isMainEntry(import.meta.url)) {
  main().catch((e) => {
    console.error("[demo-employee-desk-seed] fatal:", e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
