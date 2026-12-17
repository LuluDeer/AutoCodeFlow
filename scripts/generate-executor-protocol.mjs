#!/usr/bin/env node
/**
 * A3（DEEP_REVIEW 0ef3bbe §七）完整形态：executor-protocol 的 **zod + pydantic 双生成**。
 *
 * 单一事实源 = `packages/executor-protocol/protocol.json` 的 `schemas` 段（JSON Schema
 * 2020-12 受控子集）。本脚本把它生成到两侧：
 *
 *   - apps/executor-node/src/generated/protocol.schemas.ts   （zod）
 *   - apps/executor-python/generated/protocol_schemas.py     （pydantic）
 *
 * 为什么生成而不是手写两份：此前 ExecuteRequest 在 node 是手写 TS interface、在 python
 * 是 autocodeflow_sdk 里的 pydantic model、在 admin 是拼接的字面量——三处各自演进，只靠
 * 注释互相引用（"见 node execute.ts:xxx parity"），即评审点名的"注释里的 parity"。
 *
 * 纪律（与本项目其它守卫同源）：
 *   ① **受控子集外的关键字必须报错退出**，绝不静默跳过——静默跳过等于契约悄悄失效，
 *      而且是那种永远不会变红的失效（第三次踩同类坑：check-consumer-routes 的规模
 *      下界、A5 的 TTL 语义守卫、A2-B 的落证对账）。
 *   ② 生成物随源码同 commit，由 CI 的 `executor-protocol-drift` job 重跑本脚本并
 *      `git diff --exit-code` 兜底（与 ADR-005 bundle 产物同款纪律）。
 *
 * 用法：node scripts/generate-executor-protocol.mjs
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROTOCOL = resolve(
  ROOT,
  "packages/executor-protocol/protocol.json",
);
const NODE_OUT = resolve(
  ROOT,
  "apps/executor-node/src/generated/protocol.schemas.ts",
);
const PY_OUT = resolve(
  ROOT,
  "apps/executor-python/generated/protocol_schemas.py",
);

/** 受控子集。任何未列出的关键字都会让本脚本抛错（见头注纪律 ①）。 */
const SUPPORTED = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "minimum",
  "maximum",
  "pattern",
  "default",
  "description",
  "$ref",
  "$comment",
]);

const protocol = JSON.parse(readFileSync(PROTOCOL, "utf8"));
const schemas = protocol.schemas;
if (!schemas || typeof schemas !== "object") {
  throw new Error("protocol.json 缺少 schemas 段");
}

// ── 校验 + $ref 解析 ────────────────────────────────────────────────────────

function assertSupported(node, where) {
  if (node === null || typeof node !== "object" || Array.isArray(node)) return;
  for (const key of Object.keys(node)) {
    if (!SUPPORTED.has(key)) {
      throw new Error(
        `A3 生成器：${where} 使用了受控子集外的关键字 "${key}"——` +
          `请扩展 scripts/generate-executor-protocol.mjs 的 SUPPORTED 与两侧发射器` +
          `（静默跳过会让契约悄悄失效）`,
      );
    }
  }
}

/** 解析 `#/$defs/<Name>`，只认本 schemas 段内的顶层名字。 */
function resolveRef(ref, where) {
  const m = /^#\/\$defs\/([A-Za-z0-9_]+)$/.exec(ref);
  if (!m) throw new Error(`A3 生成器：${where} 的 $ref "${ref}" 形态不受支持`);
  const name = m[1];
  if (!Object.prototype.hasOwnProperty.call(schemas, name)) {
    throw new Error(`A3 生成器：${where} 的 $ref 指向未定义的 schema "${name}"`);
  }
  return name;
}

