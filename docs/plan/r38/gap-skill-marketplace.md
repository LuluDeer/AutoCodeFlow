# 技能市场（Skill Marketplace）现状盘点与可实施缺口清单

> 所属：R38 · 功能推进（技能市场） · 撰写：2026-12-23（Asia/Shanghai）
> 基线：`integration/r38`（develop@d25cc195e + 5 个 muse 分支）
> 性质：**只读盘点 + 可实施清单**。本文不改任何代码，所有结论均可按 §1 的命令复现。
> 参考库一律代号（R1~R6），不出现真名、owner 或仓库地址。

---

## 0. 结论摘要

本仓的「技能市场」不是一个待写的模块，而是**一条已经很长的半成品链**：能力注册表（ADR-040）、
多层合并与策略裁决、代际切换、激活计量与配额、启停与移交都已落地；
**缺的是市场语义本身**——可发现（按可见性过滤的目录）、可安装（订阅而非 ADMIN 建全局行）、
可版本化（发布物不可变 + 历史）、可校验（内容指纹与签名）、可撤销（下发失效）。

| 序 | P0 缺口 | 一句话 | 量 |
|---|---|---|---|
| P0-1 | 目录读面无可见性过滤 | `findAll()` 把全部能力返回给任何登录用户，`visibility` 声明等于挂空 | S |
| P0-2 | 发布物不可变 + 版本历史 | `version` 是单列可原地改，装过 v1 的人无法证明也没法回滚 | L |
| P0-3 | 内容指纹 | 清单没有 `contentHash`，"这份清单就是发布者说的那份"无法证明 | M |
| P0-4 | 安装/卸载（订阅）语义 | 只有 ADMIN 建全局行 + 启停布尔；用户"装到我/我的项目/我的员工"不存在 | L |
| P0-5 | 背书从"自报"到"可校验" | `attestation.signer` 非空即视为已授权，谁都能写自己的名字 | L |

P1（6 条）：市场元数据、安装期依赖与冲突、计量落到安装维度、撤销下发、三端入口、执行端技能装载。
P2（4 条）：评分/评论/下载量、镜像同步、自动更新执行、灰度发布与金额结算。

---

## 1. 盘点方法与复现

代码面一律先走 CodeGraph（MCP `codegraph_explore` 或 `codegraph explore` CLI 1.6.7），
非代码面（配置/文档/全文）才用 grep/read：

```bash
codegraph --version                                   # 1.6.7
codegraph explore "skill capability registry capability registry manifest"
codegraph explore "task template publish version install"
codegraph explore "employee skill grant quota metering usage"
grep -rn 'marketplace\|技能市场' --include=*.md --include=*.ts --include=*.tsx docs apps packages
```

参考库侧：`/Users/zou/project/opensource` 的 `tools/refsearch.py`（语义检索）+ 对单个参考库跑
codegraph explore。**注意**：本次会话中 `refsearch.py` 与参考库内的 `codegraph` CLI 均因沙箱
不允许写参考库目录（SQLite 以读写方式打开 + WAL 需要写 `-shm`）而无法运行；
可用路径是**经 MCP 的 `codegraph_explore` 带 `projectPath`**（MCP 服务进程能打开这些索引）。见 §7 边界。

---

## 2. 本仓现状（六维度，逐条带证据）

### 2.1 能力注册表：是"统一声明模型"，不是"市场"

`capabilities` 表字段：`key / kind / label / description / version / source / visibility / scope /
manifest / enabled / createdBy / owner / backer / versionPin / attestation`
（`apps/admin-api/src/modules/capability/entities/capability.entity.ts`；
迁移 `apps/admin-api/src/migrations/1790000000103-CreateCapabilities.ts`、
`...107-AddCapabilityAttestation.ts`）。

- `kind` 五值：skill | mcp | agent | provider | template（entity 头注）。
- `visibility` 三值 global | project | private（`capability.service.ts:258-262` 只做**枚举校验**）。
- `source` 八源闭包（`source-policy.ts:15-36`）：builtin/registry/git/folder/npm/github/server/mcp:。
- HTTP 面 7 条（`capability.controller.ts`）：`:72` GET 列表、`:87` POST resolve、
  `:103` GET `:key/dump`、`:126` POST 建、`:142` PATCH 改、`:166` POST `:id/transfer`、
  `:196` DELETE。

⇒ 有注册表，**没有目录**：无分页、无搜索、无分类、无详情页。

### 2.2 可发现：`visibility` 声明未落地（P0-1 的证据）

