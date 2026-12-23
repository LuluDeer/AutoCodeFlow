# 应用授权与凭据隔离：现状盘点与可实施缺口清单

> **内部** · 最后核对 2026-12-23 · R38 缺口盘点
> 覆盖：第三方应用怎么接入平台、用户把自己的账号授权给应用或数字员工后凭据存在哪/怎么隔离/怎么吊销、Agent 拿到的凭据边界在哪。
> 不覆盖：平台自身登录链路的协议重构、IdP（身份提供方）侧配置、执行器沙箱逃逸、传输层加密。
> 取证口径：全部结论来自静态探查（CodeGraph 符号图 + 源码逐段阅读 + 既有 ADR/专项文档）。**本文没有跑任何运行时验证**，凡是「已实测」字样均引自被引文档，不是本轮结论。

---

## 0. 结论前置

1. **入站身份很硬，委派授权几乎为零。** 平台能回答「你是谁」（JWT/refresh/API Key/OIDC/执行器令牌四套），但**回答不了「你让哪个外部系统代表你做什么、做到什么程度、到什么时候」**：全仓没有任何应用注册表、授权码流程、同意（consent）记录、客户端凭据。唯一的「给外部系统的凭据」是把用户自己的 API Key 递出去。

2. **凭据是「任务/平台级」的，不是「用户级」的。** 任务级密钥 `tasks.secrets`（AES-GCM 信封）与平台级 `system_config`（**明文**，见 ADR-028）覆盖了「项目要用的密码」和「平台自己的口令」，但**没有** 用户 × 外部服务 的凭据实体。用户想把自己的第三方账号交给数字员工用，今天唯一可行的动作是把明文塞进某个任务的 `secrets`。

3. **「谁能用凭据」等价于「谁能触发那个任务」，而这层等价关系没有被显式建模。** 派发时 `task.secrets` 解密后随派发载荷下发到执行器环境变量（`AUTOFLOW_<KEY>`），中间没有 audience、没有单次凭证、没有消费计量。凭据的授权面被折叠进了「项目角色 + 员工授权 + 会话级免审授权」三套与凭据无关的模型里。

4. **撤销粒度与凭据粒度不匹配。** 会话有 `sid`/`sessionVersion`、执行器有 `tokenRotationEpoch` 条件轮换、会话级免审授权有终态 `revoked`——这些都是对的做法；但 `tasks.secrets` **没有 revokedAt、没有过期、没有版本**，撤销只能「改值」，无法「停用」，也留不下「谁在何时用过」的证据。

5. **最便宜的三个 P0 都不是新协议，而是把已有积木补齐边界**：应用注册表 + 精确回调白名单、凭据库 + 不落地代理、撤销终态 + 派生令牌 epoch。参考库（R6/R3）已经把结构演示得很完整，不需要自创协议。

---

## 1. 调研方法与取证口径

- 代码定位一律先走 CodeGraph（`codegraph explore` / `codegraph node <文件> --symbols-only`），非代码（ADR、专项文档、配置键清单）才用 grep / 逐段读。
- 参考库对照用参考库自带的 refsearch 语义检索脚本与直接读源文件；本文对参考库只写代号，不写名称与路径。
- 引用格式：`文件:行` 用于取证，合并后会漂移，所以同时给符号名或函数名。

---

## 2. 现状盘点

### 2.1 入站身份：四种主体，一个守卫

| 主体 | 凭据形态 | 校验点 | 撤销粒度 |
|---|---|---|---|
| 交互用户 | access JWT（含 `sid`/`type`）+ refresh（`jti`、`revoked`、`expiresAt`、UA/IP） | `common/guards/jwt-auth.guard.ts` + `auth/strategies` | 单会话 / 其它会话 / 全部（`auth.service.ts:492/507/530/546`） |
| 机器（API Key） | `acf_<64 hex>`，库内存 sha256 + 8 字符前缀 | `api-keys/api-key-auth.helper.ts:43`（JWT-only 面 → 查表 → 吊销/过期 → scope 矩阵 → 扩展词） | 单 key 软删（`revokedAt`），ADMIN 可轮换（`api-keys.controller.ts:247`） |
| 执行器 | per-executor bcrypt 令牌（`executor/entities/executor.entity.ts:331`）+ 集群共享 token 兜底（`common/utils/verify-executor-token.util.ts:38`） | 回调 HMAC 源 = 该行 `tokenHash`（`task/execution-callback-token.util.ts:28`） | `tokenRotationEpoch` 条件更新轮换 |
| 外部 IdP 登录 | OIDC Authorization Code，机密客户端，RS256 + JWKS | `auth/oidc.service.ts`（state/nonce HMAC、alg 白名单、iss/aud/exp 与 nonce 全验） | 与本地会话同一面（refresh 撤销） |

三条值得肯定的既有纪律，后面会复用：

- **API Key 不能自己续命**：`api-keys`/`auth`/`users`/`config` 是 JWT-only 路径（`jwt-auth.guard.ts:45`），泄露的 key 无法铸造新凭据。
- **API Key 主体没有 `role` 字段**（`common/interfaces/auth-user.interface.ts:29`），`@Roles(ADMIN)` 端点因此恒拒机器主体——碰巧正确，但属于「靠字段缺失」而不是「显式裁定」。
- **认证失败不区分原因**：线上统一 `API_KEY_INVALID`，精确原因只进审计（`api-key-auth.helper.ts:71`）。这是抗枚举的正面做法。

### 2.2 四套「授权」都不是应用授权

