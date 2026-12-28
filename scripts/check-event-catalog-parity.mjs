#!/usr/bin/env node
/**
 * 事件订阅目录「一处扩展、多处手工同步」的零依赖奇偶守卫。
 *
 * 生成链只覆盖 DTO → openapi.json → api-types.ts；前端选项、i18n 词条、以及
 * 前端事件名→i18n key 的映射都不在生成链里，历次扩展（execution.killed /
 * executor.online）都靠人手同步。本守卫把 7 个面逐一解析成「事件名集合」，
 * 断言它们与后端 SUBSCRIBABLE_EVENTS 完全一致（缺 / 多都红，点名具体文件）。
 *
 * 面（事实源 / 消费点）：
 *   ① 后端常量 SUBSCRIBABLE_EVENTS        event-subscription.util.ts
 *   ② 生成类型 eventTypes union           api-types.ts
 *   ③ 前端选项 EVENT_TYPE_OPTIONS          api/event-subscriptions.ts
 *   ④ 前端映射 EVENT_TYPE_T_KEY            EventSubscriptionsSettings.tsx
 *   ⑤ i18n 词条 eventSub.eventType.*       settings.zh.ts / settings.en.ts
 *   ⑥ OpenAPI enum                         openapi.json
 *
 * i18n 词条键是 camelCase（execution.completed → eventSub.eventType.executionCompleted），
 * 不是事件名本身；所以 ⑤ 的「事件名集合」是通过 ④ 的映射还原的：
 * 每个目录事件必须能在 ④ 找到 key 映射，且该 key 在 zh/en 两侧都存在；
 * 反向还要抓孤儿词条（zh/en 里存在但 ④ 没映射到任何目录事件的 key）。
 *
 * 用法：
 *   node scripts/check-event-catalog-parity.mjs [--root <dir>] [--selftest]
 *   --selftest：从真实文件复制出临时夹具，逐处改坏（删 / 加），真子进程反证必红；
 *               基线（当前 6 项一致）必须绿。
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainEntry } from "./lib/script-entry.mjs";

const SELF = fileURLToPath(import.meta.url);
const REPO_DEFAULT = resolve(dirname(SELF), "..");

const FILES = {
  backend:
    "apps/admin-api/src/modules/event-subscriptions/event-subscription.util.ts",
  apiTypes: "apps/admin-web/src/types/generated/api-types.ts",
  options: "apps/admin-web/src/api/event-subscriptions.ts",
  tKey: "apps/admin-web/src/pages/settings/EventSubscriptionsSettings.tsx",
  zh: "apps/admin-web/src/locales/groups/settings.zh.ts",
  en: "apps/admin-web/src/locales/groups/settings.en.ts",
  openapi: "apps/admin-api/openapi.json",
};

/** 事件名形态：小写段以点分隔（execution.completed 等），禁止模糊匹配。 */
const EVENT_NAME_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/;

function readText(root, rel) {
  return readFileSync(join(root, rel), "utf8");
}

function uniqueMatch(text, re, label) {
  const all = [...text.matchAll(re)];
  if (all.length !== 1) {
    throw new Error(
      `${label}: 期望恰好 1 处锚点，实际 ${all.length} 处（解析面漂移，拒绝模糊匹配）`,
    );
  }
  return all[0];
}

function validateNames(names, label) {
  for (const name of names) {
    if (!EVENT_NAME_RE.test(name)) {
      throw new Error(`${label}: 非法事件名 ${JSON.stringify(name)}`);
    }
  }
  return names;
}

function parseBackend(text) {
  const m = uniqueMatch(
    text,
    /export const SUBSCRIBABLE_EVENTS = \[([\s\S]*?)\] as const;/g,
    FILES.backend,
  );
  return validateNames(
    [...m[1].matchAll(/^\s*"([^"]+)",?\s*$/gm)].map((x) => x[1]),
    FILES.backend,
  );
}

function parseApiTypes(text) {
  const m = uniqueMatch(
    text,
    /eventTypes:\s*\(([^()]*)\)\[\]/g,
    FILES.apiTypes,
  );
  // openapi-typescript 输出版本不同会用单/双引号，提取兼容两种引号。
  return validateNames(
    [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]),
    FILES.apiTypes,
  );
}