/** 归一化：解 $ref、拆 nullable、校验关键字。返回 {kind, nullable, ...} */
function normalize(node, where) {
  assertSupported(node, where);
  if (node.$ref) return { kind: "ref", ref: resolveRef(node.$ref, where) };
  if (node.enum) {
    // `enum` 里**不得**出现 null：可空性只能由 `type: [..., "null"]` 表达。
    //
    // 为什么必须在这里硬拒（而不是靠 emitter 兜住）：两种目标语言的 enum 形态
    // 都装不下 null，且**报错时机天差地别**——
    //   · zod：`z.enum(["a", null])` 是 TS 类型错误，`tsc` 会红（还算幸运）；
    //   · pydantic：`Literal["a", null]` 里 `null` **不是 Python 名字**，模块
    //     import 不报错（pydantic 延迟求值），只在第一次 model_validate 时抛
    //     `PydanticUserError: ... is not fully defined; you should define 'null'`。
    // 后者是"生成器静默产出坏文件、错误只在运行时炸"，与本文件开头声明的
    // 「碰子集外关键字必须报错退出、不得静默」直接相悖。故在归一化阶段就拦住。
    if (node.enum.includes(null)) {
      throw new Error(
        `A3 生成器：${where} 的 enum 含 null —— 可空性请写进 type（["string","null"]），` +
          `enum 只列非 null 取值。原因：zod 的 z.enum 不接受 null，pydantic 的 ` +
          `Literal[..., null] 里 null 不是 Python 名字（会在运行时才炸）。`,
      );
    }
    // 可空性必须照常解析：enum 分支此前**提前 return 且不带 nullable**，于是
    // `type: ["string","null"] + enum: [...]` 会生成不含 `.nullable()` 的
    // `z.enum([...])` —— zod 侧拒绝 null，而 pydantic 侧（`X | None`）接受，
    // 同一个 schema 两侧判定相反。admin 恰恰对不适用字段**显式发 null**，
    // 所以 zod 侧会把合法流量判成 400（本轮实测：`{"codeSource": null}` 在 node
    // 被拒、在 python 通过）。enum 的 type 也允许写成非数组（"string"）或省略，
    // 故与下方同法归一。
    const enumTypes = Array.isArray(node.type) ? node.type : [node.type];
    return {
      kind: "enum",
      values: node.enum,
      nullable: enumTypes.includes("null"),
      description: node.description,
    };
  }
  const rawType = node.type;
  const types = Array.isArray(rawType) ? rawType : [rawType];
  const nullable = types.includes("null");
  const base = types.filter((t) => t !== "null");
  if (base.length !== 1) {
    throw new Error(
      `A3 生成器：${where} 的 type 必须恰好一个非 null 类型，实际 ${JSON.stringify(rawType)}`,
    );
  }
  const t = base[0];
  const common = {
    nullable,
    default: node.default,
    description: node.description,
  };
  if (t === "string") {
    return { kind: "string", pattern: node.pattern, ...common };
  }
  if (t === "integer" || t === "number") {
    return {
      kind: t === "integer" ? "integer" : "number",
      minimum: node.minimum,
      maximum: node.maximum,
      ...common,
    };
  }
  if (t === "boolean") return { kind: "boolean", ...common };
  if (t === "array") {
    if (!node.items) throw new Error(`A3 生成器：${where} 的 array 缺 items`);
    return {
      kind: "array",
      items: normalize(node.items, `${where}.items`),
      ...common,
    };
  }
  if (t === "object") {
    const props = node.properties ?? null;
    const children = {};
    if (props) {
      for (const [name, child] of Object.entries(props)) {
        assertSupported(child, `${where}.${name}`);
        children[name] = normalize(child, `${where}.${name}`);
      }
    }
    return {
      kind: "object",
      // 无 properties 的 object = 自由字典（zod: z.record / pydantic: dict[str, Any]），
      // 与「空对象类型」区分开——故用 null 而非 {}
      properties: props ? children : null,
      required: new Set(node.required ?? []),
      additionalProperties: node.additionalProperties !== false,
      ...common,
    };
  }
  throw new Error(`A3 生成器：${where} 的 type "${t}" 不受支持`);
}

// 顶层 schema 名：**排除 `$` 前缀（JSON Schema 元关键字）与 `x` 前缀（本仓的
// 段级元数据键）。
//
// ⚠️ `x` 前缀这一条是 **R2-1/P1a 修的既有缺陷**（不是本批新增的语义）：
// D-13/D-14/D-16（commit 746e35f6）给 `schemas` 段加了 `xConsumption` 与
// `xConsumptionNote` 两个**段级元数据键**，但本过滤只排除了 `$` 前缀 ⇒
// 生成器把 `xConsumption`（值是字符串 `"runtime"`，无 `type`）当成一个 schema
// 去归一化 ⇒ `normalize()` 抛 `type "undefined" 不受支持` ⇒
// **`npm run gen:protocol` 整体失败**（连带 `check:protocol-sync` 红灯）。
//
// 修法与既有约定一致：段级元数据一律 `x` 前缀（协议文件里 10 个段都用
// `xConsumption`/`xConsumptionNote`），故生成器把它们当**元数据**跳过。
// ⚠️ 只放宽**顶层名字过滤**，不动 `normalize()` 的关键字白名单 —— 受控子集
// 纪律（头注纪律 ①）保持不变：`schemas` **段内**的任何非受控关键字仍然报错退出。
const names = Object.keys(schemas).filter(
  (k) => !k.startsWith("$") && !k.startsWith("x"),
);
const normalized = {};
for (const name of names) {
  assertSupported(schemas[name], name);
  const n = normalize(schemas[name], name);
  if (n.kind !== "object") {
    throw new Error(`A3 生成器：顶层 schema "${name}" 必须是 object`);
  }
  normalized[name] = n;
}

/**
 * 拓扑序：$ref 指向的 schema 必须先定义（Python 侧直接写目标类名引用，
 * TS 侧引用 `${Name}Schema` 常量——两者都要求被引用者先出现）。
 */