```ts
// apps/admin-api/src/modules/capability/capability.service.ts:331-333
async findAll(): Promise<Capability[]> {
  return this.repo.find({ order: { createdAt: "DESC" } });
}
```

`findAll()` 无任何过滤，被 `resolveFor`（`:352`）、`dumpFor`（`:388`）、controller 列表（`:72`）
三处复用。索引已经建好（`idx_capabilities_visibility`，entity `@Index` 声明），
**即"过滤所需的存储与索引都在，缺的只是查询谓词与租户上下文"**。

### 2.3 可安装：不存在安装语义

- `enabled` 是唯一启停写路径（`PATCH /capabilities/:id {enabled}`），
  `docs/atlas/01-apps/admin-api/modules/capability.md:44` 明确记：R33 裁决、
  R34 删除未接线的旧资格判定与写口死代码，**不新增后端资格字段**。
- `docs/plan/agent-workbench-strategy.md:446` 记 N25 曾实现 `toggleMarketplace`，
  但全仓 grep 现状只剩一条审计标签残留
  （`apps/admin-web/src/pages/audit/auditMeta.ts:136` → `capability.marketplace.toggle_failed`
  与对应两条 locale），**判定函数与写口已随 R34 删除** ⇒ 现在"市场启停"退化成 `enabled` 布尔。
- 员工侧只有一个只读投影：`apps/admin-api/src/modules/employee/evaluation/employee-evaluation.service.ts:405-418`
  直接查 `capabilities`（`key/kind/scope/attestation/enabled/createdBy`）后交给
  `classifyCapabilityPermission`，`enabled !== true` 或 `createdBy` 为空即 "transition-allow" 回退。
  **没有"谁安装了哪个能力"的行**。

### 2.4 可版本化：单列可原地覆盖

- `version` 是 `varchar(32)` 单列；`PATCH /capabilities/:id` 可改（`:142`），无历史行、无发布指针。
- `versionPin`（`capability.service.ts:97` 的 `VERSION_PIN_RE`：semver 或 40/64 hex）
  只在**消费侧**判定"钉的版本与其他版本是否不同"，不构成发布侧不可变。
- 本仓已有可抄的版本表先例：`task_versions`（`(taskId, version)` 唯一，
  `apps/admin-api/src/migrations/1790000000021-AddTaskVersionsUniqueIndex.ts:48-50`）；
  模板侧只有 `version` 单列 + 导入期 `contentHash` 事实（见 2.7）。
- `generation-swap.ts` + `capability-generation.registry.ts` 已能对新代际做**原子整体替换**
  （`onCapabilityChanged` → stage → swap → dispose retired），
  ⇒ 版本切换的**运行时机制现成**，缺的是"版本"这个数据概念。

### 2.5 可授权：背书 = 自报姓名（P0-5 的证据）

```ts
// apps/admin-api/src/modules/capability/inprocess-gate.ts:81-89
/** managed 的授权证据只认 N16 背书声明的 signer；无 signer 即未授权。 */
function hasManagedAuthorization(capability: InProcessCapability): boolean {
  const attestation = capability.attestation;
  if (attestation === null || typeof attestation !== "object") return false;
  return typeof attestation.signer === "string" && attestation.signer.trim().length > 0;
}
```

- `attestation` 封闭键只有 `signer / at / scope`（`capability.service.ts:101`），
  校验只要求 `signer` 非空字符串（`:152-174`）。**没有公钥、没有签名值、没有被签内容**。
- 全仓无 `contentHash` 落在 capabilities 上（grep 命中只在 `docs/skills/registry.json` 与
  `task-template` 导入链路）。
- 结论：managed 档的"授权证据"目前等价于"字符串写了谁"，市场一旦对外开放即是伪造面。

### 2.6 可计量：已有，但维度不对

`apps/admin-api/src/modules/capability-activation/`（表 `capability_activation_log`，
迁移 `...105` + `...106` 追加业务结果三列）：

- 写面 `POST /capability-activation`（`capability-activation.controller.ts:91`），
  入参含 `capabilityVersion` / `parametersDigest` / `sessionId` / `projectId` / `result`。
- 读面 `GET stats / price / token-sample / quota / quota-status`（`:127/147/157/182/189/199`，全部 ADMIN）。
- 配额维度只有两种：`QUOTA_SCOPES = ["project", "capability"]`（`dto/quota.dto.ts`），
  配置落在 `system_configs` 的 `acf.showback.quota.` 前缀（无新表）。
- 该文件同时自陈两条边界：**不存在 token 计费**（无用量样本）；
  `unit='amount'` 的行级金额归因未实现（`unavailableReason` 显式标注，避免误读为 0 元）。

