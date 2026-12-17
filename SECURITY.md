# Security Policy / 安全策略

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Audience / 受众**: Users and operators reporting vulnerabilities privately, evaluating security boundaries, or planning upgrades / 需要私密报告漏洞、评估安全边界或规划版本升级的用户与运维人员。
> **Status / 状态**: Stable / 稳定 · **Last checked / 最后核对**: 2026-12-17
> Supported release lines, private disclosure channels, response targets, security scope, and documented design trade-offs / 当前受支持的版本线、私密漏洞上报渠道、响应时限、安全评估范围及核心安全取舍。

---

## English

### Supported Versions

Security fixes are merged only into actively maintained release lines. If you run an end-of-life release, please upgrade as soon as possible:

| Component / Release Line | Support Status | Notes |
|---|---|---|
| Platform mainline `v2.6.x` (including SDK / CLI / MCP) | ✅ Supported | Receives regular updates and security fixes of all severities |
| Previous platform stable `v2.5.x` | ⚠️ Critical / High Only | Critical and high-severity security fixes only; no new features |
| Platform `<= v2.4.x` | ❌ End of Life | Upgrade to a supported release |
| Desktop Executor `desktop-v1.12.x` | ✅ Supported | Independent release track; receives security fixes |
| Python task helper libraries `0.3.x` (`autocodeflow-{ai,db,http,notify}`) | ✅ Supported | Independent release track; receives security fixes |