function topoOrder() {
  const seen = new Set();
  const out = [];
  const visit = (name, stack) => {
    if (seen.has(name)) return;
    if (stack.includes(name)) {
      throw new Error(
        `A3 生成器：schemas 存在循环 $ref：${[...stack, name].join(" -> ")}`,
      );
    }
    for (const child of Object.values(normalized[name].properties ?? {})) {
      const refs = [
        child.kind === "ref" ? child.ref : null,
        child.kind === "array" && child.items.kind === "ref"
          ? child.items.ref
          : null,
      ].filter(Boolean);
      for (const r of refs) visit(r, [...stack, name]);
    }
    seen.add(name);
    out.push(name);
  };
  for (const name of names) visit(name, []);
  return out;
}

const orderedNames = topoOrder();

// ── 发射：TypeScript / zod ──────────────────────────────────────────────────

const lit = (v) => JSON.stringify(v);

/**
 * 把 JSON 值渲染成 **Python** 字面量。
 *
 * 与 `lit`（JSON.stringify）的区别只有一个，但那个区别会让生成物**根本无法加载**：
 * JSON 的 `null` 在 Python 里没有同名对象（Python 是 `None`）。`lit` 直接产出
 * `null`，于是 `enum: [..., null]` 会生成
 * `Literal["git", ..., null]` —— 模块 import 时不报错（pydantic 延迟求值），
 * 但任何一次 `model_validate` 都会以
 * `PydanticUserError: TaskConfig is not fully defined; you should define 'null'`
 * 崩掉。即"生成器静默产出坏文件、错误只在运行时炸"，正是本文件开头声明要杜绝的
 * 那类问题（碰子集外关键字要报错退出，不能静默）。
 *
 * zod 侧不受影响：TS 的 `null` 与 JSON 同名，故 zod 继续用 `lit`。
 */
const pyLit = (v) => (v === null ? "None" : JSON.stringify(v));

function zodExpr(node) {
  let expr;
  switch (node.kind) {
    case "ref":
      expr = `${node.ref}Schema`;
      break;
    case "enum":
      expr = `z.enum([${node.values.map(lit).join(", ")}])`;
      break;
    case "string":
      // zod 的 .regex() 只收 RegExp（不收字符串），故包一层 new RegExp
      expr = node.pattern
        ? `z.string().regex(new RegExp(${lit(node.pattern)}))`
        : "z.string()";
      break;
    case "integer":
      expr = "z.number().int()";
      if (node.minimum !== undefined) expr += `.min(${node.minimum})`;
      if (node.maximum !== undefined) expr += `.max(${node.maximum})`;
      break;
    case "number":
      expr = "z.number()";
      if (node.minimum !== undefined) expr += `.min(${node.minimum})`;
      if (node.maximum !== undefined) expr += `.max(${node.maximum})`;
      break;
    case "boolean":
      expr = "z.boolean()";
      break;
    case "array":
      expr = `z.array(${zodExpr(node.items)})`;
      break;
    case "object": {
      if (node.properties === null) {
        // zod v4：z.record 必须显式给出 key schema（v3 的单参数形式已移除）。
        expr = "z.record(z.string(), z.unknown())";
        break;
      }
      const fields = Object.entries(node.properties).map(([name, child]) => {
        let expr = zodExpr(child);
        const hasDefault = child.default !== undefined;
        // 有 default 时 .default() 已让字段可选，再叠 .optional() 会把它变成
        // `T | undefined` 的输入类型（语义变松），故二选一。
        if (hasDefault) expr += `.default(${lit(child.default)})`;
        const optional = !node.required.has(name) && !hasDefault;
        return `  ${JSON.stringify(name)}: ${expr}${optional ? ".optional()" : ""},`;
      });
      // zod v4：.strict()/.passthrough() 已废弃，改用等价的
      // z.strictObject / z.looseObject（语义一致：未知键拒绝/放行）。
      expr = node.additionalProperties
        ? `z.looseObject({\n${fields.join("\n")}\n})`
        : `z.strictObject({\n${fields.join("\n")}\n})`;
      break;
    }
    default:
      throw new Error(`A3 生成器：未知节点 kind ${node.kind}`);
  }
  if (node.nullable) expr += ".nullable()";
  return expr;
}

function zodField(node) {
  let expr = zodExpr(node);
  if (node.default !== undefined) expr += `.default(${lit(node.default)})`;
  return expr;
}

const tsLines = [];
tsLines.push("/**");
tsLines.push(" * GENERATED — DO NOT EDIT.");
tsLines.push(" *");
tsLines.push(" * 来源：`packages/executor-protocol/protocol.json` 的 `schemas` 段（A3 完整形态，");
tsLines.push(" * DEEP_REVIEW 0ef3bbe §七）。由 `node scripts/generate-executor-protocol.mjs` 生成，");
tsLines.push(" * CI 的 executor-protocol-drift job 会重跑并 `git diff --exit-code` 兜底。");
tsLines.push(" *");
tsLines.push(" * 手改本文件会在下次生成时被覆盖，且不会让契约生效——要改请改 protocol.json。");
tsLines.push(" */");
tsLines.push('import { z } from "zod";');
tsLines.push("");
for (const name of orderedNames) {
  const node = normalized[name];
  tsLines.push(`export const ${name}Schema = ${zodField(node)};`);
  tsLines.push(`export type ${name} = z.infer<typeof ${name}Schema>;`);
  tsLines.push("");
}