⇒ 计量与配额链路现成，**缺"安装/订阅"这一层的归属**（谁装的、装给谁、装的那份跑了几次）。

### 2.7 可分发：另有一条"文档侧"通道，且已被验证是死路

- `docs/skills/` 的 `manifest.json`（名称/版本/描述/能力域/params/entrypoints 封闭键）
  + 生成式 `registry.json`（含 `contentHash`）+ `scripts/check-template-manifest.mjs` 双向守卫
  （`docs/skills/manifest-contract.md:35-56`、`:84-100`）。
- `POST /task-templates/import` 已实现（`task-template.controller.ts:224`），
  `importManifest` 做"key 冲突即拒（409）"+ `templateManifestContentHash` 事实
  （`task-template.service.ts:196-242`）。
- **但三端都没有入口，且拿本仓清单去导入逐份 409**（官方五 key 由 seed 常驻）——
  `docs/skills/manifest-contract.md:136-172` 已把这条教训写死：
  「端点留着、客户端入口留到『导入非官方模板 + 迁移/覆盖语义』想清楚之后再补」。
- 执行端**没有任何 SKILL.md 装载**：`grep -rln 'SKILL.md' apps packages scripts` 命中 0。
  `packages/mcp-server/src/tools.ts` 也没有 skill/capability 类工具（只有一处 SOP 描述含该词）。
  ⇒ **今天的"技能"是文档与清单，不是运行时可装载物**。这是"市场里到底装什么"的根问题。

### 2.8 UI 面现状

`apps/admin-web/src/pages/CapabilitiesPage.tsx`（911 行）+ `pages/capabilities-page/`
（`columns-r30.tsx` / `governance-r31.ts` / `governance-ux-r33.ts` / `options.ts` /
`CapabilitiesToggleAction.tsx` / `TransferDiffPreview.tsx` / 两个移动列表）：

- 只有：列表 + 治理四列（owner/backer/versionPin/attestation）+ 建/改/删/移交/启停
  + resolve 三层试算（`:238-300` 表单与解析区）+ dump 审计。
- 没有：分类/搜索/详情/README/安装向导/"我装的" 视图。
- 客户端 API `apps/admin-web/src/api/capabilities.ts:167` 的 `capabilitiesApi`：list/create/update/
  transfer/remove/resolve/dump —— **无 install / versions / publish**。

---

## 3. 参考库对照（R1~R6，只借结构）

| 关注点 | 参考库做法（结构层） | 本仓缺口 |
|---|---|---|
| 目录与多源 | **R4** 技能市场有 `all / 源A / 源B` 三值 provider 抽象 + 搜索 + trending + 周安装量 + 页面趋势；**R1** 用 `catalog.json` / `installed.json` 双文件做目录缓存与已装清单 | 只有一张无过滤表 |
| 安装来源 | **R1** `PluginInstallSource` 联合类型（本地/git/npm/…）与 `PluginManifest` 的 `PluginId`/`PluginVersion` 正则；**R6** `npm | 市场` 双渠道各一条安装事务 | `source` 八源已定义，但仅用于 autoUpdate 判定，无安装执行 |
| 安装事务 | **R2** 先 staging 目录 → 校验版本兼容与依赖 → 失败恢复原状；**R4** 临时目录解压 → 指纹比对 → 原子 publish；**R6** 安装事务带 `beforePersistentEffect` 提交点 | 无安装动作，自然无事务 |
| 完整性与供应链 | **R4** 目标端 `signature` 接口给 `content_hash`，本地按"路径:sha256"排序拼接再 sha256 后比对，并做条目白名单（禁绝对路径/`..`/软链/重复路径）+ 单包字节、解包总量、文件数三条上限 + 哈希忽略清单（`_meta.json`、`__MACOSX`、`.DS_Store` 等）；**R6** npm 侧 `expectedIntegrity` | 无指纹、无上限、无忽略清单 |
| 信任与授权 | **R6** 有 `PluginInstallTrust` 协议类型 + `ensurePluginAllowlisted`（12 处调用）+ 安装前的 **capability consent**（把插件要的能力逐项确认）；**R2** 装/卸前做依赖方与被依赖方双向检查（`_check_plugin_dependencies` / `_check_plugin_dependents`） | 只有一个 `signer` 字符串 |
| 作用域与同源 | **R2** 用 `ResourceRef`（名字 + 来源）钉"同名不同源"，并有 `require_skill_scope`；**R4** 装完写来源收据（`.xxx-origin.json`），明确「不从名字推断来源」 | 无安装行，无收据 |
| 热度与元数据 | **R4** 市场卡片含周安装量、页面趋势、按源分组 | manifest 封闭键 7 个，无分类/标签/许可/图标 |
| 可安装性探测 | **R4** `skills_install_supported()`（本机没有安装器就返回 false，前端据此禁用按钮），安装超时 120s | 无此概念 |