| 名字 | 授的是什么 | 存储 | 撤销 | 与凭据的关系 |
|---|---|---|---|---|
| 会话级免审授权 | 同一会话内「工具 + 参数」重复调用免审 | `agent_approvals`（`scope=session`、策略指纹、`usable`） | 终态 `revoked`，批量撤销上限 100 | 无。不涉及凭据 |
| 数字员工授权 | 某用户可用某员工，含能力收窄/资源边界/配额/设备指纹 | `employee_grant`（DB 触发器 `employee_grant_narrowing_guard`，SQLSTATE `ACF42`） | `revoked`/`expired`，到期清扫 | 无。授的是使用权，不是账号凭据 |
| 员工授权申请 | 用户申请 → 管理员批准（已是一套完整的同意 + 审批面） | `employee_grant_request` | 可撤回 / 可取消 | 无。**但这套「申请—同意—留痕」形状可以直接被应用授权复用** |
| 能力激活 | 某能力（`capabilityKey`）被谁调用、花多少、确认没确认 | `capability_activation_log` + 配额/价格 | 与 API Key 的 `revokedAt` 联动（`capability-scope.gate.ts:51`） | 弱相关。判的是「能不能调」，不是「用谁的凭据调」 |

**结论**：平台已有「同意 + 审批 + 收窄 + 到期 + 审计」的完整肌肉，但**没有一块是「应用」这个主体**。缺的不是流程能力，是主体建模。

### 2.3 凭据存放现状：四处，两处明文

| 存放位置 | 形态 | 静态加密 | 生命周期 | 谁能读 |
|---|---|---|---|---|
| `tasks.secrets` | jsonb 叶子值 | **有**（`enc:v1:` 信封，AES-256-GCM；`SEC_SECRETS_KEY` 缺失降级明文 + warn，`common/utils/secret-crypto.util.ts:36`） | 跟随任务，无版本、无过期、无 `revokedAt` | 读面无明文（`maskForResponse` → 六个星号）；**派发时解密下发给执行器** |
| `tasks.webhookSecret` | varchar，`select: false` | 同上信封 | 可轮换，一次性回显 | 仅 webhook 显式 `addSelect` 路径 |
| `system_config`（`isSecret` 行） | 明文 `value`（如 `executor.sharedToken`、SMTP 口令） | **无**（ADR-028 明确接受现状） | 可轮换；`config_history` 另存最多 50 份明文 | 读面掩码为三个星号，DB 读取者可见明文 |
| `notification_channel_configs` | RAW jsonb（webhookUrl/secret） | **无**（实体头注：`notification/entities/notification-channel-config.entity.ts:16`） | 与渠道同行开关 | 无读面直出，但 DB 内明文 |

另有两条「不落地」的正面先例，值得继承：

- **指针而非明文**：外部 Agent 旁路接入只下发 `{env:NAME}` 指针，值留在调用方环境（`capability/external-agent-bypass.ts:5`），并拒绝 `sk-`/PEM/长 hex 形态的「长得像凭据」的值。
- **能力型短时 URL**：AI 视频直链用 HMAC-SHA256（覆盖 mediaId + exp + fileName）签名，覆盖路径防换文件、覆盖 exp 自然过期、常量时间比较、secret 缺失即 fail-closed（`ai/ai-media-url.ts:24-34`）。

### 2.4 执行面：凭据必然落到不可信执行侧

派发链路是明文注入，不是代理：

```text
tasks.secrets (enc:v1)  --decryptForDispatch-->  dispatch payload.secrets
                                                   + params 合并（secrets 覆盖同名 params）
                                                   --> 执行器 env: AUTOFLOW_<KEY>
```

- 解密点：`common/secrets/secrets-crypto.service.ts:112`，调用方 `executor/executor-dispatch-payload.collaborator.ts:106`、`executor/executor.service.ts:6094/6138`。
- 注释明确「仅进派发载荷不落库」（`executor.service.ts:6012`）——落库侧确实干净，但**执行器进程内是明文**，而执行器是「用户机器上的不可信执行侧」。
- 执行器鉴权存在**集群级共享 token** 兜底路径（上传、回调、产物面都走它），单台泄露即可伪造任意执行器身份；per-executor `tokenHash` 只是「优先」。

### 2.5 Agent 能拿到什么：现在其实很窄，但窄得没有承诺

- 工具面**没有任何读凭据的工具**：工具注册表（`agent/tools/tool-registry.ts`）只暴露任务/应用/部署/执行类操作；`list_tasks` 用紧凑投影刻意剔除 `secrets`（`agent/tools/tool-binder.service.ts:305`）。
- 结果面与参数面有统一脱敏：键名规则 token/password/secret/api[-_]?key/access[-_]?key/private[-_]?key/credential 递归剥离（`agent/tools/agent-sanitize.util.ts:29`），且全仓共用 `common/utils/sanitize-secrets.util.ts` 一处实现（历史上因复制漏规则，已收口）。
- 边界闸：`agent/boundary/agent-boundary.service.ts:186` 的 `check()` 判工具层级、危险模式（shell 元字符、可执行源码键）、限流；能力白名单在 `agent/tools/gate-inventory.ts:171` 的 `GATE_INVENTORY` 里逐条登记（`trigger_task` 登记为 convergent）。

**边界结论（如实）**：Agent **不能读**凭据，但可以**消费**凭据——通过 `trigger_task` 触发一个带 `secrets` 的任务。所以「Agent 的凭据边界」=「它能触发哪些任务」在项目角色、员工授权、会话级免审三层上的交集。这个交集能精确算出来，但**没有一处代码把它显式表达成「凭据使用授权」**，因此也无法审计「Agent 用了几次某人的凭据」。