// ── 发射：Python / pydantic ─────────────────────────────────────────────────

const pyBlocks = [];
let needsLiteral = false;

function pyType(node, required) {
  let t;
  switch (node.kind) {
    case "ref":
      t = node.ref;
      break;
    case "enum": {
      needsLiteral = true;
      // pyLit 而非 lit：JSON 的 null 在 Python 里必须写成 None（见 pyLit 注释）。
      t = `Literal[${node.values.map(pyLit).join(", ")}]`;
      break;
    }
    case "string":
      t = "str";
      break;
    case "integer":
      t = "int";
      break;
    case "number":
      t = "float";
      break;
    case "boolean":
      t = "bool";
      break;
    case "array":
      t = `list[${pyType(node.items, true)}]`;
      break;
    case "object":
      // 内联嵌套对象在上层已被拒绝（见下方发射循环），此处只可能是无 properties 的字典
      t = "dict[str, Any]";
      break;
    default:
      throw new Error(`A3 生成器：未知节点 kind ${node.kind}`);
  }
  return node.nullable || !required ? `${t} | None` : t;
}

function pyFieldAttrs(node, required) {
  const attrs = [];
  if (node.kind === "integer" || node.kind === "number") {
    if (node.minimum !== undefined) attrs.push(`ge=${node.minimum}`);
    if (node.maximum !== undefined) attrs.push(`le=${node.maximum}`);
  }
  if (node.kind === "string" && node.pattern) {
    attrs.push(`pattern=${lit(node.pattern)}`);
  }
  const hasDefault = node.default !== undefined;
  // 列表等可变默认值必须用 default_factory，否则 pydantic 直接报错（共享可变默认值）
  if (hasDefault && Array.isArray(node.default)) {
    attrs.push(
      node.default.length === 0 ? "default_factory=list" : `default_factory=lambda: ${lit(node.default)}`,
    );
  } else if (hasDefault) {
    attrs.push(`default=${lit(node.default)}`);
  } else if (!required) {
    attrs.push("default=None");
  }
  return attrs;
}

for (const name of orderedNames) {
  const node = normalized[name];
  const block = [];
  block.push(`class ${name}(BaseModel):`);
  if (node.description) block.push(`    """${node.description}"""`);
  // `strict=True`：pydantic 默认 **lax** 模式会把数字字符串强转成数字
  // （`'3600'` → `3600`）、把 `0/1/'yes'/'true'` 强转成 bool、把 int 强转成
  // float/str。zod 侧**从不**做这些强转（`z.number().int()` 拒 `'3600'`），
  // 于是同一个 schema 两侧对同一载荷判定相反——lax 模式下协议闸门形同虚设：
  // 它声称"拒绝"的东西在 python 侧全被悄悄改写后接受。
  //
  // 实爆（本轮）：向量 `timeout_seconds-above-max-is-also-a-number`
  // （`{"timeout_seconds": "3600"}`）在 zod 侧被拒、在 pydantic 侧**通过**
  // （强转成 3600），python 套件当场红。这不是向量写错，是闸门本身漏。
  //
  // 语义后果不止于向量：timeout 是**数值**字段，容忍字符串形态就意味着
  // `{"timeout": "0"}`（显式不限时）与 `{"timeout": "3600"}` 都会被 python
  // 静默改写后执行，而 node 直接 400 —— 同一条任务派到两台执行器上一台跑、
  // 一台拒（CONTRACT §3.3 全对等被破坏）。故强转必须关掉。
  //
  // 生产流量不受影响：admin 的派发载荷由 Prisma 实体序列化而来，数值字段恒为
  // JSON 数字、bool 恒为 true/false（strict 只拒绝"类型不对"的输入）。已逐个
  // 验证 protocol.json 全部 valid 向量在 strict 下仍通过。
  block.push(
    `    model_config = ConfigDict(extra=${
      node.additionalProperties ? '"allow"' : '"forbid"'
    }, strict=True)`,
  );
  for (const [field, child] of Object.entries(node.properties ?? {})) {
    // 有 default 的字段恒有值，不加 `| None`（与 zod 的 .default() 语义对齐）
    const required = node.required.has(field) || child.default !== undefined;
    let annotation;
    if (child.kind === "ref") {
      annotation = required ? child.ref : `${child.ref} | None`;
    } else if (child.kind === "object" && child.properties !== null) {
      throw new Error(
        `A3 生成器：内联嵌套对象（${name}.${field}）不受支持——请抽成顶层 schema 再用 $ref` +
          `（内联会在 zod 侧生成匿名类型、两侧形状无法对齐）`,
      );
    } else {
      annotation = pyType(child, required);
    }
    const attrs = pyFieldAttrs(child, required);
    block.push(
      `    ${field}: ${annotation}${attrs.length ? ` = Field(${attrs.join(", ")})` : ""}`,
    );
  }
  // 无字段的 schema（全 passthrough 的空对象）也要有 body，否则语法错误
  if (Object.keys(node.properties ?? {}).length === 0) block.push("");
  pyBlocks.push(block.join("\n"));
}