---

## 4. P0 清单（5 条，按依赖顺序）

### P0-1 目录读面按可见性/租户过滤 + 可查询

- **用户可感知的价值**：数字员工与项目成员在"技能市场"里只看到自己有权用的能力；
  私有/他项目能力不出现在列表和搜索里。**没有这条，市场一上线就是把全公司能力清单广播出去。**
- **涉及模块与文件**：`apps/admin-api/src/modules/capability/capability.service.ts`（`findAll()` `:331`，被 `:352`/`:388` 复用）、
  `capability.controller.ts`（`:72` list；新增 `:key` 详情）、`dto/capability-view.dto.ts`（列表分页/过滤形状）、
  `apps/admin-web/src/api/capabilities.ts:167` + `pages/CapabilitiesPage.tsx` + `pages/capabilities-page/columns-r30.tsx`。
- **数据模型改动**：**零列改动**。`visibility` 与 `idx_capabilities_visibility` 已存在。
  需要新增的是 `projectId`/归属维度时才要表（那属于 P0-4 的 `capability_installations`）。
- **端点与 UI**：`GET /capabilities?kind=&visibility=&sourceType=&q=&page=&pageSize=`（keyset 或 offset，
  与既有列表契约同形）；`GET /capabilities/:key`。UI：市场主页从"ADMIN 治理表"拆成
  「市场（浏览）」+「治理（ADMIN）」两个 tab，浏览 tab 复用既有列表组件但藏 ADMIN 操作列。
- **依赖关系**：无前置；**是 P0-4 的前置**（装一个你看不到的东西没有意义）。
- **工作量**：**S**（读面谓词 + DTO + 前端 tab）。风险点：`resolveFor`/`dumpFor` 复用 `findAll()`，
  改签名要保留"对账用全量"这条语义（内部 service 方法保持全量，控制器层过滤）。
- **与现有 ADR 冲突**：不冲突，是 ADR-040 的补实现。注意不要顺手把读面收窄写成写面收窄
  （ADR-040 §2：managed 名单项引擎侧不可 disable，与可见性无关）。

### P0-2 发布物不可变 + 版本历史（含回滚）

- **用户可感知的价值**：A 项目装的是 v1.2.0，B 项目后来拿到 v1.3.0；发布者改一版不会静默改掉
  正在用的那一版；出问题能一键回滚，审计能回答"当时装的是哪一版、内容指纹是什么"。
- **涉及模块与文件**：`capability.service.ts`（新增 publish / listVersions / rollback）、
  `capability.controller.ts`（新端点）、`capability-generation.registry.ts` + `generation-swap.ts`
  （发布即换代，运行时机制现成）、新实体 `entities/capability-version.entity.ts`、
  新迁移（当前最大号 `1790000000247`，须在 `docs/PLAN-CLAIMS.md` 迁移分配表登记）。
- **数据模型改动**：新表 `capability_versions`
  （`id uuid PK`、`capabilityId uuid`、`version varchar(64)`、`contentHash varchar(64)`、
  `manifest jsonb`、`scope jsonb`、`source jsonb`、`signature jsonb NULL`、`changelog text NULL`、
  `publishedBy varchar(64)`、`publishedAt timestamptz`、`yankedAt timestamptz NULL`），
  唯一 `(capabilityId, version)`（先例：`task_versions` 的 `ux_task_versions_taskId_version`）；
  `capabilities` 加 `publishedVersionId uuid NULL` + `contentHash varchar(64) NULL`（发布指针与索引）。
- **端点与 UI**：`POST /capabilities/:id/publish`（冻结当次 manifest 成版本行）、
  `GET /capabilities/:id/versions`、`POST /capabilities/:id/versions/:version/yank`、
  `POST /capabilities/:id/rollback {to}`。UI：详情抽屉里的"版本"页签（列表 + 指纹 + 发布人 + 回滚按钮）。
- **依赖关系**：依赖 **P0-3**（版本行要存指纹）与 **P0-1**（详情页是浏览面的一部分）。
- **工作量**：**L**（新表 + 三个写端点 + 代际切换语义 + 迁移与回填口径）。
- **与现有 ADR 冲突**：**需增补**。ADR-040 把 manifest 定义成"能力声明"，未定义"发布的不可变快照"；
  本文建议以"发布物 = 版本行"落地，不改 manifest 封闭键，属 ADR-040 的**扩展**而非推翻；
  回滚必须复用 `generation-swap` 的原子语义，禁止"半套替换"（ADR-040 §1 精神）。