### 2.6 撤销与审计现状

- 正向：`audit_logs` append-only（ADR-025 触发器），配置写动作落审计，API Key 创建/轮换/吊销、员工授权、会话级授权撤销/导出都有稳定 action 名。
- 缺口：**没有任何 action 表达「凭据被使用」**。今天的可观测面能回答「谁触发了任务」，不能回答「这次触发用了谁的什么凭据」。
- 缺口：`tasks.secrets` 没有 `revokedAt`/`version`，所以「停用某条凭据」必须改值——改值会同时改变历史语义（审计里只有「改过」，没有「停用」）。

### 2.7 出站与 DB 姿态（与凭据外泄面直接相关）

- 出站统一走 `assertSafeHttpUrl` 姿态闸（`common/utils/safe-http.util.ts:461`），按面提供豁免开关：OIDC/AI/EVENT_WEBHOOK/EXECUTOR/NOTIF/REGISTRY 各自的 `*_ALLOW_PRIVATE_NETWORK`（`config/configuration.ts:388/436/553/674/861/1261`）。云元数据段恒拒。
- DB 最小权限**尚未落地**：应用账号缺省 `postgres`（`config/configuration.ts:234`（迁移 CLI 侧缺省值不同，见 `src/data-source.ts:153`）），本机 `autoflow` 非超管但**拥有全部表属主**；`audit_logs` 防篡改因此靠不住；生产启动还会自动跑迁移（`main.ts` 的 `runBootstrapMigrations()`），使应用账号必须持 DDL 权限。见 `docs/DB-LEAST-PRIVILEGE.md:26-45`。

**这条与凭据隔离的关系要说透**：在当前部署形态下，「能连 DB」=「能读全部 `system_config` 明文口令」+「能 `ALTER TABLE ... DISABLE TRIGGER` 后擦审计」。任何凭据库（P0-3）如果不先把这层收掉，等的只是一个更贵的柜子。

### 2.8 能直接复用的七个积木

| 积木 | 位置 | 复用到哪 |
|---|---|---|
| `enc:v1:` 信封 + 降级语义 | `common/utils/secret-crypto.util.ts` | 凭据库字段加密；轮换共存期 |
| 单一脱敏实现 + 键名规则 | `common/utils/sanitize-secrets.util.ts` | 凭据读面/日志/审计 detail |
| sha256 + 8 字符前缀 + 一次性回显 | `api-keys/api-key.util.ts` | `client_secret`、code、派生令牌 |
| 纯判定 + 空集 fail-closed | `capability-activation/capability-scope.gate.ts:38` | 应用 scope 判定（`requiredScopes` 为空即拒） |
| DB 触发器强制收窄（`ACF42`） | `employee/entities/employee-grant.entity.ts:36` | 「派生凭据不得超过签发者」的库级闸 |
| 条件更新式轮换（`tokenRotationEpoch`） | `executor/entities/executor.entity.ts:61` | 凭据 `version` → 派生令牌 epoch |
| HMAC 能力 URL / 短时 ticket | `ai/ai-media-url.ts`、`auth.service.ts:595` | 一次性同意回跳、设备码轮询 |

---

## 3. 对照参考库提炼的结构（代号）

### 3.1 R6（助手网关：可信网关 / 不可信执行）

可核对的三处实现：

1. **按会话 HMAC 派生令牌**：agent-runtime-identity-token 用「前缀上下文串 + HMAC」封装运行时身份，含 message-action 与 cron-self-management 两类 bearer，**TTL 60 秒**，并与「委派权限」逐次校验；执行审批走独立 socket。
2. **短时能力 URL 与按连接配额**：artifact-download-grants —— TTL 5 分钟、每连接最多 128 条、每条下载带 `assertCurrent()` / `release()`，连接关闭即释放。
3. **凭据生命周期状态机**：auth-profiles 目录把凭据拆成 authorization-lifetime / authorization-enrollment / authorization-settle / credential-observation / credential-write-custody / oauth-refresh-fence 六个关注点，状态原因是稳定的（expired / refresh_failed / unresolved_ref 等），且「设置流程的替换凭据」与「正常凭据」按 profile 隔离，不能进常规轮换。
4. **设备码**：clawhub-device-auth 收 device_code / user_code / interval / expires_in，并对返回值做形状校验（verification_uri 必须同源且路径固定、user_code 正则、interval 上限 60、expires_in 上限 15 分钟），并**把 device_code 注册进日志脱敏表**。

### 3.2 R3（模型/账号路由：订阅池化、配额、本地代理）

可核对的授权模型（access 包）：

- `Key` 带 `Models`（`<provider>/<model>`、`<provider>/*`、group 名）、`Accounts`、`Limit`/`More`（多窗口，「每个窗口都要有余量才放行」）、`Masked` 展示值、`Off` 停用位。
- `Issue` 是**派生签发**：TTL + Models/Accounts + Tokens/Cost 终身上限 + ReadOnly + Issuer；注释写明硬约束「**一张派生 key 不得比它的签发者活得久，也不得用签发者用不了的模型或账号**」；撤销只允许「签发者撤自己签出的」，用户可撤任意已签发 key。

这一条对本案最关键：它不是「加一个能读凭据的角色」，而是**把「谁能签发、签发出去的子凭据继承什么上限」写成不变量**。

### 3.3 四个可借的结构与一条不借

