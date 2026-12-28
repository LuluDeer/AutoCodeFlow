# R39 · 技能市场 / 应用授权 / 用户凭据 / A2A 事件目录

> 状态：活文件 · 最后更新：2026-12-23 · 分支：`integration/r39` · 依据：[R38 三份缺口调研](../r38/)

## 1. 本轮目标与边界

R38 落盘的三份缺口调研（[技能市场](../r38/gap-skill-marketplace.md) / [A2A 协作](../r38/gap-a2a-collab.md) / [应用授权](../r38/gap-app-authorization.md)）里 P0、P1 的**实现批**。

用户口径是「一个功能做完就全量验一次太慢」⇒ 按**切片并行**（9 个 agent、写域互斥），lead 独占 `app.module.ts`、生成链、守卫面、文档与迁移登记；每片自己跑 `make check` 与静态守卫，集成后一次性跑全仓守卫 + 整包回归。

**本轮不做**：浏览器/真机路径、A2A 端到端投递、凭据代理与 A2A 令牌接线（服务已导出、明确不接）。

## 2. 落地切片（9 片）

| 切片 | 迁移 | 端点 / 面 | 钉住的不变量 |
|---|---|---|---|
| market-version | 0253 | `GET /capabilities/:id/versions`、`POST …/publish`、`POST …/versions/:version/yank`、`POST …/rollback` | 发布物不可变（同号 409，不原地覆盖）；指针走条件 UPDATE（`publishedVersionId IS NULL/旧值`）；撤当前版同事务内置指针；回滚单条条件 UPDATE 覆盖六列，内容指纹不符即 409 |
| market-social | 0256 | `POST/GET /capabilities/:key/reviews`、`DELETE …/reviews/:id`、`POST/DELETE …/favorite`、`GET /me/favorite-capabilities` | 一人一能力一条评价（重复 = 覆盖）；平均分服务端算；可见性是前置；他人行按不存在处理 |
| authz-oauth | 0254 | `GET/POST /oauth/authorize`、`POST /oauth/token`、`POST /oauth/revoke`、`GET /me/authorizations`、`DELETE /me/authorizations/:id` | scope 词表封闭（未注册 / 空集整请求拒）；PKCE 只认 S256；码一次性（条件消费）；令牌是不透明 `aca_`（库内只存 sha256）；失败不回跳 |
| user-creds | 0255 | `POST/GET /me/credentials`、`…/:id/rotate`、`…/:id/revoke`、`…/:id/grants`、`DELETE …/grants/:grantId` | 明文只在写入那一次（`enc:v1:` 信封）；读面逐叶子掩码；grant 级主机白名单；轮换 / 撤销各自 version+1；撤销是终态 |
| a2a-events | 无 | `SUBSCRIBABLE_EVENTS` 6 → 10（agent 会话终态 / 升级、编排节点完成、整轮结束） | 目录只增不改；发布点在「条件写赢家之后」；旁路 fail-open；载荷不带正文 |
| apikey-principal | 0257 | `POST /api-keys`（+ `principalKind`/`agentRef`）、`PATCH /api-keys/:id/principal` | 默认 `user` ⇒ 既有调用零变化；agent ⇔ agentRef 同进同退（**库层** CHECK）；改主体是幂等赋值，并发不覆盖 |
| web-consent | 无 | 同意页 + 我的授权 | 只渲染后端给的标签与 `riskNotes`，前端不重算范围 |
| web-market | 无 | 能力版本 Tab | 「同号不可覆盖」的 409 落成可读提示，不当成网络错误 |
| web-inbox | 无 | 主动汇报面板 + 静音开关 | 抑制行不伪造「已发送」；状态未知时开关禁用，而不是画成未静音 |

## 3. 刻意的取舍（都写进了代码注释，这里只列结论）

- **列名 camelCase**（三片一致偏离调研文档的 snake_case）：`check-index-drift` 的判据是「实体属性名 == DDL 列名」，仓内无 `@Column({name})` rename 先例；改判据是另一件事。
- **令牌不是 JWT**：撤销即生效（不受 TTL 保护期限制）、不带任何身份画像、900 秒且不发 refresh。
- **校验失败不回跳**：OAuth 面上「失败就 302 回 redirect_uri」是开放重定向的经典入口，故一律只回 JSON。
- **用户凭据的主机白名单挂在 grant 而非 credential**：同一份凭据可以授给不同主体、各自限定能用在哪台主机。
- **评价是覆盖 + 无软删**：口径写进注释（将来若加软删列，`reviewSummary` 的谓词必须同步收窄，否则平均分虚高）。
- **A2A 事件只覆盖两条主终态路径**：gate / merge / script-sop 的发布点没做——宁可缺口明确，也不发重复事件让人去重。
- **`agent-session.service.ts` 不放 emit 逻辑**：该文件在体量基线上（只减不增），因此抽 `session-finished-event.ts` 桥，净减 22 行回到基线内。

## 4. 集成面收口（lead 侧独占）