### P0-3 内容指纹：清单派生的 contentHash + 安装期比对

- **用户可感知的价值**：安装时能证明"这份清单/包就是发布者声称的那份"，中途被换包/被改字段直接失败；
  审计里每一行激活都能对上当时的清单指纹。
- **涉及模块与文件**：新增纯函数 `apps/admin-api/src/modules/capability/capability-content-hash.ts`
  （口径**复用** `scripts/check-template-manifest.mjs` 的 stableStringify + 现有
  `templateManifestContentHash`（`task-template.service.ts:242` 调用点）的 sha256(canonical JSON) 形态，
  **不新造第二种规范化**）；`capability.service.ts`（写入时派生、PATCH 拒绝客户端直传）、
  `dto/create-capability.dto.ts`（只读字段）、`entities/capability.entity.ts`（`contentHash` 列）。
- **数据模型改动**：`capabilities` 加 `contentHash varchar(64) NOT NULL`（迁移：backfill 现存量 =
  对 `manifest+scope+source` 规范化后 sha256，再改 NOT NULL）；`capability_versions` 同列（P0-2）。
- **端点与 UI**：`resolve`/`dump` 响应加 `contentHash`（ADR-040 §3 的 dump 三栏不动，指纹作为第四栏附加字段，
  向后兼容）；`POST /capabilities/:key/verify {contentHash}` 供安装器校验；UI 详情展示指纹前 12 位 + 复制全文。
- **依赖关系**：无前置；**是 P0-2 与 P0-5 的前置**（签名签的是这个值）。
- **工作量**：**M**（纯函数 + 列 + 回填 + 反证用例：改一个字段指纹必变、键序不同指纹不变）。
- **与现有 ADR 冲突**：不冲突。ADR-040 的"封闭键"约束不变；dump 三栏是固定契约，
  指纹只能作为**附加字段**出现，不能挪进三栏。

### P0-4 安装/卸载（订阅）语义，与启停分离

- **用户可感知的价值**：用户/项目/数字员工各自"把市场里的技能装到自己这儿"，卸载只影响自己；
  ADMIN 不再需要为每个人手工建全局能力行。这是"市场"与"配置页"的分界线。
- **涉及模块与文件**：新模块 `apps/admin-api/src/modules/capability-installation/`
  （controller/service/entity/dto，形态对齐既有 `capability-activation` 模块的
  gate + 服务分层：`capability-scope.gate.ts` 是现成的"激活前作用域闸"）；`capability.service.ts`
  （`findAll` 供安装候选）；`apps/admin-api/src/modules/employee/`（员工侧挂载点，
  现有 `employee-evaluation.service.ts:405` 的只读投影改为读安装行）；`docs/atlas/` 对应页。
- **数据模型改动**：新表 `capability_installations`
  （`id uuid`、`capabilityId uuid`、`version varchar(64)`、`contentHash varchar(64)`、
  `scopeType varchar(16) ∈ {user, project, employee}`、`scopeId varchar`、`installedBy varchar(64)`、
  `installedAt timestamptz`、`enabled boolean`、`uninstalledAt timestamptz NULL`），
  唯一部分索引 `(capabilityId, scopeType, scopeId) WHERE uninstalledAt IS NULL`（幂等安装 + 防重复）。
  **不新增"市场资格字段"**（遵守 atlas:44 记录的 R33/R34 裁决）。
- **端点与 UI**：`POST /capabilities/:key/install {version?, scopeType, scopeId}`、
  `DELETE /installations/:id`、`GET /installations?scopeType=&scopeId=`、`GET /me/installations`。
  UI：市场卡片上的"安装"按钮（已装显示版本 + 升级/卸载）；员工详情页"技能"页签；
  未装/已装/有更新三种态（`canAutoUpdate`（`source-policy.ts:63`）可直接复用做"有更新"判定）。
- **依赖关系**：**依赖 P0-1、P0-2**；与 P1-3（计量落安装维度）互为数据来源。
- **工作量**：**L**（新表 + 三个端点 + 员工侧接线 + UI 三态）。
- **与现有 ADR 冲突**：**需明确一条边界**：安装 ≠ 放宽 managed 策略。
  ADR-040 §2 规定"managed 名单 + 引擎不可 disable"，安装只授予**使用权**，
  命中 managed 名单的能力安装后仍不可由用户 disable（`inprocess-gate` 的
  `hasManagedAuthorization` 保持为唯一授权证据，安装行不得成为第二证据源）。