| 结构 | 借什么 | 落在本案哪一条 |
|---|---|---|
| 派生凭据的三重上限（TTL / 范围 / 终身配额） | 结构，不借代码 | P0-4 按会话临时凭证、P1-2 用量上限 |
| 凭据生命周期状态机（enroll → settle → observation → fence） | 关注点拆分与稳定 reasonCode | P0-3 凭据库状态位、P1-1 设备码 |
| 按连接的短时能力 URL + release | 「不落地」的具体形态 | P0-4 代理签发票据 |
| 设备码形状校验 + 秘密进脱敏表 | 输入侧 fail-closed 写法 | P1-1 CLI/桌面接入 |

**不借**：不复制任何代码（R2 为强 copyleft、R9/R11 许可受限），也不引入其配置格式。只取不变量与失败语义。

---

## 4. 缺口清单

排序口径：**P0 = 不做就会把凭据暴露面固化在错误形状上**（后面改要迁数据）；P1 = 能独立上线、补的是治理与可观测；P2 = 体验与长尾。每条给：用户可感知价值 / 涉及模块文件（真实路径）/ 数据模型与端点 / 安全边界（fail-closed 项）/ 不这么做的利用路径 / 工作量。

### 4.1 P0（5 条）

#### P0-1 接入应用注册表（客户端凭据 + 精确回调白名单）

- **价值**：管理员能在一个页面看到「有哪些外部系统在代表我们做事」，能单独停掉一个而不影响用户自己的自动化脚本。
- **现状**：零。外部系统只能借用户 API Key 当应用凭据。
- **涉及模块**：新增 `apps/admin-api/src/modules/app-clients/`（controller/service/entity/dto）；守卫接线 `common/guards/jwt-auth.guard.ts`（新增 `acf_client_` 前缀分支或独立 guard）；管理页 `apps/admin-web/src/pages/`（新增 AppClients 页）；审计 `modules/audit/audit.service.ts`。
- **数据模型**：`app_clients`(`id`, `name` 唯一, `ownerUserId`, `clientId` 唯一, `secretHash` sha256, `secretPrefix`, `redirectUris` text[], `scopes` text[], `status` active|disabled, `createdBy`, `createdAt`, `rotatedAt`, `revokedAt`)。
- **端点**：`POST/GET /api/app-clients`（ADMIN）、`POST /api/app-clients/:id/rotate-secret`（ADMIN，明文只回一次）、`POST /api/app-clients/:id/revoke`、`PATCH /api/app-clients/:id`。
- **安全边界（fail-closed）**：
  - `redirect_uri` **精确字符串匹配**，禁止前缀/通配/子域放宽；不匹配即 `invalid_request`，且**不重定向回不可信 URI**（防开放重定向）。
  - `client_secret` 入参缺失时**拒绝签发令牌**，不降级为 public client；比较走常量时间。
  - 注册与轮换必须 `@Roles(ADMIN)`，且该端点对 API Key 主体恒拒（复用 `JWT_ONLY_API_KEY_PATHS` 形态，别依赖「`role` 字段缺失」这种巧合）。
  - `status=disabled` 时所有校验路径立即拒，**包括已签发但未过期的 access token**（令牌里带 `clientStatusEpoch`）。
- **不这么做会怎么被利用**：外部系统把用户 API Key 存在自己的服务器上。①泄露后攻击者拿到该用户**全部**权限（含触发一切任务），而受害者只能撤 key → 该用户所有自动化同时停摆，运维通常选择先不撤；②无法回答「这把 key 是哪个厂商的」，泄露事件里无法定位通知谁；③将来补 OAuth 时，没有注册过的回调面意味着授权码可能被投递到攻击者域名 —— 一次开放重定向就等于令牌分发。
- **工作量**：M（1 张表 + 4 端点 + 1 页面 + 与 P0-2 共用 guard）。

#### P0-2 授权码 + 同意页 + 可对外解释的 scope 词汇表

- **价值**：用户能看懂「这个应用要读我的执行日志 / 触发我的任务」，点过之后有据可查；撤销是「撤销这个应用」，不是「撤我自己」。
- **现状**：`ApiKeyScope` 只有 readonly/trigger/manage 三个词 + 扩展词 `task:trigger`/`task:logs`（`api-keys/entities/api-key.entity.ts:20/45`），这是**内部分级**，对外不可解释；没有授权码、没有同意记录。
- **涉及模块**：新增 `apps/admin-api/src/modules/app-authorizations/`（authorize/token/revoke 三端点）；scope 词表与判定放 `modules/api-keys/api-key-scope.util.ts` 同族新文件（纯函数可测）；同意页新增 `apps/admin-web/src/pages/`（可参照 `SsoCompletePage.tsx` 的落地处理与员工授权申请的审批文案形态）；scope 变更要让旧同意失效，参照 `agent/boundary/agent-policy-snapshot.service.ts` 的策略指纹思路。
- **数据模型**：`app_authorizations`(`id`, `appClientId`, `userId`, `scopes` text[], `scopeFingerprint`, `grantedAt`, `expiresAt`, `revokedAt`, `lastUsedAt`)；`app_authorization_codes`(`codeHash`, `appClientId`, `userId`, `scopes`, `redirectUri`, `codeChallenge`, `expiresAt` 5 分钟, `consumedAt`)。
- **端点**：`GET /oauth/authorize`（返回应用名/申请 scope/风险提示）、`POST /oauth/authorize`（同意或拒绝，写 `app_authorizations`）、`POST /oauth/token`（code → access + refresh）、`POST /oauth/revoke`、`GET /api/me/authorizations`。
- **安全边界（fail-closed）**：
  - **PKCE S256 必选**，服务端只接受 S256，收到 plain 直接拒。
  - code **一次性**：`UPDATE ... SET consumedAt=now() WHERE codeHash=? AND consumedAt IS NULL`，影响 0 行即拒（条件写，不靠先查后写）。
  - code 与 `appClientId` + `redirectUri` 三元绑定，任一不符即拒，且**不重定向**，直接 HTML 报错页。
  - scope 白名单枚举，出现未注册词整请求拒；`scopes` 为空**不构成授权**（对齐 `capability-scope.gate.ts:42` 的「空集不构成授权证据」）。
  - 同意页必须显示「该应用将能触发哪些任务/读哪些日志」的具体范围，不能只写 trigger。
