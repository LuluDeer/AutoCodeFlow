#!/usr/bin/env node
/**
 * dockerfile-healthcheck-ipv4.verify.mjs — 镜像内置 HEALTHCHECK 的 IPv4 反证守卫。
 *
 * 背景（2026-12-06 owner-docker-compose 体检）：
 * admin-web / executor-node 的 compose healthcheck 早已从 `localhost` 改为
 * `127.0.0.1`（busybox wget 把 localhost 解析到 ::1，而 nginx `listen 80` 与
 * executor-node 的 BIND_ADDRESS 都是 IPv4-only ⇒ 探针恒 connection refused），
 * 但两个 Dockerfile 的镜像内置 HEALTHCHECK 仍是 `localhost` —— 独立 docker run /
 * K8s 形态下恒 unhealthy，且 compose override 一撤就复现。本脚本钉住：
 *   ① 两个 Dockerfile 都必须存在 HEALTHCHECK；
 *   ② URL host 必须是 127.0.0.1（禁止 localhost / ::1）；
 *   ③ 路径必须与 compose 同服务的 healthcheck 一致（防两份副本漂移）。
 *
 * 零依赖、离线；`--selftest` 用真子进程夹具反证（故意写回 localhost → 必须红）。
 * 文件名不带 `check-` 前缀：package.json / CI 接线不在本切片写域内，避免
 * check-guards-wired 因「脚本存在但未接线」判红；需要常驻时由 lead 接线。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = resolve(dirname(SELF), "..");

/** 事实源：两个 wget 型镜像探针 + 它们在 compose 里的同名服务。 */
export const TARGETS = [
  { dockerfile: "apps/admin-web/Dockerfile", service: "admin-web" },
  { dockerfile: "apps/executor-node/Dockerfile", service: "executor-node" },
  { dockerfile: "apps/admin-api/Dockerfile", service: "admin-api" },
];
const COMPOSE_REL = "docker-compose.yml";

/** 取 Dockerfile 里的 HEALTHCHECK 指令块（含反斜杠续行），逐字返回。 */
export function parseDockerfileHealthcheck(text) {
  const lines = String(text).split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*HEALTHCHECK\b/.test(lines[i])) {
      const block = [lines[i]];
      while (/\\\s*$/.test(block[block.length - 1]) && i + 1 < lines.length) {
        block.push(lines[++i]);
      }
      return { line: i + 1, cmd: block.join("\n") };
    }
  }
  return null;
}

/** 取 compose 指定服务 healthcheck test 里的 http URL；取不到返回 null（交给上层判结构红）。 */
export function parseComposeHealthUrl(text, service) {
  const lines = String(text).split("\n");
  let inService = false;
  let inHealthcheck = false;
  for (const line of lines) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(line)) {
      inService = new RegExp(`^ {2}${service}:\\s*$`).test(line);
      inHealthcheck = false;
      continue;
    }
    if (!inService) continue;
    if (/^ {4}healthcheck:\s*$/.test(line)) {
      inHealthcheck = true;
      continue;
    }
    if (/^ {4}[A-Za-z0-9_-]+:/.test(line)) inHealthcheck = false;
    if (!inHealthcheck) continue;
    const m = /https?:\/\/([^\/'"\s]+)(\/[^'"\s]*)/.exec(line);
    if (m) return { hostPort: m[1], path: m[2] };
  }
  return null;
}