### P0-5 背书从"自报"到"可校验"（密钥簿 + 校验态）

- **用户可感知的价值**：市场里"已背书"是可验证事实而不是自称；被撤签的键立刻失效；
  伪造 `signer` 字符串不再能骗过 managed 档。
- **涉及模块与文件**：新 `apps/admin-api/src/modules/capability/capability-signing.ts`（纯函数：
  校验签名绑定 `{keyId, alg, contentHash}`）+ `capability-signers` 仓储（新表）、
  `capability.service.ts`（`:152` 的 `assertAttestationShape` 扩展为"签名可校验"分支，
  保留旧形态向后兼容）、`inprocess-gate.ts:81-89`（`hasManagedAuthorization` 增加签名校验态判定）、
  `inprocess-gate.service.ts:178-205`（attestation 投影）。
- **数据模型改动**：新表 `capability_signers`
  （`id`、`keyId varchar(64) unique`、`alg varchar(16)`、`publicKey text`、`owner varchar(128)`、
  `status ∈ {active, revoked}`、`createdAt`、`revokedAt NULL`）；
  `capabilities.signature jsonb NULL = {keyId, alg, value}`；`attestation` 三键**保持不变**
  （只加校验语义，不改契约）。公钥落库须遵守 ADR-028（config/secret at rest）的存储约定。
- **端点与 UI**：`POST /capability-signers`、`GET /capability-signers`、
  `PATCH /capability-signers/:keyId {status}`（撤签）、`POST /capabilities/:id/signature`、
  `GET /capabilities/:key/verify`。UI：治理 tab 增加"签名"列（未签/已签/已撤签三态），
  签名为 ADMIN 操作。
- **依赖关系**：**依赖 P0-3**（被签内容是 contentHash）。
- **工作量**：**L**（新表 + 校验纯函数 + 三态 + 旧 attestation 兼容分支 + 反证：伪造 signer 必须被拒）。
- **与现有 ADR 冲突**：不冲突但**需在 ADR-041（治理档位 × 引导强度正交）旁边补一行**：
  签名校验态只影响 managed 档的授权证据判定，不改 guidance 语义。

---

## 5. P1 清单（6 条）

### P1-1 市场元数据：让目录"像市场"

- **价值**：用户能按分类/标签找到技能，发布方能写变更日志与许可证；不用读 JSON 才知道它干什么。
- **模块与文件**：`capability.service.ts:78-86` 的 `MANIFEST_ALLOWED_KEYS`（现 7 键：
  name/version/description/capabilities/params/entrypoints/resources）、`dto/create-capability.dto.ts`、
  `scripts/check-template-manifest.mjs`（文档侧清单同一封闭集）、`docs/skills/manifest-contract.md:35-56`。
- **数据模型**：扩封闭键 `category / tags / license / icon / homepage / changelog / requires`
  （或独立列；建议**留在 manifest 里**以免再开一张表，但必须同步文档侧守卫）。
- **端点/UI**：`GET /capabilities/categories`；市场卡片展示分类/标签；详情页 README 渲染（纯文本 markdown，禁 HTML）。
- **依赖**：P0-1。**工作量 M**。**ADR 冲突**：与 ADR-040 "封闭键"契约**直接相关**——
  扩键必须走一次 ADR 增补（新增字段族要同时给合并规则，ADR-040 §"代价"已写死这条要求）。

### P1-2 安装期依赖与冲突判定

- **价值**：装 A 之前告诉你"还需要 B""和已装的 C 同名冲突"，而不是装完才 500。
- **模块**：`capability-installation` 服务 + `scope/merge-rules.ts`（同名整替换规则在安装期复用）。
- **数据模型**：manifest `requires[]`（key + 版本区间）；安装表不需要新列。
- **端点/UI**：`POST /capabilities/:key/install/preflight`（返回 would-install / conflicts / missing）。
- **依赖**：P0-4、P1-1。**工作量 M**。**ADR 冲突**：无（"同名整替换"语义已由 ADR-040 §1 定义，这里只是提前呈现）。

### P1-3 计量落到安装维度

- **价值**：能回答"我这个项目装的这个技能跑了多少次、花了多少"，而不是只有全局按能力聚合。
- **模块**：`capability-activation/dto/quota.dto.ts` 的 `QUOTA_SCOPES`（现 `project|capability`）、
  `capability-activation.service.ts`（`capability_activation_log` 已有 `capabilityVersion`/`projectId`）、
  `quota-limit.gate.ts`、`price.service.ts`、`dual-meter.ts`。