- **不这么做会怎么被利用**：①没有同意记录 → 事故复盘时无法证明「用户确实授权过」，也无法证明「用户只授权了读」；②没有 code 的一次性语义，重放即二次提权（等价于把 refresh 当 access 用）；③没有 `redirectUri` 绑定，攻击者用自己注册的回调接住别人的 code；④scope 与 API Key 三档绑死，用户只能全给或者不给，于是会选择全给。
- **工作量**：M（2 张表 + 4 端点 + 1 页面 + PKCE 与 code 消费的单测矩阵）。

#### P0-3 用户级凭据库（`user_credentials`），并把「授权给别人用」变成一等实体

- **价值**：用户扫一次码或填一次口令，把「我的 Jira / 我的邮箱 / 我的模型账号」授权给某个数字员工，之后能随时看「谁在用、用了多少次、什么时候到期」并一键停用。
- **现状**：无此实体。唯一可行路径是把明文塞进 `tasks.secrets`（`task/entities/task.entity.ts:339`）——那是**任务配置**，不是**用户资产**。
- **涉及模块**：新增 `apps/admin-api/src/modules/credentials/`（controller/service/entity/dto/port）；加密复用 `common/secrets/secrets-crypto.service.ts:126` 的 `encryptValue`/`decryptValue`；读面掩码复用 `common/utils/secret-crypto.util.ts:259` 的 `maskSecretsObject`；外发前必须过 `common/utils/safe-http.util.ts:461`；审计 `modules/audit/`。
- **数据模型**：`user_credentials`(`id`, `userId`, `providerKey`, `label`, `kind` oauth2|api_key|basic, `payloadEnc` jsonb（enc:v1 信封）, `scopes`, `expiresAt`, `refreshState` none|ok|failed, `version`, `revokedAt`, `lastUsedAt`, `createdBy`)；唯一索引 `(userId, providerKey, label)`。授权关系：`credential_grants`(`credentialId`, `subjectKind` user|employee|agent_session, `subjectId`, `allow` text[]（如 `http:jira.example`）, `expiresAt`, `revokedAt`)。
- **端点**：`POST /api/me/credentials`、`GET /api/me/credentials`（掩码 + lastUsedAt）、`POST /api/me/credentials/:id/rotate`、`POST /api/me/credentials/:id/revoke`、`POST /api/me/credentials/:id/grants`（授给员工/会话）、`GET /api/me/credentials/:id/usages`。
- **安全边界（fail-closed）**：
  - `/api/me/credentials*` 全部 **JWT-only**（API Key 不得代持或自建凭据），否则一把泄露的 key 能给自己续命——这正是 `jwt-auth.guard.ts:45` 已经为 `api-keys` 做过的事。
  - 解密只允许两个调用点（代理出站、派发注入），且必须带 `subjectKind`/`subjectId`/`allow` 三重校验；任何一处缺参数即拒，不回落明文。
  - `refreshState=failed` 时不得降级用旧 access token 继续打 provider（参考 R6 把 refresh_failed 与 expired 分开的做法）。
  - 凭据出站的主机必须过 `assertSafeHttpUrl`（含 DNS 逐地址判内网），回环/元数据段恒拒；不允许「因为是我的凭据所以放行」。
  - 读面永不回传明文与密文，只回掩码 + 元数据；`lastUsedAt` 由服务端写，不接受客户端传。
- **不这么做会怎么被利用**：①用户外部账号明文进 `tasks.secrets` → **谁能改这个任务，谁就能把它改成发到自己的 webhook**，下一个触发即拿到明文；②该凭据与任务同生命周期，任务不删凭据不失效，员工离职/换项目后仍是活的；③没有 provider 维度，无法在 provider 侧泄露事件里一次定位所有受影响的凭据；④没有 `allow` 白名单，配合 SSRF 豁免开关即可把凭据打到内网任意地址，形成「凭据外送 + 内网探测」二合一。
- **工作量**：L（2 张表 + 6 端点 + 状态机 + 代理接线 + 既有 `tasks.secrets` 的推荐迁移路径）。

#### P0-4 凭据代理 + 按会话临时凭证（凭据不落到执行侧）