- `app.module.ts` 注册 `AppAuthorizationsModule` / `UserCredentialsModule` / `CapabilitySocialModule`。
- `JWT_ONLY_API_KEY_PATHS` 增 `me/credentials`、`me/authorizations`（账号本体语义，`acf_` 凭据不该具备）。
- api-keys 控制器：`CreateApiKeyDto extends ApiKeyPrincipalFieldsDto`、create 透传两字段、新增 `PATCH :id/principal`（ADMIN，幂等赋值）。
- 审计标签 14 条 + `app_authorization`/`credential`/`user_credential` 三个筛选资源；[audit.md](../../atlas/01-apps/admin-api/modules/audit.md) 144 → **158 action / 26 → 28 域**。
- 错误码 12 条（8 `OAUTH_*` + 4 `CAPABILITY_VERSION_*`）进登记表（557 码全覆盖）+ 重生 error i18n；acf-cli 归类补两条 conflict（`OAUTH_AUTHORIZATION_REVOKED` / `CAPABILITY_VERSION_YANKED`）。
- 枚举漂移：`APP_SCOPE_LABELS` 进 ALLOWLIST（`text[]` + CHECK，非 PG enum）。
- openapi：**451 路径 / 522 操作**；英文映射 +174 条（3751 个可翻译节点全覆盖）；`api-types.ts` 与 api-reference 附录重生成。
- 文档：新增 3 篇模块页；[rest-api 地图](../../atlas/05-interfaces/rest-api.md) 补 `/oauth` 与 `/me/credentials` 两节（60 前缀 / 84 controller）；atlas 迁移数 208 → **213**；迁移登记表 5 行改「已落盘（真 PG）」并纠正 0257 的列名与 CHECK 描述。
- 前端 `dist` 重建（新 i18n 单元 `appAuthz` 必须产出独立 chunk，否则首屏体积断言红）。

## 5. 验证证据（分级，最高到「真实进程内集成」）

| 级别 | 内容 | 结果 |
|---|---|---|
| 单测 / 内存替身 | 五片新模块相邻套件 | **25 suites / 351 tests** |
| 单测 / 内存替身 | api-keys 全组 | **11 suites / 176 tests** |
| 单测 | 前端三条新切片 | **3 files / 14 tests** |
| 真实进程内集成（真 PG） | 5 条迁移在 `autoflow_test` 上 up → down → up | 213 迁移；6 表 / 22 索引 / CHECK / 两列全部回收后重建成功 |
| 静态守卫 | 改动面 scoped gate | **16/16 PASS** |
| 静态守卫 | 全仓 `test:guards:repo` | 157/157 段 EXIT=0（443.6s） |
| 生成物一致性 | openapi ↔ api-types ↔ api-reference ↔ api-i18n | 451 路径 / 3751 节点 / 附录逐字节一致 |
| 整包回归 | admin-api（排除 real-pg 并发套件） | 914/916 suites · 13434/13443 tests 通过（2 skipped；排除 real-pg 并发套件） |

**未覆盖**：浏览器真路径（同意页点击→码→换令牌）、A2A 真投递（outbox → 订阅方）、凭据代理与 `resolveAccessToken` 接线、review 软删与收藏 join 分页。

## 6. 残余与下一步

- A2A 事件：gate 节点 / merge 节点 / script-sop 回填三条发布点未做；merge 升级分支不发 `agent.session.escalated`。
- `A2aPrincipal` 仍未带 `principalKind`/`agentRef`——P0-4 的「一次调用归因到哪个 agent」还差这一跳。
- `resolveForSubject`（凭据解密唯一入口）与 `resolveAccessToken` 已导出且有单测，**未接线**。
- 用户凭据「非本人」返回 `RELATED_RESOURCE_NOT_FOUND`（422）而不是 404：切片禁新增错误码；要 404 需新增 `CREDENTIAL_NOT_FOUND` 并补 i18n 与生成物。
- 前端：收件箱主动汇报没有 status 服务端筛选、员工下拉固定前 100 条；`/me/favorite-capabilities` 在内存分页（个人书签量级成立，上千条需改 join 分页）。
- `lastUsedAt` 只在令牌签发时刷新（刻意不逐请求写热行）。

## 7. 教训（下一轮直接复用）

- **跨面守卫不在「改动文件的相邻测试」里**：`audit-action-labels`、`event-catalog-parity`、`web-type-field-drift` 三条都抓不到，新增模块必须显式跑。
- **生成物同时是被判对象与夹具锚点**：事件目录 6 → 10 之后，`check-event-catalog-parity` 的 **selftest 自己先红**（锚点写死 `"deployment.completed")[]`）。改成从生成物派生锚点，扩容不再自伤。
- **`jest -t` 不省内存**：`swagger:export` 用 `-t "OpenAPI export"` 仍会加载全部 131 个 e2e 套件（8GB 也 OOM）；`--runTestsByPath test/openapi-export.e2e-spec.ts` 才真的只装那一个。
- **文档日期按 UTC**：本地已过零点时写 2026-12-24 会被 `check-docs` 判「未来日期」；而 `check-fact-source-freshness` 又要求头部 ≥ 正文最新事件日——两侧夹住时，正文事件日要跟头部一起落在 UTC 今天。
- **real-pg 套件不能与普通单测同跑**：`--maxWorkers=2` 下 21 个 `*.real-pg.spec.ts` 互相踩库失败，单跑全绿；整包回归要按 CI 的分片方式，或显式排除后单独串行。