- **数据模型**：`capability_activation_log` 加 `installationId uuid NULL`（可空，零回填）；
  `QUOTA_SCOPES` 扩 `installation`。
- **端点/UI**：`GET /capability-activation/stats?scope=installation`；员工/项目页展示"这个技能用了几次"。
- **依赖**：P0-4。**工作量 M**。**ADR 冲突**：无。**注意**：不要顺手补"token 计费"或"金额归因"，
  该文件已明写这两件在当前数据下不可实现（`unavailableReason` 是刻意保留的诚实标记）。

### P1-4 撤销下发（kill switch）

- **价值**：发现某技能有后门，一次操作让它对所有已装方失效，并留下可审计的撤销理由。
- **模块**：`capability-generation.registry.ts`（`CAPABILITY_CHANGED` → 换代已现成）、
  `inprocess-gate.service.ts`（装载时拒绝已撤销）、`capability.service.ts`（写撤销 + 审计）。
- **数据模型**：`capability_versions.yankedAt`（P0-2 已含）+ 复用 `enabled`；
  可选新表 `capability_revocations`（reason / 生效范围 / 操作人）。
- **端点/UI**：`POST /capabilities/:id/revoke {reason, scope?}`；
  UI 治理页"撤销"动作 + 撤销原因强填。
- **依赖**：P0-2。**工作量 M**。**ADR 冲突**：无；须与 ADR-043（inflight policy invalidation）对齐
  "已在飞行中的调用怎么处理"的口径，不要新造第二种。

### P1-5 三端入口（HTTP 契约已在但无客户端，别重犯导入端点的错）

- **价值**：控制台能点、CLI 能装、MCP 里 agent 自己能列/装（"给我装个健康检查技能"）。
- **模块**：`packages/mcp-server/src/tools.ts`（现无 skill/capability 工具）、
  `packages/acf-cli`（现无 template/skill 子命令）、`apps/admin-web/src/api/capabilities.ts:167`。
- **端点/UI**：MCP 工具 `list_capabilities` / `install_capability`（读面先上，写面走审批）；
  CLI `acf capability list|install|upgrade`。
- **依赖**：P0-1、P0-4。**工作量 M**。**ADR 冲突**：无。**纪律**：`docs/skills/manifest-contract.md:159-172`
  的教训是"端点先上、入口后补"会导致一次点击的 409 —— 入口必须与"非官方清单可导入"的语义同批上。

### P1-6 执行端技能装载（回答"市场里到底装什么"）

- **价值**：装的技能真的能被 agent 用上，而不只是注册表里一行。
- **模块**：目前**全仓 0 命中**（`grep -rln 'SKILL.md' apps packages scripts`）；
  候选落点是执行器侧目录装载 + `inprocess-gate.service.ts` 的能力投影
  （`executor-desktop/src/renderer/config-merge.ts` 只做磁盘配置合并，不是能力装载）。
- **数据模型**：无（文件系统装载）或 `capability_installs` 的工件路径列。
- **端点/UI**：MCP/CLI 的 `capability resolve → 装载` 链路；UI 无需新增。
- **依赖**：P0-4、P1-5。**工作量 L**（跨进程、跨平台）。**ADR 冲突**：需与 ADR-022
  （执行器可执行任意代码的边界）和 ADR-044（可信网关/不可信执行）对齐：
  **装载清单可以，装载可执行脚本要走执行器的既有代码签名与沙箱路径**。
- **备选（更省）**：明确"技能 = 能力声明 + 任务模板，市场只分发声明与模板，不分发脚本"，
  把本条降级为文档口径。这是**当前架构最诚实的答案**，建议在 S2 裁决。

---

## 6. P2 清单（4 条）

| 序 | 缺口 | 价值 | 量 | 备注 |
|---|---|---|---|---|
| P2-1 | 评分/评论/下载量 | 排序与口碑 | L | 新表 + 反作弊（自评/刷量），不建议早做 |
| P2-2 | 私有市场镜像/间同步 | 多实例、离线内网分发 | L | 与 `docs/POSITIONING.md` "self-hosted、不做多租户 SaaS 市场"的定位要先对齐 |
| P2-3 | 自动更新执行 | `canAutoUpdate` 判定已有（`source-policy.ts:63`），缺"拉到新版 → 装" | M | 必须先有 P0-2/P0-3，否则自动更新是自动踩雷 |
| P2-4 | 灰度发布 + 金额结算 | 分批放量、按量收费 | L | 金额归因当前**未实现**（`quota.dto.ts` 的 `unavailableReason` 已声明），先补数据再谈结算 |