Release history is available on [GitHub Releases](https://github.com/LuluDeer/AutoCodeFlow/releases); upgrade steps and notes are documented in [`docs/UPGRADING.md`](docs/UPGRADING.md).

### Reporting a Vulnerability

**Do not disclose security vulnerabilities via public GitHub Issues or Discussions.**

Please submit vulnerability details privately via [GitHub Security Advisories](https://github.com/LuluDeer/AutoCodeFlow/security/advisories/new). If that channel is temporarily unavailable, contact the maintainer via their [GitHub profile](https://github.com/LuluDeer) and include `[SECURITY] AutoCodeFlow` in the subject line.

#### What to Include

- Affected component(s), version (or commit hash), and deployment topology (Docker Compose / source / single-node / multi-replica)
- Reproduction steps or a minimal PoC (HTTP request, script, or sanitized configuration snippet)
- Impact assessment: whether authentication is required, and whether unauthorized cross-user data access or node control is possible
- Any suggested fix or temporary mitigation, if available

#### Response Targets

| Milestone | Target Window |
|---|---|
| Acknowledgement of receipt | Within 3 business days |
| Initial severity triage (Critical / High / Medium / Low) & impact feedback | Within 7 business days |
| Fix or mitigation release | Critical / High: within 30 days; Medium / Low: next regular release |

Once a fix is published, we publicly credit reporters in [GitHub Security Advisories](https://github.com/LuluDeer/AutoCodeFlow/security/advisories) (note in your report if you prefer to remain anonymous).

### Security Scope

#### In Scope

- Control-plane backend (`apps/admin-api`): authentication, role-based access control (RBAC), API key permission boundaries, personal node ownership isolation, audit log protection, SSRF defenses, and injection surfaces
- Control-plane frontend (`apps/admin-web`): XSS, CSRF, client-side auth bypass, and credential exposure
- Executors (`apps/executor-node`, `apps/executor-python`, `apps/executor-desktop`): execution isolation bypass, local file authorization bypass, secret persistence on disk, and sensitive environment-variable leakage to child processes
- Private registries (`apps/registry-npm`, `apps/registry-pypi`): unauthorized publishing or pulling
- Clients & tooling (`packages/acf-cli`, `packages/mcp-server`, `packages/autocodeflow-node-sdk`, `packages/autoflow-sdk`, etc.): credential handling and dangerous-operation checks
- Deployment & infrastructure templates (`docker-compose.yml`, `docker-compose.secure.yml`, `deploy.sh`, `infra/`): weak defaults, unnecessary port exposure, and overly permissive settings
- Known vulnerabilities in third-party dependencies that are exploitable as used in this repository

#### Out of Scope

- Attacks requiring physical access to the machine, host root privileges, or full control-plane super-admin privileges
- Issues that exist only under local development defaults and do not carry over into production deployments
- Automated scanner reports without a concrete, exploitable path
- Generic vulnerabilities in upstream third-party dependencies (report directly upstream; in scope only when our usage amplifies the risk)
- Social engineering, phishing, and conventional high-cost denial-of-service attacks (low-cost amplification DoS causing widespread outage remains in scope)

### Core Security Practices & Known Design Trade-offs

#### Core Security Practices

- **Encrypted secret storage**: Task secrets and other sensitive credentials are encrypted at rest with `SEC_SECRETS_KEY` (startup logs warn if unset), masked by default in API responses, and decrypted on demand only during task dispatch.
- **SSRF egress policy**: Outbound requests from the control plane to external callbacks and executor URLs block loopback and private IP ranges by default; trusted internal targets require an explicit allowlist.
- **Personal node ownership isolation**: Personal nodes bound to a specific user enforce strict owner verification; cross-user targeted task dispatch or control commands are rejected with `403`.
- **Explicit local-file consent on desktop**: Before accessing local files, the desktop executor requires explicit user authorization through the OS native file picker and confirmation dialog, and logs access events to the audit log.
- **Continuous CI security gates**: CI runs credential-leak scanning (`secret-scan`) and dependency vulnerability audits (`npm-audit`, `pip-audit`). Dependency waivers must record a review deadline in [`docs/DEPENDENCY-REVIEW-LOG.md`](docs/DEPENDENCY-REVIEW-LOG.md) and are enforced by expiry checks.

#### Known Design Trade-offs

The following behaviors are deliberate design trade-offs—please review them before filing a report:

- **Opt-in Linux `bwrap` sandbox**: Because some host kernels and default Docker seccomp profiles block unprivileged user namespaces, the base Compose setup runs tasks directly inside a restricted non-root container. To enable `bwrap` per-task sandboxing, confirm host support and overlay [`docker-compose.secure.yml`](docker-compose.secure.yml) (see the [Deployment Guide](docs/deployment.md)).
- **Anti-enumeration error responses**: Login and selected sensitive resource checks intentionally merge error messages without distinguishing "target not found" from "credential mismatch" to reduce account and resource enumeration risk.
- **Audit log protection**: Audit logs rely on database append-only triggers to prevent routine modification and deletion (retaining only a controlled retention-cleanup transaction path), without hash chaining, to balance concurrent write throughput and query performance.
- **Stateless short-lived access tokens**: Access tokens are short-lived and validated statelessly; session revocation targets refresh tokens, so already-issued access tokens remain valid until they naturally expire.

Additional security architecture and checklists:

- [`docs/atlas/04-flows/security-model.md`](docs/atlas/04-flows/security-model.md) — Authentication and trust-chain overview
- [`docs/SECURITY-REDLINE-CHECKLIST.md`](docs/SECURITY-REDLINE-CHECKLIST.md) — Security red-line regression checklist
- [`docs/adr/README.md`](docs/adr/README.md) — Architecture Decision Records

---

## 中文

### 支持的版本

安全修复仅合入以下当前维护的版本线，使用已停止维护版本的部署请尽快升级：

| 组件 / 版本线 | 支持状态 | 说明 |
|---|---|---|
| 平台主线 `v2.6.x`（含配套 SDK / CLI / MCP） | ✅ 当前支持 | 接收常规更新与全级别安全修复 |
| 平台上一稳定线 `v2.5.x` | ⚠️ 仅高危安全修复 | 仅修复严重 / 高危安全漏洞，不含新功能 |
| 平台 `<= v2.4.x` | ❌ 不再维护 | 请升级至当前支持版本 |
| 桌面执行器 `desktop-v1.12.x` | ✅ 当前支持 | 独立发版线，接收安全修复 |
| Python 任务辅助库组 `0.3.x`（`autocodeflow-{ai,db,http,notify}`） | ✅ 当前支持 | 独立发版线，接收安全修复 |

版本发布记录见 [GitHub Releases](https://github.com/LuluDeer/AutoCodeFlow/releases)，升级步骤与注意事项见 [`docs/UPGRADING.md`](docs/UPGRADING.md)。

### 报告漏洞

**请勿通过公开 Issue 或 GitHub Discussions 披露安全漏洞。**

请优先通过 [GitHub Security Advisories 私密报告通道](https://github.com/LuluDeer/AutoCodeFlow/security/advisories/new) 提交漏洞详情。若该通道暂时不可用，可通过仓库维护者的 [GitHub 主页](https://github.com/LuluDeer) 联系，并在标题注明 `[SECURITY] AutoCodeFlow`。

#### 建议在报告中包含的信息

- 受影响的组件、版本号（或提交哈希）以及部署形态（Docker Compose / 源码部署 / 单机 / 多副本）
- 复现步骤或最小 PoC（HTTP 请求、脚本或脱敏后的关键配置片段）
- 影响范围评估：是否需要登录态、能否越权读写他人数据或控制非本人节点
- 若已有修复思路或临时缓解建议，欢迎一并附上

#### 响应与处置承诺

| 阶段 | 目标时限 |
|---|---|
| 确认收到报告 | 3 个工作日内 |
| 初步定级（严重 / 高 / 中 / 低）与影响面反馈 | 7 个工作日内 |
| 发布修复或缓解方案 | 严重 / 高危：30 天内；中 / 低危：随下个常规版本发布 |

漏洞修复发布后，我们会在 [GitHub Security Advisories](https://github.com/LuluDeer/AutoCodeFlow/security/advisories) 公开致谢报告者（如需匿名请在报告中注明）。

### 安全范围

#### 在范围内

- 控制面后端（`apps/admin-api`）：身份认证、基于角色的访问控制（RBAC）、API Key 权限边界、个人节点归属隔离、审计日志保护、SSRF 防护与注入面
- 控制面前端（`apps/admin-web`）：XSS、CSRF、前端鉴权绕过与敏感凭据泄露
- 执行器（`apps/executor-node`、`apps/executor-python`、`apps/executor-desktop`）：任务执行隔离边界绕过、本地文件访问授权绕过、凭据落盘与子进程敏感环境变量泄露
- 私有制品库（`apps/registry-npm`、`apps/registry-pypi`）：越权发布或未授权拉取
- 客户端与工具包（`packages/acf-cli`、`packages/mcp-server`、`packages/autocodeflow-node-sdk`、`packages/autoflow-sdk` 等）：凭据处理与危险操作校验
- 部署与基础设施模板（`docker-compose.yml`、`docker-compose.secure.yml`、`deploy.sh`、`infra/`）：默认弱口令、不必要端口暴露与过宽权限
- 第三方依赖链中在本仓库实际用法下可被利用的已知漏洞

#### 不在范围内

- 需要物理接触目标机器、宿主机 root 权限或控制面最高管理员权限才能实施的攻击
- 仅在本地开发环境默认配置下存在、且不会带入生产部署的问题
- 仅由自动化扫描器生成、未提供实际可利用路径的报告
- 上游第三方依赖自身的通用漏洞（请直接上报上游；若本仓库的使用方式放大了风险则纳入范围）
- 社会工程学、钓鱼攻击以及常规高成本拒绝服务攻击（极低成本即可引发大面积不可用的放大类 DoS 除外）

### 核心安全约定与已知设计取舍

#### 核心安全约定

- **敏感凭据加密落库**：任务密钥等敏感凭据通过 `SEC_SECRETS_KEY` 加密后落库存储（未配置时会在启动日志中告警），接口回传默认脱敏，仅在任务派发阶段按需解密注入。
- **SSRF 出站策略**：控制面向外部回调与执行器地址发起出站请求时，默认拒绝回环与私网地址段；确需访问受信任内网目标时须显式配置白名单。
- **个人节点归属隔离**：绑定到特定用户的个人节点强制校验所有者身份，跨用户定向派发任务或控制指令会被直接拒绝（返回 `403`）。
- **桌面端本地文件显式授权**：桌面执行器访问本机文件前，必须由用户经操作系统原生文件选择器与确认弹窗明确授权，且相关操作会写入审计日志。
- **持续集成安全门禁**：CI 常驻凭据防泄露扫描（`secret-scan`）与依赖漏洞审计（`npm-audit`、`pip-audit`），依赖豁免须在 [`docs/DEPENDENCY-REVIEW-LOG.md`](docs/DEPENDENCY-REVIEW-LOG.md) 登记复查期限并受到期检查约束。

#### 已知设计取舍

以下行为属于经过权衡的既有设计，提交报告前请先确认是否命中这些边界：

- **Linux `bwrap` 沙箱按需启用**：由于部分宿主机内核与 Docker 默认 seccomp 配置会阻断非特权用户命名空间，基础 Compose 默认在受限非 root 容器内直接执行任务；如需启用 `bwrap` 任务级沙箱，请先确认宿主机支持并按需叠加 [`docker-compose.secure.yml`](docker-compose.secure.yml)（详见 [部署指南](docs/deployment.md)）。
- **防枚举错误响应**：登录与部分敏感资源校验有意合并错误提示，不向外区分“目标不存在”与“凭据不匹配”，以降低账号和资源枚举风险。
- **审计日志保护方式**：审计日志采用数据库只追加（append-only）触发器阻止常规修改与删除（仅保留按保留期清理的受控事务路径），未引入链式哈希以兼顾并发写入吞吐与查询效率。
- **短期访问令牌无状态验签**：访问令牌有效期较短并采用无状态校验；会话吊销作用于刷新令牌，已签发的短期访问令牌在自然过期前仍可继续使用。

更多安全架构与检查清单可参考：

- [`docs/atlas/04-flows/security-model.md`](docs/atlas/04-flows/security-model.md) —— 认证与信任链全景
- [`docs/SECURITY-REDLINE-CHECKLIST.md`](docs/SECURITY-REDLINE-CHECKLIST.md) —— 安全红线回归清单
- [`docs/adr/README.md`](docs/adr/README.md) —— 架构决策记录