- **价值**：「用户机器上的执行器被拿走」不再等于「所有任务的密码被拿走」；一次运行泄露只损失一次运行。
- **现状**：`decryptForDispatch` 后明文注入执行器 env（`executor/executor-dispatch-payload.collaborator.ts:106`、`executor/executor.service.ts:6094/6138`，注入名 `AUTOFLOW_<KEY>`）；执行器身份另有集群共享 token 兜底（`common/utils/verify-executor-token.util.ts:38`）。
- **涉及模块**：新增 `apps/admin-api/src/modules/credentials/credential-proxy.service.ts`（签发/校验派生票据）；派发改造 `modules/executor/executor-dispatch-payload.collaborator.ts`（`secrets` 字段替换为 `credentialTickets`）；执行器侧 `apps/executor-node/src/` 与 `apps/executor-desktop/src/main/` 的 env 注入点改为「带票根拉取」或「代理代发」；共享 token 收敛见 P1-4。
- **数据模型**：不新增业务表，派生票据为无状态 HMAC：`ticket = HMAC(secret, credentialId + version + sessionId + executorId + taskId + exp)`，**TTL 硬上限 300 秒、不可续期**；服务端只存 `credential_id + version` 用于失效判定。
- **端点**：`POST /api/executor/credential-tickets`（执行器凭身份换票据）、`POST /proxy/<provider>/<path>`（可选代发形态）；`GET /tasks/:id` 派发载荷不再含明文 `secrets`。
- **安全边界（fail-closed）**：
  - 票据校验失败（缺字段/过期/版本不匹配/session 终态）一律拒，**没有「未知就放行」的分支**；参考 `capability-scope.gate.ts` 的空集即拒。
  - `version` 与 `user_credentials.version` 对齐：撤销或轮换时条件更新 `+1`（照 `executor.entity.ts:61` 的 `tokenRotationEpoch` 写法），旧票据立即失效。
  - 票据只能换**该任务、该会话、该执行器**这一组；跨任务重放必须拒（票据里绑 `taskId`）。
  - 代发形态必须保留出站 SSRF 闸，且不允许把 `Authorization` 头回显进错误体或日志。
- **不这么做会怎么被利用**：①执行器被拿下 = 它跑过的所有历史任务的 `secrets` 一次性全泄露（env 里同时存在，且执行器可能长驻）；②共享 token 泄露 = 可伪造任意执行器身份拉取/回报任务，等于绕过 per-executor 令牌这层努力；③没有 audience 约束，票据或载荷被中间人抄走后可在别处复用。
- **工作量**：L（派发协议变更 + 执行器改造 + 版本失效 + 兼容期双写）。

#### P0-5 统一撤销面与「撤销即失效」的证据链

- **价值**：用户或管理员点「停用」之后，是**真的停了**，并且能拿到一句可验证的结论，而不是「应该停了」。
- **现状**：撤销各自为政且粒度不全——refresh 有 `revokeAllForUser`/`revokeSession`/`revokeOtherSessions`（`auth.service.ts:492-546`）、API Key 有软删、员工授权有 revoked/expired、会话级免审授权是终态；但 `tasks.secrets` 无 `revokedAt`、无 `version`，`user_credentials` 与 `app_authorizations` 还不存在。
- **涉及模块**：`modules/credentials/`（新）、`modules/app-clients/`（新）、`modules/app-authorizations/`（新）、`modules/api-keys/api-keys.service.ts`（撤销联动能力停用已有先例）、`modules/audit/`（新 action）、`apps/admin-web` 的「我在授权谁」聚合页。
- **数据模型**：所有凭据类实体统一三列 `revokedAt` / `version` / `revokeReason`（`revokeReason` 走 `sanitizeSecrets(maxLength:200)`，对齐 `docs/agent-grant-governance.md` 第 4 节口径）；`credential_usages`(`credentialId`, `version`, `subjectKind`, `subjectId`, `taskId`, `sessionId`, `host`, `at`, `outcome`) 供「谁用过」查询与计量。
- **端点**：`POST /api/me/credentials/:id/revoke`、`POST /api/app-clients/:id/revoke`、`DELETE /api/me/authorizations/:id`、`GET /api/me/authorizations`、`GET /api/audit?action=credential.use`。
- **安全边界（fail-closed）**：
  - 撤销是**终态**，不提供恢复（与 `docs/agent-grant-governance.md` 第 4 节「撤销是终态」一致，避免两套语义）。
  - 撤销动作必须**同步 bump `version`**，派生票据与缓存条目在下次校验即失效；不允许出现「撤销已写库但票据仍有效」的窗口（条件更新与校验读同一列）。
  - 撤销请求对授权主体之外的人一律 403，且**不暴露资源是否存在**（404 与 403 统一）。
  - 审计写失败不得静默成功：会话级授权导出走的是「`X-Audit-Recorded: 0` + warn」的宽容策略，但撤销是可追责动作，审计写失败时应当**失败**。
- **不这么做会怎么被利用**：①「撤销了但还能用」是最容易被当成平台撒谎的失败模式；已签发未过期的令牌会一直有效到自然过期（refresh 侧有 `sessionVersion` 兜住了，新面若没有 `version` 会重犯这个坑）；②没有 `credential_usages`，「我的凭据被用了几次」无法回答，泄露无法定损；③撤销原因不脱敏 → 管理员把令牌粘进原因框，写进 append-only 审计，永久留存。
- **工作量**：M（3 张表加列 + 6 端点 + 1 聚合页 + 撤销矩阵单测）。

### 4.2 P1（4 条）

#### P1-1 CLI / 桌面接入用设备码，不再收密码