const pyHeader = [];
pyHeader.push('"""GENERATED — DO NOT EDIT.');
pyHeader.push("");
pyHeader.push("来源：`packages/executor-protocol/protocol.json` 的 `schemas` 段（A3 完整形态，");
pyHeader.push("DEEP_REVIEW 0ef3bbe §七）。由 `node scripts/generate-executor-protocol.mjs` 生成，");
pyHeader.push("CI 的 executor-protocol-drift job 会重跑并 `git diff --exit-code` 兜底。");
pyHeader.push("");
pyHeader.push("手改本文件会在下次生成时被覆盖，且不会让契约生效——要改请改 protocol.json。");
pyHeader.push('"""');
pyHeader.push("from __future__ import annotations");
pyHeader.push("");
pyHeader.push("from typing import Any" + (needsLiteral ? ", Literal" : ""));
pyHeader.push("");
pyHeader.push("from pydantic import BaseModel, ConfigDict, Field");
pyHeader.push("import json");

// ── 发射：R2-1/P1a 的「只读消费段」常量 ─────────────────────────────────────
//
// 背景：R2-1 评估轮查明，protocol.json 的 12 段里**只有 `schemas` 段**被运行时
// 真正消费，其余 11 段全是 `guard-only`（运行时零消费 + 实现侧手抄 N 份）⇒
// 「契约说有、但两端各抄一份」正是漂移宿主。
//
// R2-1/P1a 新增 5 段（networkPolicy / errorStatusCodes / taskFieldAliases /
// timeoutPrecedence / callbackLogRetention），并把它们**以只读常量**发射到两侧：
//   · node：`export const PROTOCOL_NETWORK_POLICY = {...} as const;`
//   · python：`PROTOCOL_NETWORK_POLICY = {...}`
//
// **为什么是「只读常量」而不是 schema**：这 5 段描述的是**执行器内部判定规则**
// （地址清单、状态码语义、别名表、优先级、保留策略），不是**线缆载荷的形状**
// ⇒ 它们**不能**表达成 JSON Schema（那是载荷形状的语言），只能用「规则表」的形式。
//
// **P1a 只生成、不接线**：两侧运行时的判定逻辑**本批不动**（P1b 才改行为）。
// 生成的常量在 P1a 里**没有运行时消费者** ⇒ 仍然是 `guard-only`。
// （D-16 判据：`guard-only` 声明要求「不存在非 spec 消费者」——若 P1a 就接线，
//  声明必须同步改成 `runtime`，那属于 P1b。）
//
// **值必须是逐字节可比的**：两侧发射的是**同一份 JSON**（`JSON.stringify` 的
// 键序由 protocol.json 的解析序决定，两侧一致）⇒ 「两侧常量逐字节相等」可被
// 守卫断言，而不需要任何语言相关的解释器。

/** R2-1/P1a 新增的只读消费段（键名 → 协议里的段名）。 */
const READ_ONLY_SEGMENTS = [
  ["networkPolicy", "NETWORK_POLICY"],
  ["errorStatusCodes", "ERROR_STATUS_CODES"],
  ["taskFieldAliases", "TASK_FIELD_ALIASES"],
  ["timeoutPrecedence", "TIMEOUT_PRECEDENCE"],
  ["callbackLogRetention", "CALLBACK_LOG_RETENTION"],
];

// 逐段剔除 `x` 前缀的元数据键（段级声明，不是规则本体）
function stripMeta(seg) {
  const out = {};
  for (const [k, v] of Object.entries(seg)) {
    if (k.startsWith("x") || k.startsWith("$")) continue;
    out[k] = v;
  }
  return out;
}

for (const [segName, constName] of READ_ONLY_SEGMENTS) {
  const seg = protocol[segName];
  if (!seg || typeof seg !== "object") {
    throw new Error(
      `A3 生成器：只读消费段 "${segName}" 不存在或不是对象 —— ` +
        `P1a 的发射器与 protocol.json 的段清单必须同步`,
    );
  }
  const payload = stripMeta(seg);
  // node：`as const` 让字面量类型可被 TS 推断（只读）。
  tsLines.push(
    `/** 只读消费段 \`${segName}\`（R2-1/P1a）—— 由 protocol.json 生成，勿手改。 */`,
  );
  tsLines.push(`export const PROTOCOL_${constName} = ${JSON.stringify(payload, null, 2)} as const;`);
  tsLines.push("");
}

// python：同一份 JSON（键序与 node 侧一致 ⇒ 可逐字节比对）
pyHeader.push("");
pyHeader.push("# ---------------------------------------------------------------------------");
pyHeader.push("# R2-1/P1a 只读消费段常量 —— 由 protocol.json 生成，勿手改。");
pyHeader.push("# 与 node 侧 `generated/protocol.schemas.ts` 的同名单量**逐字节一致**");
pyHeader.push("# （同一份 JSON 序列化 ⇒ 可被守卫直接比对）。");
pyHeader.push("# ---------------------------------------------------------------------------");
pyHeader.push("");