---

## 7. 依赖拓扑与建议落地顺序

```text
P0-1 目录可见性 ─┬─────────────→ P0-4 安装/卸载 ─┬→ P1-2 依赖判定
                 │                              ├→ P1-3 计量落安装
P0-3 内容指纹 ───┴→ P0-2 版本历史 ──────────────┤→ P1-4 撤销下发
                                  └→ P0-5 签名校验
                                                        └→ P1-5 三端入口 → P1-6 执行端装载
P1-1 市场元数据（依赖 P0-1，可与 P0-2/P0-3 并行）
```

- **S2 第一批（一周内可验收）**：P0-1 + P0-3。两条都不动别人的写域，纯加性，
  且立刻把"市场一上线就全量泄露"和"清单不可证明"两件事按死。
- **S2 第二批**：P0-2 + P0-4（一起做，版本行与安装行互为外键语义）。
- **S2 第三批**：P0-5 + P1-1。
- **P1-6 先裁决口径**（装载脚本 vs 只分发声明），再决定要不要开工。

## 8. 验收口径（按级别，不许越级）

| 级别 | 本清单怎么验 |
|---|---|
| 静态探查 | 本文所有结论的文件:行（§2） |
| 单测 | 指纹纯函数真值表（键序无关/改一字段必变）、可见性过滤谓词、安装唯一索引幂等、签名反证（伪造 signer 必拒） |
| 真实进程内集成 | 真 PG：迁移 up/down、`capability_versions` 唯一约束、部分唯一索引在 `uninstalledAt` 置空后允许重装、`generation-swap` 换代后 resolve 命中新代 |
| 浏览器 | 市场浏览 → 安装 → 员工详情可见 → 卸载后不可见（真实构建产物） |

**当前本文只到"静态探查"级**（只读盘点，未跑任何实现）。任何实现提交都不得以"接口返回 200"结案，
必须断言副作用行（版本行数、安装行、激活行、换代后的 resolve 结果）。

## 9. 明确不做

1. **不做多租户 SaaS 市场**：`docs/ROADMAP.md:95` / `docs/POSITIONING.md:95` 已写死
   self-hosted 与"不做公开多租户员工市场"，本文所有"租户"指的是**本实例内部的
   user/project/employee 作用域**，不是跨客户隔离。
2. **不新增"市场启停资格字段"**：R33/R34 已裁决并删掉该路径（`docs/atlas/01-apps/admin-api/modules/capability.md:44`），
   安装语义只加行，不加资格列。
3. **不改 ADR-040 的六族合并规则**：任何新元数据字段都必须同时给合并规则与反证用例，否则视为契约缺口。
4. **不把凭据或清单正文写进审计**：dump 三栏与指纹是上限，正文不入审计（对齐既有 dump 脱敏口径）。
5. **不在 token 用量无样本的前提下编造 token 计费**（`quota.dto.ts` 已明写）。

## 10. 残余与边界（诚实清单）

- **参考库对照是"读结构"，不是"读全部实现"**：R4 的市场模块只精读了 provider 抽象、安装事务、
  指纹比对、条目白名单、来源收据与可安装性探测；R2 只看了安装事务与依赖双向检查；
  R6 只看了 `PluginInstallTrust`、allowlist 与安装事务提交点；R1 只看了协议层清单与来源类型。
  **未展开**：R3（模型/账号路由）与本主题关联弱，本次未采信其结论。
- **本会话无法运行 `tools/refsearch.py`**（语义检索需要读写参考库目录下的 SQLite，
  沙箱只允许写本仓库；详见 §1）。因此参考库的候选发现靠 MCP `codegraph_explore` 直接按符号检索，
  覆盖面小于语义检索，可能漏掉未命中关键词的实现。
- **未验证**：`docs/PLAN-CLAIMS.md` 的迁移号段是否还有并发保留（本文只给建议起点
  `1790000000248` 起，实际以维护者分配为准）。
- **未验证**：前端 8 源/可见性下拉与后端枚举是否仍逐字同源（有 R33/R34 的历史改动），
  P0-1 落地前需再核一次 `pages/capabilities-page/options.ts` 与 `source-policy.ts`。
- **P1-6 是架构裁决点**，不是实现任务：先决定"技能是否包含可执行工件"，
  否则市场会先长出一套与执行器代码签名（ADR-022/044）并行的第二套装载路径。