- **价值**：企业 SSO/MFA 环境下，工程师不必把域密码交给 CLI；桌面端也能在浏览器里一次性授权。
- **现状**：`packages/acf-cli/src/commands/login.ts` 是用户名 + 密码（含掩码回显），OIDC 只在 Web 面（`auth/oidc.controller.ts`）。
- **涉及模块**：`packages/acf-cli/src/commands/login.ts`、`apps/executor-desktop/src/main/`（向导）、`apps/admin-api/src/modules/auth/`（新增设备授权端点）。
- **数据模型**：`device_codes`(`deviceCodeHash`, `userCode` 唯一, `userId` 可空, `scopes`, `status` pending|approved|denied|consumed, `interval`, `expiresAt`, `consumedAt`)。
- **端点**：`POST /auth/device/code`、`POST /auth/device/token`（轮询，含 slow_down 语义）、`POST /auth/device/approve`（Web 面登录后确认）。
- **安全边界**：`interval` 与 `expiresAt` 上限写死（R6 的做法是 60 秒 / 15 分钟）；`user_code` 用无歧义字符集并正则校验；`device_code` 必须登记进日志脱敏表；轮询过快返回 slow_down 而不是直接拒（防把正常客户端打死）；批准页必须显示「哪个设备、申请什么 scope」。
- **不这么做会怎么被利用**：CLI 把域密码写进配置文件或环境变量，泄露面从「短期令牌」退化为「长期人类凭据」，且撤销只能改密码（连带影响所有系统）。
- **工作量**：M。

#### P1-2 凭据使用审计与计量（`credential.use`）

- **价值**：能回答「上周这个员工的 3 次失败调用用的是谁的凭据」。
- **现状**：任务的 `triggerType`/`agentSessionId` 能回答「谁触发」，无法回答「用了谁的凭据」。
- **涉及模块**：`modules/audit/audit.service.ts`、`modules/credentials/`、`modules/capability-activation/dual-meter.ts`（已有双计量形态可参照）、`docs/api-reference.md` 的审计 action 清单。
- **数据模型**：`credential_usages`（见 P0-5），按 `(credentialId, version)` 聚合；`audit_logs` 记 `credential.use` 与 `credential.deny`（含 `reasonCode`：revoked / expired / scope / ssrf_blocked）。
- **端点**：`GET /api/me/credentials/:id/usages`、`GET /api/audit?action=credential.use`。
- **安全边界**：审计 detail 只记 providerKey/version/subject/taskId/outcome，**不记 payload 片段**；审计失败不阻塞业务但必须计数暴露（照既有 `X-Audit-Recorded` 形态）。
- **不这么做会怎么被利用**：内部滥用无法取证（谁把生产凭据挂到了自己的定时任务上），泄露事件无法定损。
- **工作量**：S/M。

#### P1-3 平台级配置密钥现值加密 + 渠道配置脱离明文

- **价值**：DB 备份与只读副本不再等于「全部口令明文」。
- **现状**：`system_config.isSecret` 行明文，`config_history` 另有最多 50 份（ADR-028 明确接受）；`notification_channel_configs` 是 RAW jsonb。
- **涉及模块**：`modules/config/config.service.ts`（所有读点 + TTL 缓存 + 回滚路径）、`common/secrets/secrets-crypto.service.ts`（`encryptValue`/`decryptValue` 已就绪）、`modules/notification/entities/notification-channel-config.entity.ts`。
- **数据模型**：不改表结构，改 `value` 的编码（enc:v1 信封）；历史行同格式，否则回滚会把信封写进现值。
- **端点**：无新增（`GET/PUT /config` 契约不变，掩码行为不变）。
- **安全边界**：无 `SEC_SECRETS_KEY` 时**逐字节行为不变**（降级模式必须能启动）；启动期读 `executor.sharedToken` 的解密失败要 fail-closed 而不是回落明文；密钥轮换的共存期要有显式的 enc:v2 预留（SEC-02 已留位）。
- **不这么做会怎么被利用**：能连上 DB 的任一进程或备份拿到共享执行器令牌 → 伪造任一执行器；拿到 SMTP 口令 → 用平台身份发钓鱼邮件。ADR-028 已列出的四条触发条件现在都还没到期，但**它是 P0-3 的前置**：凭据库上线后，若平台口令仍明文，攻击者仍有一次拿全的机会。
- **工作量**：L（读点全覆盖 + 回滚兼容 + 存量升级）。

#### P1-4 收掉执行器集群共享令牌 + DB 最小权限落地

- **价值**：一台执行器失陷不再等于「全域执行器身份可伪造」；能连 DB 不再等于「能改审计」。
- **现状**：共享 token 兜底路径（上传/回调/产物），`executor.sharedToken` 明文入库（见 P1-3）；DB 侧应用账号缺省 `postgres`、本机账号拥有全部表属主、启动自动跑迁移（`docs/DB-LEAST-PRIVILEGE.md:26-45`）。
- **涉及模块**：`common/utils/verify-executor-token.util.ts`、`common/middleware/upload-auth.middleware.ts:141`、`modules/task/execution-callback.controller.ts`、`modules/artifacts/artifacts.service.ts:892`、`apps/admin-api/src/main.ts`（`runBootstrapMigrations` 拆分）、`apps/admin-api/src/data-source.ts`。
- **数据模型**：无新表；部署契约新增两角色 `acf_migrator`（属主，跑 DDL）与 `acf_app`（仅 DML）。
- **端点**：无新增；`executor.sharedToken` 的解析顺序（DB 优先、env 兜底）在移除后要保持「缺配置即 fail-closed」。
- **安全边界**：`acf_app` 不得是任何表属主（否则 `ALTER TABLE ... DISABLE TRIGGER` 可擦审计）；`TRUNCATE` 必须单独 REVOKE（PG 里它是独立权限）；`execution_log_lines` 的运行时分区 DDL 是唯一允许的属主例外，必须写进部署契约并标注代价。
- **不这么做会怎么被利用**：见 `docs/DB-LEAST-PRIVILEGE.md` 第 1.3 节的实测表（`TRUNCATE audit_logs`、`DISABLE TRIGGER`、`session_replication_role=replica` 三种手法当前均 ALLOWED）。
- **工作量**：L（部署契约 + 迁移路径 + 分区例外）。