// python：同一份 JSON（键序与 node 侧一致 ⇒ 可逐字节比对）。
//
// ⚠️ **不能把 `JSON.stringify` 的输出直接当 Python 字面量**（本轮实测踩到）：
// JSON 的 `true`/`false` 在 Python 里是 `True`/`False` ⇒ 生成的 .py **import
// 即 NameError**（`NameError: name 'false' is not defined`）。`pyLit` 只处理了
// `null`→`None`，**没处理 bool** —— 因为它原先只用于 enum 的元素（enum 里出现
// bool 极少见），而本段是**整段 JSON**（bool 遍地）。
//
// ⇒ 解法：把同一份 JSON 文本放进 **raw 三引号字符串**，再用 `json.loads` 解析。
// 好处有二：① 语言字面量问题彻底消失（JSON 文本不是 Python 源码）；②
// **值与 node 侧是同一份 JSON 文本解析出来的结果** ⇒ 「两侧常量相等」是
// **构造性保证**，不是巧合。
const pyConstBlocks = [];
for (const [segName, constName] of READ_ONLY_SEGMENTS) {
  const payload = stripMeta(protocol[segName]);
  const jsonText = JSON.stringify(payload, null, 2);
  // raw 字符串不能以反斜杠结尾（否则续行转义）；JSON 文本不会以 `\` 结尾，
  // 但仍显式断言 —— 生成器不许产出语法错误的文件。
  if (jsonText.endsWith("\\")) {
    throw new Error(
      `A3 生成器：只读段 ${segName} 的 JSON 以反斜杠结尾，无法放入 raw 字符串`,
    );
  }
  pyConstBlocks.push(
    `PROTOCOL_${constName} = json.loads(r"""\n${jsonText}\n""")`,
  );
}

// ── 写出 ────────────────────────────────────────────────────────────────────

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
  console.log(`A3 生成：${path.replace(ROOT + "\\", "").replace(ROOT + "/", "")}`);
}

// ── R89（ADR-034 步骤 1）：网络类别表（单一事实源）────────────────────────
//
// 单一事实源 = `protocol.json` 的 `networkPolicy.categories`。三端**都读生成物**，
// 不再各抄一份类别/标签表（此前：admin 一份粗标签表 + node 一份 + python 一份，
// 改名/新增类别要改 3–7 处且漏一处不报错）。
//
// 生成物内容：
//   · CATEGORY_ORDER        —— 契约类别（node/python 的标签逐字同此）
//   · ALLOWED_UNDER_PRIVATE  —— 哪些类别可被开关解锁（= switch.semantics 的机器可读形态）
//   · END_LABELS.admin      —— admin 侧的**粗标签**映射（只解决历史命名差异，不参与判定）
//
// **校验先于落盘**（与 metadata 块同款姿态）：order 非空、allowed 成员都在 order 里、
// endLabels 的键与值都必须是已知标签 —— 任一不成立就 throw（空表 = 判据被关灯）。
const categories = protocol.networkPolicy?.categories;
if (!categories || !Array.isArray(categories.order) || categories.order.length === 0) {
  throw new Error(
    "protocol.json 的 networkPolicy.categories.order 缺失或为空 —— ADR-034 要求类别单一事实源非空（空表 = 判据被关灯）",
  );
}
if (
  !Array.isArray(categories.allowedUnderPrivateNetwork) ||
  categories.allowedUnderPrivateNetwork.some((k) => !categories.order.includes(k))
) {
  throw new Error(
    "protocol.json 的 networkPolicy.categories.allowedUnderPrivateNetwork 含不在 order 里的类别 —— 契约自相矛盾",
  );
}
const adminLabels = categories.endLabels?.admin;
if (!adminLabels || typeof adminLabels !== "object") {
  throw new Error(
    "protocol.json 的 networkPolicy.categories.endLabels.admin 缺失 —— admin 的历史标签映射无处可寻",
  );
}
const knownLabels = new Set([
  ...categories.order,
  ...Object.values(adminLabels),
]);
for (const key of categories.order) {
  if (!(key in adminLabels)) {
    throw new Error(
      `networkPolicy.categories.endLabels.admin 缺类别 ${key} 的映射 —— admin 无法从生成物派生标签`,
    );
  }
  if (!knownLabels.has(adminLabels[key])) {
    throw new Error(
      `networkPolicy.categories.endLabels.admin.${key} 指向未知标签 ${adminLabels[key]}`,
    );
  }
}

// ── switch.semantics 文案 ↔ 类别表不变式（零依赖纯函数；fail-closed）──────────
//
// `switch.semantics` 是人读文案，「其余<N>类（...）」必须与机器可读的
// `categories.order` 去掉 `allowedUnderPrivateNetwork` 后的集合逐字一致。
// 两者分叉（例如把 6 类写成「五类」）曾经无人拦截 ⇒ 这里在落盘前硬闸。
const SWITCH_SEMANTICS_PROTOCOL_REL = "packages/executor-protocol/protocol.json";
const CN_NUMERALS = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
};