function parseOptions(text) {
  const m = uniqueMatch(
    text,
    /export const EVENT_TYPE_OPTIONS = \[([\s\S]*?)\] as const;/g,
    FILES.options,
  );
  return validateNames(
    [...m[1].matchAll(/value:\s*'([^']+)'/g)].map((x) => x[1]),
    FILES.options,
  );
}

function parseTKey(text) {
  const m = uniqueMatch(
    text,
    /const EVENT_TYPE_T_KEY: Record<string, string> = \{([\s\S]*?)\};/g,
    FILES.tKey,
  );
  const pairs = [...m[1].matchAll(/'([^']+)'\s*:\s*'([^']+)'/g)].map((x) => [
    x[1],
    x[2],
  ]);
  validateNames(pairs.map(([name]) => name), FILES.tKey);
  return new Map(pairs);
}

function parseI18n(text, rel) {
  const keys = [...text.matchAll(/^\s*'(eventSub\.eventType\.[^']+)'\s*:/gm)].map(
    (x) => x[1],
  );
  if (new Set(keys).size !== keys.length) {
    throw new Error(`${rel}: eventSub.eventType.* 存在重复 key`);
  }
  return keys;
}

function parseOpenapi(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(`${FILES.openapi}: JSON 不可解析（${err.message}）`);
  }
  const names =
    doc?.components?.schemas?.CreateEventSubscriptionDto?.properties?.eventTypes
      ?.items?.enum;
  if (!Array.isArray(names)) {
    throw new Error(
      `${FILES.openapi}: components.schemas.CreateEventSubscriptionDto.properties.eventTypes.items.enum 缺失`,
    );
  }
  return validateNames(names, FILES.openapi);
}

function collect(root) {
  const backend = parseBackend(readText(root, FILES.backend));
  const apiTypes = parseApiTypes(readText(root, FILES.apiTypes));
  const options = parseOptions(readText(root, FILES.options));
  const tKey = parseTKey(readText(root, FILES.tKey));
  const zh = parseI18n(readText(root, FILES.zh), FILES.zh);
  const en = parseI18n(readText(root, FILES.en), FILES.en);
  const openapi = parseOpenapi(readText(root, FILES.openapi));
  return { backend, apiTypes, options, tKey, zh, en, openapi };
}

function evaluate(facts) {
  const problems = [];
  const wanted = new Set(facts.backend);

  const direct = [
    ["api-types.ts eventTypes union", facts.apiTypes, FILES.apiTypes],
    ["EVENT_TYPE_OPTIONS", facts.options, FILES.options],
    ["EVENT_TYPE_T_KEY keys", [...facts.tKey.keys()], FILES.tKey],
    ["openapi.json enum", facts.openapi, FILES.openapi],
  ];
  for (const [label, names, file] of direct) {
    const got = new Set(names);
    if (got.size !== names.length) {
      problems.push(`${label} 有重复事件名（${file}）`);
    }
    for (const name of wanted) {
      if (!got.has(name)) problems.push(`${label} 缺少事件 ${name}（${file}）`);
    }
    for (const name of got) {
      if (!wanted.has(name)) problems.push(`${label} 多出事件 ${name}（${file}）`);
    }
  }

  // i18n：事件名 → key 由 EVENT_TYPE_T_KEY 精确映射（不做 camelCase 猜测）。
  const wantedKeys = new Set();
  for (const name of facts.backend) {
    const key = facts.tKey.get(name);
    if (key === undefined) {
      problems.push(
        `EVENT_TYPE_T_KEY 缺少事件 ${name} 的 i18n key 映射（${FILES.tKey}）`,
      );
    } else {
      wantedKeys.add(key);
    }
  }
  for (const [locale, keys, rel] of [
    ["zh", facts.zh, FILES.zh],
    ["en", facts.en, FILES.en],
  ]) {
    const got = new Set(keys);
    for (const key of wantedKeys) {
      if (!got.has(key)) problems.push(`i18n ${locale} 缺少词条 ${key}（${rel}）`);
    }
    for (const key of got) {
      if (!wantedKeys.has(key)) problems.push(`i18n ${locale} 多出词条 ${key}（${rel}）`);
    }
  }
  return problems;
}