### 4.3 P2（3 条）

#### P2-1 组织级（团队）凭据与离职联动

- **价值**：团队凭据（如共享的发布账号）不必复制 N 份，员工离职时一次回收。
- **骨架**：在 P0-3 的 `user_credentials` 上加 `scopeKind` team|user 与 `teamId`；离职回收（`docs/plan/user-offboarding-v1.md` 已有账号停用 + 授权回收链路）新增「该用户作为 createdBy/grantedBy 的凭据需转交或吊销」一步。
- **fail-closed**：团队凭据不得被单独个人改值（需双人规则或 ADMIN + 审计）；转交必须留 `previousOwner`。
- **工作量**：M。**风险**：团队凭据是「共享密码」的温床，若没有 per-use 审计（P1-2）就不要做。

#### P2-2 令牌/密钥轮换的统一运维面

- **价值**：能回答「哪些密钥该换了、换了会不会打断在跑的会话」。
- **骨架**：把 `JWT_REFRESH_SECRET`、`SEC_SECRETS_KEY`（enc:v2 预留）、OIDC client_secret、执行器 `tokenRotationEpoch`、`user_credentials.version` 收成一张「密钥账本」视图（只读 + 轮换入口），不做自动轮换。
- **fail-closed**：轮换必须「先写新、后失效旧」，共存期上限显式；缺任一旧密钥的解密路径要能启动并明确告警。
- **工作量**：M。

#### P2-3 术语与命名收口（不是代码，但会持续制造误解）

- 现状：`applications` 是被部署的业务应用（`modules/application/entities/application.entity.ts`）；本文的「接入应用」是另一个概念。**新增实体一律叫 `app_client` 或「接入客户端」**，禁止在用户界面出现两个「应用」。
- 同步产出：`docs/api-reference.md` 新增 `/api/app-clients`、`/oauth/*`、`/api/me/credentials*` 三组契约；`docs/SECURITY-REDLINE-CHECKLIST.md` 增补「凭据面」回归项。
- **工作量**：S。

---

## 5. 排期建议与验收口径

阶段划分（每阶段可独立回滚，前置关系明确）：

| 阶段 | 内容 | 前置 | 用户可见结论 |
|---|---|---|---|
| ① | P0-1 应用注册表（含精确回调白名单） | 无 | 管理员能看到并单独停用外部接入方 |
| ② | P0-2 授权码 + 同意页 + scope 词表 | ① | 用户能在页面上看懂并同意范围，撤销按应用 |
| ③ | P0-3 凭据库 + P0-5 撤销面 | ①（命名/审计） | 用户能把自己的账号授给员工，并随时停用 |
| ④ | P0-4 凭据代理 | ③ | 执行器不再持有长期凭据 |
| ⑤ | P1-3 配置现值加密 + P1-4 共享令牌/DB 权限 | 独立，可并行 | 能连 DB 不再等于能擦审计 |

验收分级（按仓库既有口径，不得越级上报）：

- **静态/单测**：scope 判定（空集即拒）、PKCE 只接受 S256、code 一次性（条件更新影响 0 行）、`redirect_uri` 精确匹配、票据 version 失效、掩码不回明文。这些都能用纯函数 + 内存替身覆盖。
- **真实进程内集成**（真 PG + 真 Nest）：撤销后旧票据在**下一次**校验即 401/403；`credential_usages` 确实落行；接入客户端停用后已签发令牌立即失效。仅单测不足以定这条。
- **真进程/浏览器**：同意页 → 授权码 → 换令牌 → 调用一次真实端点 → 撤销 → 再调用被拒（一条完整剧本，可参照 `scripts/oidc-sso-selftest.mjs` 的形态）。
- **禁止**用「接口返回 200」当结论：要断言副作用（新增了哪行、version 是否 +1、审计是否落行）。

---

## 6. 残余与明确不做

**本轮未验证的边界（如实）**：

1. 本文全部结论为**静态探查**。没有起真实进程、没有跑浏览器、没有对任何凭据路径做渗透复现（例如「改任务 secrets 后触发即外送」是代码路径推断 + 注释印证，不是实测）。
2. 参考库只逐字核对了 R6 的四处、R3 的两处实现；R1（值守型运行时）与 R2（聊天机器人平台）的渠道/插件凭据分层**本轮未取样**，若后续要借它们的「渠道级凭据」形态，需要补一次取样。
3. `tasks.secrets` 的存量行可能仍是明文（`SEC_SECRETS_KEY` 未配置时的降级路径），迁移策略在 P0-3 里只给了「推荐从 `user_credentials` 重录」的方向，没有做存量清点——**这项工作必须先做清点再谈迁移**。
4. 撤销矩阵里「已签发 access token 立即失效」依赖 `clientStatusEpoch`/`version` 进令牌，这会给 JWT 体积与校验路径增加一次读；本文没有评估该读在多实例下的缓存代价。

**明确不做**：

- 不实现通用 OAuth 授权服务器（不做动态客户端注册、不做多 IdP 路由、不做 SCIM/组同步）——与 ADR-014 的既有边界一致。
- 不把凭据放进前端可读的任何存储（localStorage/sessionStorage/postMessage）；本轮所有方案都要求「浏览器只见掩码与短期票据」。
- 不引入新的加密依赖：信封格式、HMAC、sha256 全部复用 `node:crypto` 与既有 enc:v1 实现。
- 不在本文里给数据库迁移脚本：P0-1/P0-3 的 DDL 必须与该模块首个 PR 同批（仓库既有 bundle same-commit 纪律，ADR-005）。