function cnNumeralToInt(text) {
  if (text in CN_NUMERALS) return CN_NUMERALS[text];
  if (text === "十") return 10;
  const tens = /^([二两三四五六七八九])?十([零一二三四五六七八九])?$/.exec(text);
  if (tens) {
    return (tens[1] ? CN_NUMERALS[tens[1]] : 1) * 10 + (tens[2] ? CN_NUMERALS[tens[2]] : 0);
  }
  return NaN;
}

/** 解析 protocol 对象并校验开关语义文案；任一不一致抛错（不放行）。 */
export function validateSwitchSemantics(protocol) {
  const where = SWITCH_SEMANTICS_PROTOCOL_REL + " 的 networkPolicy.switch.semantics";
  const semantics = protocol?.networkPolicy?.switch?.semantics;
  if (typeof semantics !== "string" || !semantics) {
    throw new Error(`${where} 缺失或非字符串 —— 无法校验开关语义文案（fail-closed）`);
  }
  const categories = protocol?.networkPolicy?.categories;
  const order = categories?.order;
  const allowed = categories?.allowedUnderPrivateNetwork;
  if (!Array.isArray(order) || order.length === 0 || !Array.isArray(allowed)) {
    throw new Error(
      `${where}：${SWITCH_SEMANTICS_PROTOCOL_REL} 的 networkPolicy.categories.order / ` +
        `allowedUnderPrivateNetwork 缺失或畸形 —— 无法推导期望类别集合（fail-closed）`,
    );
  }
  if (allowed.some((k) => !order.includes(k)) || new Set(order).size !== order.length) {
    throw new Error(
      `${where}：categories.allowedUnderPrivateNetwork 含不在 order 的类别，或 order 有重复项 —— ` +
        `契约自相矛盾（fail-closed）`,
    );
  }
  // 期望集合 = order 去掉 allowed 中的项，保留原顺序（机器可读事实源）。
  const expected = order.filter((k) => !allowed.includes(k));

  const countMatch = /其余([零一二两三四五六七八九十]+)类/.exec(semantics);
  if (!countMatch) {
    throw new Error(
      `${where} 解析「其余<N>类」失败，实际文案：${JSON.stringify(semantics)}` +
        `（期望见 ${SWITCH_SEMANTICS_PROTOCOL_REL}）`,
    );
  }
  const declared = cnNumeralToInt(countMatch[1]);
  if (!Number.isInteger(declared)) {
    throw new Error(`${where} 的中文数字「${countMatch[1]}」无法解析（fail-closed）`);
  }
  const listMatch = /（([^（）]*)）/.exec(semantics);
  if (!listMatch) {
    throw new Error(
      `${where} 缺少括号内类别名列表，实际文案：${JSON.stringify(semantics)}`,
    );
  }
  const actual = listMatch[1].split("/").map((s) => s.trim()).filter(Boolean);
  if (actual.length === 0 || actual.some((k) => !/^[A-Za-z][A-Za-z0-9]*$/.test(k))) {
    throw new Error(
      `${where} 括号内类别名列表解析失败，实际：${JSON.stringify(listMatch[1])}`,
    );
  }

  const expectedText = JSON.stringify(expected);
  const actualText = JSON.stringify(actual);
  if (declared !== expected.length) {
    throw new Error(
      `${where}：「其余${countMatch[1]}类」声明 ${declared} 类，但期望集合有 ${expected.length} 类` +
        `（order 去掉 allowedUnderPrivateNetwork）—— 文案与事实源不符` +
        `（${SWITCH_SEMANTICS_PROTOCOL_REL}；期望 ${expectedText}，实际声明 ${declared}）`,
    );
  }
  if (declared !== actual.length) {
    throw new Error(
      `${where}：「其余${countMatch[1]}类」声明 ${declared} 类，但括号内实际列了 ${actual.length} 类` +
        ` —— 文案自相矛盾（${SWITCH_SEMANTICS_PROTOCOL_REL}；期望 ${expectedText}，实际 ${actualText}）`,
    );
  }
  const expectedSet = [...expected].sort();
  const actualSet = [...actual].sort();
  if (JSON.stringify(expectedSet) !== JSON.stringify(actualSet)) {
    throw new Error(
      `${where}：括号内类别名与期望集合不等（多/少/错名）` +
        `（${SWITCH_SEMANTICS_PROTOCOL_REL}；期望 ${expectedText}，实际 ${actualText}）`,
    );
  }
  return true;
}

// 主流程调用：校验先于任何生成物落盘（与 categories / metadata 块同款姿态）。
validateSwitchSemantics(protocol);