function report(facts) {
  const rows = [
    ["后端 SUBSCRIBABLE_EVENTS", facts.backend.length, FILES.backend],
    ["api-types eventTypes union", facts.apiTypes.length, FILES.apiTypes],
    ["前端 EVENT_TYPE_OPTIONS", facts.options.length, FILES.options],
    ["前端 EVENT_TYPE_T_KEY", facts.tKey.size, FILES.tKey],
    ["i18n settings.zh", facts.zh.length, FILES.zh],
    ["i18n settings.en", facts.en.length, FILES.en],
    ["openapi.json enum", facts.openapi.length, FILES.openapi],
  ];
  for (const [label, count, file] of rows) {
    console.log(`  ${label}: ${count} 项 — ${file}`);
  }
}

function runMain(root) {
  const facts = collect(root);
  console.log("事件订阅目录奇偶对照：");
  report(facts);
  const problems = evaluate(facts);
  if (problems.length > 0) {
    console.error(`✖ 事件目录漂移（${problems.length} 处）：`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exitCode = 1;
    return false;
  }
  console.log(
    `✔ 7 个面事件目录完全一致（${facts.backend.length} 个事件：${facts.backend.join(", ")}）`,
  );
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// selftest：从真实文件复制夹具，逐处改坏后跑真子进程，断言必红且点名位置。
// ─────────────────────────────────────────────────────────────────────────────

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceOnce(text, from, to, label) {
  const parts = text.split(from);
  if (parts.length !== 2) {
    throw new Error(`selftest 夹具替换失败：${label}（锚点 ${parts.length - 1} 处）`);
  }
  return parts[0] + to + parts[1];
}

function removeLineWith(text, needle, label) {
  const lines = text.split("\n");
  const hits = lines.filter((l) => l.includes(needle));
  if (hits.length !== 1) {
    throw new Error(`selftest 夹具删行失败：${label}（命中 ${hits.length} 行）`);
  }
  const idx = lines.indexOf(hits[0]);
  lines.splice(idx, 1);
  return lines.join("\n");
}

function mutateOpenapi(text, kind) {
  const doc = JSON.parse(text);
  const enums =
    doc.components.schemas.CreateEventSubscriptionDto.properties.eventTypes.items
      .enum;
  const idx = enums.indexOf("execution.killed");
  if (idx < 0) throw new Error("selftest 夹具：openapi enum 缺 execution.killed");
  if (kind === "remove") enums.splice(idx, 1);
  else enums.splice(idx + 1, 0, "extra.event");
  return JSON.stringify(doc, null, 2) + "\n";
}

/**
 * selftest「union 加一项」的锚点**从当前生成物派生**，不写死事件名。
 *
 * 写死时的实测后果（R39 事件目录 6 → 10）：锚点 ` | "deployment.completed")[]`
 * 变成 0 处，**selftest 自己先红**——判据没坏，坏的是夹具。派生之后目录再扩容
 * 也只需后端改一处，夹具自动跟上。引号同样从生成物取（openapi-typescript 不同
 * 版本可能用单/双引号），不假定具体字符。
 *
 * 2026-12-28：`api-types.ts` 里除 `eventTypes: (...)[]` 外，还有 `eventType?: ...`
 * 也完整列举了同一批事件名。夹具若只替换 `"execution.killed"` / 末项 token，
 * 会命中 2 处而触发 `replaceOnce` 的「锚点 2 处」失败。现在两个变体都锚在
 * **完整的 `eventTypes: (...)[]` 联合表达式**上（`uniqueMatch` 保证它恰好 1 处），
 * 既不跳过断言，也不依赖事件名在文件里只出现一次。
 */
const API_TYPES_UNION = (() => {
  const text = readText(REPO_DEFAULT, FILES.apiTypes);
  const m = text.match(/eventTypes:\s*\(([\s\S]*?)\)\[\]/);
  const tokens = m ? [...m[1].matchAll(/["']([^"']+)["']/g)] : [];
  const names = tokens.map((x) => x[1]);
  if (names.length === 0) {
    throw new Error("selftest 夹具：api-types 里找不到 eventTypes union");
  }
  const quote = tokens[0][0][0];
  const killToken = `${quote}execution.killed${quote}`;
  const bodyStart = m[0].indexOf(m[1]);
  const header = m[0].slice(0, bodyStart);
  const footer = m[0].slice(bodyStart + m[1].length);
  const literals = tokens.map((x) => x[0]);
  if (!literals.includes(killToken)) {
    throw new Error("selftest 夹具：api-types eventTypes union 缺 execution.killed");
  }
  return {
    quote,
    from: m[0],
    removeTo:
      header + literals.filter((s) => s !== killToken).join(" | ") + footer,
    addTo:
      header + [...literals, `${quote}extra.event${quote}`].join(" | ") + footer,
  };
})();

const CASES = [
  {
    name: "基线（当前目录一致）→ 绿",
    edits: [],
    expectStatus: 0,
    expectText: "完全一致",
  },
  {
    name: "后端 SUBSCRIBABLE_EVENTS 删一项 → 红",
    edits: [{ file: FILES.backend, kind: "line", needle: '"execution.killed"' }],
    expectStatus: 1,
    expectText: "event-subscription.util.ts",
  },
  {
    name: "后端 SUBSCRIBABLE_EVENTS 加一项 → 红",
    edits: [
      {
        file: FILES.backend,
        kind: "replace",
        from: '  "deployment.completed",',
        to: '  "deployment.completed",\n  "extra.event",',
      },
    ],
    expectStatus: 1,
    expectText: "event-subscription.util.ts",
  },
  {
    name: "api-types union 删一项 → 红",
    edits: [
      {
        file: FILES.apiTypes,
        kind: "replace",
        from: API_TYPES_UNION.from,
        to: API_TYPES_UNION.removeTo,
      },
    ],
    expectStatus: 1,
    expectText: "api-types.ts",
  },
  {
    name: "api-types union 加一项 → 红",
    edits: [
      {
        file: FILES.apiTypes,
        kind: "replace",
        from: API_TYPES_UNION.from,
        to: API_TYPES_UNION.addTo,
      },
    ],
    expectStatus: 1,
    expectText: "api-types.ts",
  },
  {
    name: "EVENT_TYPE_OPTIONS 删一项 → 红",
    edits: [
      {
        file: FILES.options,
        kind: "line",
        needle: "value: 'execution.killed'",
      },
    ],
    expectStatus: 1,
    expectText: "event-subscriptions.ts",
  },
  {
    name: "EVENT_TYPE_OPTIONS 加一项 → 红",
    edits: [
      {
        file: FILES.options,
        kind: "replace",
        from: "  { value: 'deployment.completed' },",
        to: "  { value: 'deployment.completed' },\n  { value: 'extra.event' },",
      },
    ],
    expectStatus: 1,
    expectText: "event-subscriptions.ts",
  },
  {
    name: "EVENT_TYPE_T_KEY 删一项 → 红",
    edits: [
      {
        file: FILES.tKey,
        kind: "line",
        needle: "'execution.killed':",
      },
    ],
    expectStatus: 1,
    expectText: "EventSubscriptionsSettings.tsx",
  },
  {
    name: "EVENT_TYPE_T_KEY 加一项 → 红",
    edits: [
      {
        file: FILES.tKey,
        kind: "replace",
        from: "  'deployment.completed': 'eventSub.eventType.deploymentCompleted',",
        to:
          "  'deployment.completed': 'eventSub.eventType.deploymentCompleted',\n" +
          "  'extra.event': 'eventSub.eventType.extraEvent',",
      },
    ],
    expectStatus: 1,
    expectText: "EventSubscriptionsSettings.tsx",
  },
  {
    name: "i18n zh 删一词条 → 红",
    edits: [
      {
        file: FILES.zh,
        kind: "line",
        needle: "'eventSub.eventType.executionKilled':",
      },
    ],
    expectStatus: 1,
    expectText: "settings.zh.ts",
  },
  {
    name: "i18n en 删一词条 → 红",
    edits: [
      {
        file: FILES.en,
        kind: "line",
        needle: "'eventSub.eventType.executionKilled':",
      },
    ],
    expectStatus: 1,
    expectText: "settings.en.ts",
  },
  {
    name: "i18n zh 多一孤儿词条 → 红",
    edits: [
      {
        file: FILES.zh,
        kind: "replace",
        from: "  'eventSub.field.enabled':",
        to: "  'eventSub.eventType.orphanEvent': '孤儿',\n  'eventSub.field.enabled':",
      },
    ],
    expectStatus: 1,
    expectText: "settings.zh.ts",
  },
  {
    name: "openapi enum 删一项 → 红",
    edits: [{ file: FILES.openapi, kind: "openapi", mode: "remove" }],
    expectStatus: 1,
    expectText: "openapi.json",
  },
  {
    name: "openapi enum 加一项 → 红",
    edits: [{ file: FILES.openapi, kind: "openapi", mode: "add" }],
    expectStatus: 1,
    expectText: "openapi.json",
  },
];

function runSelftest() {
  const root = REPO_DEFAULT;
  // 基线必须来自真实仓库：先跑一遍主判据，当前状态必须是绿的。
  const baseFacts = collect(root);
  const baseProblems = evaluate(baseFacts);
  if (baseProblems.length > 0) {
    console.error("✖ selftest 前置失败：当前仓库事件目录本身就不一致");
    for (const p of baseProblems) console.error(`  - ${p}`);
    process.exitCode = 1;
    return false;
  }

  const originals = new Map();
  for (const rel of Object.values(FILES)) {
    originals.set(rel, readText(root, rel));
  }

  let passed = 0;
  for (const [i, testCase] of CASES.entries()) {
    const tmp = mkdtempSync(join(tmpdir(), "event-catalog-parity-"));
    try {
      const contents = new Map(originals);
      for (const edit of testCase.edits) {
        const before = contents.get(edit.file);
        if (before === undefined) throw new Error(`selftest 夹具未知文件：${edit.file}`);
        let after;
        if (edit.kind === "line") {
          after = removeLineWith(before, edit.needle, edit.file);
        } else if (edit.kind === "replace") {
          after = replaceOnce(before, edit.from, edit.to, edit.file);
        } else if (edit.kind === "openapi") {
          after = mutateOpenapi(before, edit.mode);
        } else {
          throw new Error(`selftest 夹具未知 edit kind：${edit.kind}`);
        }
        contents.set(edit.file, after);
      }
      for (const [rel, text] of contents) {
        const full = join(tmp, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, text, "utf8");
      }
      const result = spawnSync(process.execPath, [SELF, "--root", tmp], {
        encoding: "utf8",
      });
      const out = `${result.stdout ?? ""}${result.stderr ?? ""}`;
      const ok =
        result.status === testCase.expectStatus && out.includes(testCase.expectText);
      if (ok) {
        passed += 1;
        console.log(`  ✔ ${String(i + 1).padStart(2, "0")} ${testCase.name}`);
      } else {
        console.error(
          `  ✖ ${String(i + 1).padStart(2, "0")} ${testCase.name}\n` +
            `     期望 exit=${testCase.expectStatus} 且含 ${JSON.stringify(testCase.expectText)}，` +
            `实际 exit=${result.status}\n${out}`,
        );
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  if (passed !== CASES.length) {
    console.error(`✖ check-event-catalog-parity selftest 失败：${passed}/${CASES.length} 条`);
    process.exitCode = 1;
    return false;
  }
  console.log(`✔ check-event-catalog-parity selftest 通过：${passed}/${CASES.length} 条用例`);
  return true;
}

function parseArgs(argv) {
  let root = REPO_DEFAULT;
  let selftest = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--selftest") selftest = true;
    else if (arg === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root 缺参数");
      root = resolve(value);
    } else if (arg === "-h" || arg === "--help") {
      console.log("用法：node scripts/check-event-catalog-parity.mjs [--root <dir>] [--selftest]");
      return null;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { root, selftest };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`✖ check-event-catalog-parity: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  if (args === null) return;
  try {
    if (args.selftest) {
      if (!runSelftest()) process.exitCode = 1;
    } else if (!runMain(args.root)) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`✖ check-event-catalog-parity: ${err.message}`);
    process.exitCode = 1;
  }
}

if (isMainEntry(import.meta.url)) main();

// 供 selftest / 未来复用：显式导出纯判据（主跑仍走 main()）。
export { collect, evaluate };