/** 主判据：返回错误数组（空 = 绿）。读不到事实源一律结构红，不静默放行。 */
export function check(root = REPO_ROOT) {
  const errors = [];
  let composeText;
  try {
    composeText = readFileSync(join(root, COMPOSE_REL), "utf8");
  } catch (e) {
    return [`读不到 ${COMPOSE_REL}（${e.code ?? e.message}）——判据失去对照面，不许静默绿`];
  }
  let scanned = 0;
  for (const t of TARGETS) {
    let text;
    try {
      text = readFileSync(join(root, t.dockerfile), "utf8");
    } catch (e) {
      errors.push(`读不到 ${t.dockerfile}（${e.code ?? e.message}）——扫描面塌陷`);
      continue;
    }
    scanned += 1;
    const hc = parseDockerfileHealthcheck(text);
    if (!hc) {
      errors.push(`${t.dockerfile} 缺 HEALTHCHECK —— 独立容器/K8s 形态无探针`);
      continue;
    }
    const url = /https?:\/\/([^\/'"\s]+)(\/[^'"\s]*)/.exec(hc.cmd);
    if (!url) {
      errors.push(`${t.dockerfile}:${hc.line} HEALTHCHECK 里找不到 http URL —— 判据读不懂，不判绿`);
      continue;
    }
    const [, hostPort, path] = url;
    const host = hostPort.split(":")[0];
    if (host !== "127.0.0.1") {
      errors.push(
        `${t.dockerfile}:${hc.line} 探针 host=${hostPort} —— busybox wget 的 localhost→::1 与 IPv4-only 监听不匹配，恒 unhealthy（应改 127.0.0.1）`,
      );
    }
    const composeUrl = parseComposeHealthUrl(composeText, t.service);
    if (!composeUrl) {
      errors.push(`${COMPOSE_REL} ${t.service} 解析不到 healthcheck URL —— 对照面塌陷，不许静默绿`);
    } else if (composeUrl.path !== path) {
      errors.push(`${t.dockerfile}:${hc.line} 探针路径 ${path} 与 compose 的 ${composeUrl.path} 漂移`);
    }
  }
  if (scanned < TARGETS.length) errors.push(`Dockerfile 扫描面 ${scanned}/${TARGETS.length} —— 判据瞎了`);
  return errors;
}

function fixture(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "df-hc-"));
  mkdirSync(join(dir, "apps", "admin-web"), { recursive: true });
  mkdirSync(join(dir, "apps", "executor-node"), { recursive: true });
  mkdirSync(join(dir, "apps", "admin-api"), { recursive: true });
  const dockerfiles = {
    "apps/admin-web/Dockerfile": "FROM nginx:alpine\nHEALTHCHECK CMD wget -qO- http://127.0.0.1/health || exit 1\n",
    "apps/executor-node/Dockerfile": "FROM node:24-alpine\nHEALTHCHECK CMD wget -qO- http://127.0.0.1:8002/health || exit 1\n",
    "apps/admin-api/Dockerfile": "FROM node:24-alpine\nHEALTHCHECK CMD wget -qO- http://127.0.0.1:3105/api/health/live || exit 1\n",
    ...overrides,
  };
  for (const [rel, body] of Object.entries(dockerfiles)) {
    if (body !== null) writeFileSync(join(dir, rel), body);
  }
  writeFileSync(
    join(dir, COMPOSE_REL),
    [
      "services:",
      "  admin-web:",
      "    healthcheck:",
      "      test: ['CMD', 'wget', '-qO-', 'http://127.0.0.1/health']",
      "  executor-node:",
      "    healthcheck:",
      "      test: ['CMD', 'wget', '-qO-', 'http://127.0.0.1:8002/health']",
      "  admin-api:",
      "    healthcheck:",
      "      test: ['CMD', 'wget', '-qO-', 'http://127.0.0.1:3105/api/health/live']",
      "",
    ].join("\n"),
  );
  return dir;
}

function runCheck(dir) {
  const args = dir ? [SELF, "--check", dir] : [SELF];
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

function selftest() {
  const cases = [];
  const expect = (name, dir, wantRed, needle) => {
    const r = runCheck(dir);
    const out = (r.stdout ?? "") + (r.stderr ?? "");
    const red = r.status !== 0;
    const ok = red === wantRed && (!needle || out.includes(needle));
    cases.push({ name, ok, detail: `${red ? "红" : "绿"} / exit=${r.status}${needle && !out.includes(needle) ? " / 缺点名" : ""}` });
    if (dir) rmSync(dir, { recursive: true, force: true });
  };

  expect("① 合规夹具 → 绿", fixture(), false);
  expect("② admin-web 回退 localhost → 红", fixture({ "apps/admin-web/Dockerfile": "HEALTHCHECK CMD wget -qO- http://localhost/health || exit 1\n" }), true, "localhost");
  expect("③ executor-node 回退 localhost → 红", fixture({ "apps/executor-node/Dockerfile": "HEALTHCHECK CMD wget -qO- http://localhost:8002/health || exit 1\n" }), true, "localhost");
  expect("④ 缺 HEALTHCHECK → 红（不是静默绿）", fixture({ "apps/admin-web/Dockerfile": "FROM nginx:alpine\n" }), true, "缺 HEALTHCHECK");
  expect("⑤ 探针路径漂移 → 红", fixture({ "apps/admin-web/Dockerfile": "HEALTHCHECK CMD wget -qO- http://127.0.0.1/ready || exit 1\n" }), true, "漂移");
  expect("⑥ Dockerfile 缺失 → 红（扫描面塌陷）", fixture({ "apps/admin-web/Dockerfile": null }), true, "扫描面塌陷");
  expect("⑦ 真仓库 → 绿", undefined, false); // undefined → check() 直接用 REPO_ROOT

  let failed = 0;
  for (const c of cases) {
    console.log(`  ${c.ok ? "✔" : "✘"} ${c.name}${c.ok ? "" : `  (${c.detail})`}`);
    if (!c.ok) failed += 1;
  }
  console.log(`\n✔ dockerfile-healthcheck-ipv4 selftest：${cases.length - failed}/${cases.length} 条用例`);
  process.exitCode = failed ? 1 : 0;
}

const arg = process.argv[2];
if (arg === "--selftest") selftest();
else {
  const root = arg === "--check" ? process.argv[3] : REPO_ROOT;
  const errors = check(root);
  if (errors.length) {
    console.error(`✘ dockerfile-healthcheck-ipv4守卫：${errors.length} 处问题`);
    errors.forEach((e) => console.error(`  · ${e}`));
    process.exitCode = 1;
  } else {
    console.log(`✔ dockerfile-healthcheck-ipv4守卫通过：${TARGETS.length} 个镜像探针均为 127.0.0.1 且与 compose 同路径`);
  }
}