const CATEGORY_ORDER_JSON = JSON.stringify(categories.order);
const ALLOWED_JSON = JSON.stringify(categories.allowedUnderPrivateNetwork);
const ADMIN_LABELS_JSON = JSON.stringify(adminLabels);
const CATEGORY_HEADER = [
  "// ⚠️ 生成物，勿手改 —— 由 scripts/generate-executor-protocol.mjs 生成。",
  "// 来源：packages/executor-protocol/protocol.json 的 networkPolicy.categories（ADR-034 步骤 1）。",
  "// 语义：类别单一事实源；CATEGORY_ORDER = 契约类别；ALLOWED_UNDER_PRIVATE = 开关唯一可解锁的类别；",
  "//        END_LABELS.admin = admin 侧的历史标签映射（不参与判定，只改名）。",
];
const tsCategories = `${CATEGORY_HEADER.join("\n")}
export const CATEGORY_ORDER: readonly string[] = ${CATEGORY_ORDER_JSON};
export const ALLOWED_UNDER_PRIVATE: readonly string[] = ${ALLOWED_JSON};
export const END_LABELS_ADMIN: Readonly<Record<string, string>> = ${ADMIN_LABELS_JSON};
`;
const NODE_CATEGORIES_OUT = resolve(
  ROOT,
  "apps/executor-node/src/generated/protocol-categories.ts",
);
const ADMIN_CATEGORIES_OUT = resolve(
  ROOT,
  "apps/admin-api/src/generated/protocol-categories.ts",
);
const PY_CATEGORIES_OUT = resolve(
  ROOT,
  "apps/executor-python/generated/protocol_categories.py",
);
write(NODE_CATEGORIES_OUT, tsCategories);
write(ADMIN_CATEGORIES_OUT, tsCategories);
write(
  PY_CATEGORIES_OUT,
  `"""⚠️ 生成物，勿手改 —— 由 scripts/generate-executor-protocol.mjs 生成。\n\n来源：packages/executor-protocol/protocol.json 的 networkPolicy.categories（ADR-034 步骤 1）。\n语义：类别单一事实源；CATEGORY_ORDER = 契约类别；ALLOWED_UNDER_PRIVATE = 开关唯一可解锁的类别。\n"""
\nCATEGORY_ORDER = ${CATEGORY_ORDER_JSON}\n\nALLOWED_UNDER_PRIVATE = ${ALLOWED_JSON}\n\nEND_LABELS_ADMIN = ${ADMIN_LABELS_JSON}\n`,
);

// ── R08（ADR-029）：元数据地址（任何 posture / 任何开关都拒）────────────────
//
// 单一事实源 = `protocol.json` 的 `networkPolicy.metadataAddresses`。三端**都读生成物**，
// 不各抄一份地址表（`check:protocol-sync` 把三个生成目录一起 diff 住）。
const meta = protocol.networkPolicy?.metadataAddresses;
if (!meta || !Array.isArray(meta.addresses) || meta.addresses.length === 0) {
  throw new Error(
    "protocol.json 的 networkPolicy.metadataAddresses.addresses 缺失或为空 —— ADR-029 要求恒拒表非空（空表 = 判据被关灯）",
  );
}
const metaJson = JSON.stringify(meta.addresses);
const META_HEADER = [
  "// ⚠️ 生成物，勿手改 —— 由 scripts/generate-executor-protocol.mjs 生成。",
  "// 来源：packages/executor-protocol/protocol.json 的 networkPolicy.metadataAddresses（ADR-029）。",
  "// 语义：任何 posture（executor / webhook / git）× 任何开关状态都 DENY；判定必须在风险分类之前。",
];
const NODE_META_OUT = resolve(
  ROOT,
  "apps/executor-node/src/generated/protocol-metadata-addresses.ts",
);
const ADMIN_META_OUT = resolve(
  ROOT,
  "apps/admin-api/src/generated/protocol-metadata-addresses.ts",
);
const PY_META_OUT = resolve(
  ROOT,
  "apps/executor-python/generated/protocol_metadata_addresses.py",
);
const tsMeta = `${META_HEADER.join("\n")}\nexport const METADATA_ADDRESSES: readonly string[] = ${metaJson};\n`;
write(NODE_META_OUT, tsMeta);
write(ADMIN_META_OUT, tsMeta);
write(
  PY_META_OUT,
  `"""⚠️ 生成物，勿手改 —— 由 scripts/generate-executor-protocol.mjs 生成。\n\n来源：packages/executor-protocol/protocol.json 的 networkPolicy.metadataAddresses（ADR-029）。\n语义：任何 posture × 任何开关状态都 DENY；判定必须在风险分类之前。\n"""\n\nMETADATA_ADDRESSES = ${metaJson}\n`,
);

write(NODE_OUT, tsLines.join("\n"));
// 类之间空两行（PEP8）；header 与首个类之间同样空两行
write(PY_OUT, `${pyHeader.join("\n")}\n\n\n${pyBlocks.join("\n\n\n")}\n\n\n${pyConstBlocks.join("\n\n\n")}\n`);
console.log(`A3 生成完成：${names.length} 个 schema（${names.join(", ")}）`);
console.log(`A3 生成完成：${READ_ONLY_SEGMENTS.length} 个只读消费段常量（${READ_ONLY_SEGMENTS.map(([, c]) => "PROTOCOL_" + c).join(", ")}）`);
