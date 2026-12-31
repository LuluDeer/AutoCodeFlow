# Changelog

## [2.8.1](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.8.0...v2.8.1) (2026-12-31)


### Bug Fixes

* **acf-cli:** 等待截止与中断收尾并保留已接受执行编号 ([f8109c0](https://github.com/LuluDeer/AutoCodeFlow/commit/f8109c081bf932f58a16645cbf5c7d73728d7d59))
* **acf-cli:** 终态分页日志、tail 排空与观察板刷新顺序 ([0134ddf](https://github.com/LuluDeer/AutoCodeFlow/commit/0134ddfe1cbbb92f06f3987419feb918f13d701d))
* **acf-cli:** 补全审批中心校验错误码匹配 ([02ddd3e](https://github.com/LuluDeer/AutoCodeFlow/commit/02ddd3e324734cb72e39835a21846f2cd44212d7))


### Performance Improvements

* **ci:** 拆分静态守卫与 admin-api 覆盖率两个长尾 job ([1231219](https://github.com/LuluDeer/AutoCodeFlow/commit/1231219029a425cd7ae36eb1954787bfec0296f4))

## [2.8.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.7.0...v2.8.0) (2026-12-28)


### Features

* **cli,mcp:** 拓展 CLI 至 129 叶子命令、MCP Server 至 84 只读治理工具并同步契约守卫 ([7f55eaf](https://github.com/LuluDeer/AutoCodeFlow/commit/7f55eaff5c7f90a2705b768e393096d69939ddeb))
* **cli,mcp:** 数字员工 desk 面补齐（CLI employee 组 + MCP 4 工具） ([8ef692c](https://github.com/LuluDeer/AutoCodeFlow/commit/8ef692c10618bafae9b0226ed7bdd575c2d2342d))
* **cli:** 拓展 CLI 至 148 叶子命令（run/replay/approval watch/incident/pack/chaos）并修复轮询与跨源凭据安全 ([7efcbff](https://github.com/LuluDeer/AutoCodeFlow/commit/7efcbffc4b4f7c7752adcb4909a482a558e4f71c))
* **cli:** 拓展 CLI 至 161 叶子命令（trace/shift/drift/profile-session）、修复阈值文案并同步 CLI 图谱 ([5f24e91](https://github.com/LuluDeer/AutoCodeFlow/commit/5f24e9190c6747e63627ce1a604c3b3d07bfc6d0))
* **cli:** 拓展企业运维/诊断/CI 门禁命令并强化路径编码与凭据脱敏 ([879a012](https://github.com/LuluDeer/AutoCodeFlow/commit/879a012c8241eb87b32cf3e3620b689ea7af9abd))
* **cli:** 新增 acf mcp-hub/roundtable/doctor bundle 命令、补齐 pack install 契约并同步 CLI 图谱 ([d937d21](https://github.com/LuluDeer/AutoCodeFlow/commit/d937d21065d6d75709438321f984f45d07b6ddbd))
* **employee:** 主动汇报最小闭环（Phase 3 主动性与协作） ([e979d45](https://github.com/LuluDeer/AutoCodeFlow/commit/e979d459a54dd7db4b85d22530141b68b755c1f5))
* **enterprise:** Wave 4 (R41) 十切片企业能力扩容与契约收口 ([b3b13c8](https://github.com/LuluDeer/AutoCodeFlow/commit/b3b13c82a3dc473b331569431bc4b795ab957900))
* **mcp:** 扩展 MCP Server 至 80 工具、资源/提示词与安全硬化并同步守卫 ([06a7095](https://github.com/LuluDeer/AutoCodeFlow/commit/06a7095c381af3542abda1ccaf97e2cb6ec68654))
* **mcp:** 拓展 MCP Server 至 92 只读治理工具、补齐 SRE Prompt/Resource/进度推送并同步全仓契约守卫 ([a1233db](https://github.com/LuluDeer/AutoCodeFlow/commit/a1233db18ff050452051dc9bd8f0bd2a4bae6b5a))
* **mcp:** 拓展 MCP Server 至 96 只读工具、联动对齐 RBAC/UUID 校验并同步全仓根清单与守卫 ([cd0d65d](https://github.com/LuluDeer/AutoCodeFlow/commit/cd0d65d79d7879392c563139e101e48a1221f106))
* **mcp:** 达成 MCP Server 100 只读治理工具里程碑、修复 DTO 对账解析并同步全仓根清单与图谱 ([d6d227b](https://github.com/LuluDeer/AutoCodeFlow/commit/d6d227ba397b4e7270c6007aca63121008a8b705))
* **r39:** 技能市场版本/评价、OAuth 应用授权、用户级凭据、A2A 事件目录与 API Key 主体 ([943d594](https://github.com/LuluDeer/AutoCodeFlow/commit/943d59470ff2f8298cb42bbe9a0e07e33b4b7fea))
* **r40:** 企业场景与员工需求 16 纵切落地（目标/值守/记忆/委派/知识库/技能大厅/凭据/会话偏好/OAuth refresh/离职交接/AI 备选/MCP 桥/A2A 回调/简报/审批中心） ([0cfa22d](https://github.com/LuluDeer/AutoCodeFlow/commit/0cfa22d6e17d19f74c37ae2dc66d61796ee35753))
* **ui-audit:** 统一前端几何探针 25 维，补交互态/语言/压力/路由扩面与前后对比 ([ce87d5c](https://github.com/LuluDeer/AutoCodeFlow/commit/ce87d5ced9cee2788e0cb2857a426fe4a99e51a2))
* **wave14:** R51 真 Redis 多拓扑多副本与调度计划页面 ([b134557](https://github.com/LuluDeer/AutoCodeFlow/commit/b134557c5cc70ed7f3c02af4fa7231b9b9156b99))
* **wave18:** R55 子代理并发闸门、超时回收与等待聚合 ([c9e7f0f](https://github.com/LuluDeer/AutoCodeFlow/commit/c9e7f0f4d98207aa9a8456462db0065cf3ada55c))
* **wave28:** R65 通知归属与卡点/会话标题/审批历史/崩溃闸门/运行时清单 ([59e40fe](https://github.com/LuluDeer/AutoCodeFlow/commit/59e40fe11fac0314a86157958a8e77583610ec91))
* **wave3:** land 7 enterprise capability slices with PG-verified backend and full web mounting ([4dc4c27](https://github.com/LuluDeer/AutoCodeFlow/commit/4dc4c2790f66302d546450e05d737ff01c139df7))
* **wave43:** R78 员工生命周期、执行器灰度、自动化与终端三波收口 ([a7895fc](https://github.com/LuluDeer/AutoCodeFlow/commit/a7895fcfd4f05b692ef685449e9a015c2f60a1fd))
* **wave5:** R42 七切片企业能力深化与契约收口（290-294 迁移含 292 退还） ([7531390](https://github.com/LuluDeer/AutoCodeFlow/commit/7531390a8739154f58749b059aa880d6f7bfbfea))


### Bug Fixes

* **cli,mcp:** 守卫同步 employee 面（文档/计数/DTO 映射/闸门决定） ([cf4c881](https://github.com/LuluDeer/AutoCodeFlow/commit/cf4c881fbf815129ca953ad210775c888f40cd6f))
* **r38:** real-pg 规格补齐 capabilities 指纹迁移 + CLI 错误码归类 ([557fc90](https://github.com/LuluDeer/AutoCodeFlow/commit/557fc90249ac2ea4571b086024003565ddf46436))
* **r38:** 集成回归修复——会话归属夹具对齐 / 工具面计数同步 / 桌面冒烟选择器 ([a7530be](https://github.com/LuluDeer/AutoCodeFlow/commit/a7530beff3ce1dba45ddf915dc60f7bed2c672dd))

## [2.7.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.6.0...v2.7.0) (2026-12-22)


### Features

* **admin-api:** OTLP headers/压缩/超时与关闭上限可配置 ([bfa3618](https://github.com/LuluDeer/AutoCodeFlow/commit/bfa3618fa6220ab997d3c8043d90bc62502d5d97))
* **admin-api:** OTLP TLS/mTLS 文件配置与真 HTTPS 验证 ([f37999c](https://github.com/LuluDeer/AutoCodeFlow/commit/f37999c186377c1d1f59b8c40c9b825f4e31761b))
* **platform:** 时区/告警/回连/脱敏与构建摘要收口 ([7378b81](https://github.com/LuluDeer/AutoCodeFlow/commit/7378b815207696c55f06dae09f82928747f9c63e))
* **workbench-ui:** 新增共享工作台 UI 基座包 ([7bdcc26](https://github.com/LuluDeer/AutoCodeFlow/commit/7bdcc26369029a2e2bc5e83c3d706d0d5a51209d))
* **workbench-ui:** 新增工作台共享原语与令牌并对齐版本线 2.6.0 ([fad5885](https://github.com/LuluDeer/AutoCodeFlow/commit/fad58859e4175f0c9cc0fb36e81f47423d8c5121))


### Bug Fixes

* **acf-cli:** 裸 Bearer/JWT 错误文本脱敏 ([47a4a20](https://github.com/LuluDeer/AutoCodeFlow/commit/47a4a20300dce256cee9194194d6528a4eacc7ba))
* **acf-cli:** 错误详情 params 深度脱敏 ([f495e00](https://github.com/LuluDeer/AutoCodeFlow/commit/f495e00ca37ef17c6b3299af90fb2bec40e2523d))
* **executor:** zip 逃逸、日志包含性、JSON 日志与 git 镜像依赖 ([b2aca62](https://github.com/LuluDeer/AutoCodeFlow/commit/b2aca62fd2bb0d39822a13bfa9a0c8fa4d50cb1f))
* **mcp-server:** 补齐写面哨兵守卫并修正 tool_search 标签 ([1d00409](https://github.com/LuluDeer/AutoCodeFlow/commit/1d00409bf56293e4f70e82f79f71b9a5c9d740ff))
* **platform:** 守卫假绿/死 selftest、Python TZ 与 SDK 截断内存 ([4ff97a6](https://github.com/LuluDeer/AutoCodeFlow/commit/4ff97a68488fa9f482aa45b379751bf372be3ac0))
* **registry-pypi:** 拒绝公开/占位弱口令启动，移除默认凭据样例 ([87fccae](https://github.com/LuluDeer/AutoCodeFlow/commit/87fccaefea195c2098baf8da14d32117eaff82f2))
* **sdk:** 回调日志按 UTF-16 预算封顶，Python report 条数前置校验 ([900bf05](https://github.com/LuluDeer/AutoCodeFlow/commit/900bf051323d6e0c3ccf43fb860624b5c57c0449))

## [2.6.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.5.0...v2.6.0) (2026-12-16)


### Features

* **admin-api:** 执行日志读面 TASK_LOG_READ_SCOPE 开关 + 跨主体埋点 + SUNSET ([a104d70](https://github.com/LuluDeer/AutoCodeFlow/commit/a104d70c2cd1175d1a501faf1d92ce9fe0b2032f))
* **audit:** 圆次 3 — 阶段三可运营性（S3-1..S3-6） ([7c51a4e](https://github.com/LuluDeer/AutoCodeFlow/commit/7c51a4eb0b4dc79f635d8587ffaa2a392ff1c902))
* **audit:** 圆次 4 — 阶段四治理收口 + 编排运行终态与失败重试 ([37ff6d4](https://github.com/LuluDeer/AutoCodeFlow/commit/37ff6d482e15490396e054141aa91c03b89ae446))
* **employee+ops:** 数字员工组织模型首批切片与执行触发谱系 ([ac9a455](https://github.com/LuluDeer/AutoCodeFlow/commit/ac9a4551b921b152590dce77bc7c8bc9077213dd))
* **orchestration:** 三类剩余节点、升级处置闭环与桌面按需下载 ([8934782](https://github.com/LuluDeer/AutoCodeFlow/commit/89347827ac3d397f107ad50933e4e0335c16bf33))
* R288 Phase 1 ask 真审批 / 审计终态回填 / sweep 指标 / private 记忆上下文 ([e175700](https://github.com/LuluDeer/AutoCodeFlow/commit/e1757007dcb6063fc64dde7ad6faa800067eb3fc))


### Bug Fixes

* **admin-api,admin-web,registry-pypi,autocodeflow-node-sdk,autocodeflow-notify,devx:** artifacts 跨实例配额 + registry-pypi 三缺陷 + Agent 积压深链 + node-sdk P3 收口 ([660a9fd](https://github.com/LuluDeer/AutoCodeFlow/commit/660a9fd05a56bef73fd7ce2a3bfacdd9a33b0774))
* **admin-api,admin-web,registry-pypi,autocodeflow-node-sdk,devx:** artifacts 上传锁窗口 + registry 下载快照 + RegistryPage 双缺陷 + node-sdk EPIPE/BigInt ([541d7fe](https://github.com/LuluDeer/AutoCodeFlow/commit/541d7feb307a5ad678837c8e8398d03a326c874a))
* **admin-api,admin-web,registry-pypi,mcp-server,devx:** registry sidecar 自愈 + 金额闸诚实标缺 + workbench tool-loop 草稿 + mcp 2 缺陷 ([434a500](https://github.com/LuluDeer/AutoCodeFlow/commit/434a50036c34ec049d66a7719f90c313291fc91c))
* **admin-api,autocodeflow-node-sdk,autocodeflow-notify,autocodeflow-ai:** node-sdk P3 收口 + artifacts P2 + notify/ai P2 + 架构约束文档 ([bab80b6](https://github.com/LuluDeer/AutoCodeFlow/commit/bab80b6b11951d19d6fe03d56b61e9a72f388882))
* **admin-api:** 优雅停机自然退出（根 Redis 句柄 quit + 锁有界释放）并固化私网出站前提 ([408bdb9](https://github.com/LuluDeer/AutoCodeFlow/commit/408bdb94187285d3bb5099ff7fd2bbde708d0926))
* **admin-web,registry-pypi,mcp-server:** 修复工作台重放补齐与错误提示注入边界 ([4224483](https://github.com/LuluDeer/AutoCodeFlow/commit/42244830e6a5db430f9f08cac998fd4f3c489ed0))
* **audit:** 阶段一止血 — 闸门租约心跳与装配断言、凭证撤销收紧、监控抓取令牌、守卫续期 ([6ce9e70](https://github.com/LuluDeer/AutoCodeFlow/commit/6ce9e701e633b478e761b9f572da34baca22465e))
* **ci:** 修复 develop 全仓门禁红灯（守卫/迁移/生成物/前端与桌面 e2e） ([391fa60](https://github.com/LuluDeer/AutoCodeFlow/commit/391fa60b8c0bf353acb01b3a1ea97a2a574010d9))
* **ci:** 修复 workflow 重复 step id 并清偿 glob/semver 漏洞 ([6174398](https://github.com/LuluDeer/AutoCodeFlow/commit/617439862d78b519e053ecfe4885ffa66d343492))
* **ci:** 收口 develop 推送后的 9 类红灯 ([66f0e20](https://github.com/LuluDeer/AutoCodeFlow/commit/66f0e20dcf4e33b80a088f43aa0f71619fbb7881))
* **contract:** R349 MCP 审批 scope 透传与 API 文档中文化 ([b489a6f](https://github.com/LuluDeer/AutoCodeFlow/commit/b489a6fdbd211b8009e8215e1904a2b696c6286e))
* **guards:** R344 收口守卫链既有红与迁移就绪 ([6bc50b4](https://github.com/LuluDeer/AutoCodeFlow/commit/6bc50b42d4b9c24b81656a1fb73d4e0beacdabea))
* **mcp-server:** 清洗 API 错误文本并收口真栈验收 ([77b0bcc](https://github.com/LuluDeer/AutoCodeFlow/commit/77b0bcc8c39164b63daabdbb8858602c35ba2771))
* **mcp-server:** 阻断 API 响应 id 的 path 注入 ([ade7446](https://github.com/LuluDeer/AutoCodeFlow/commit/ade74462e097a66a2efb5e3cd9b8d82fa641ec0c))


### Performance Improvements

* **ci:** 静态守卫 collect-all + dependabot 重型矩阵裁剪 ([4058c88](https://github.com/LuluDeer/AutoCodeFlow/commit/4058c88299a40646a74a5e5688cf7bcde794dca7))

## [2.5.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.4.0...v2.5.0) (2026-12-07)


### Features

* **devx:** 中文语义检索 + make check 验收门 ([ed623f8](https://github.com/LuluDeer/AutoCodeFlow/commit/ed623f883ca09dffd652321fd749f6bcc730807b))
* **guard:** CI chain 段调用者结构守卫并自举 ([d9fe2bd](https://github.com/LuluDeer/AutoCodeFlow/commit/d9fe2bd0d7aa383951739ce27b232f5701686a0b))
* **guard:** 枚举契约测试升级为 shell 守卫并接线 ([8b31287](https://github.com/LuluDeer/AutoCodeFlow/commit/8b3128766feb59dc52562d38ac4fefb17aee5f15))


### Bug Fixes

* **admin-api,autocodeflow-node-sdk,autocodeflow-notify,autocodeflow-ai:** notification P2 批次 + artifacts 2×P1 + SDK 审计 ([b57e29a](https://github.com/LuluDeer/AutoCodeFlow/commit/b57e29ae3f04565cf29bb2dff65995c545cbbe3a))
* **admin-api,executor-python,executor-desktop,acf-cli:** 三端 __proto__ 一致拒绝 + api-reference 枚举 21/21 + desktop IPC 安全 + CLI 契约 ([8d926c0](https://github.com/LuluDeer/AutoCodeFlow/commit/8d926c047d70bd500500d9696a8ea1b453221400))
* **api,mcp,web:** releases 分页上限 + MCP 错误文案 + 表单重复提交 ([fbbec3f](https://github.com/LuluDeer/AutoCodeFlow/commit/fbbec3f404184a8b7e7e796982a4d483d2e4e6d5))
* **build,docs,guards:** node dist 排除测试文件 + preload selftest 接线 + 配置文档校准 ([2ec1c97](https://github.com/LuluDeer/AutoCodeFlow/commit/2ec1c97ae8c23ef048db3305d0e72c96a1ae2fba))
* **docker,i18n,cron:** 镜像探针 IPv4 修正 + 翻译质量守卫接线 + 错峰注释 ([9f00ac1](https://github.com/LuluDeer/AutoCodeFlow/commit/9f00ac13fc5bb5b26e3a0d5c79d030b87c68fca3))
* **events,guards:** 事件 UI 选项同步 + 7 面目录守卫 + outbox 补投真库验证 ([7dc0a90](https://github.com/LuluDeer/AutoCodeFlow/commit/7dc0a9048f2dab0af6e4b21fd843c6b3b438ec0b))
* **executor-desktop,admin-web,mcp-server,acf-cli:** desktop 安全 P2 两批 + 五端 secret 键一致 + CLI 分页/JSON 收口 ([f6dbd42](https://github.com/LuluDeer/AutoCodeFlow/commit/f6dbd4237445ced7307f79c37a95bc0f606d3215))
* **gitignore:** 审计资产反白改成递归，覆盖 assets/&lt;子目录&gt;/*.png ([a1d5a83](https://github.com/LuluDeer/AutoCodeFlow/commit/a1d5a833f9adf180a3c151ba8e451834695bc2ed))
* **guards:** CLI atlas flag 守卫 + Web Storage 凭据键禁令 + CI 产物 parity ([610b848](https://github.com/LuluDeer/AutoCodeFlow/commit/610b848b4647f45e12ff05ae2d4e8fae4657d911))
* **mcp-server,executor-node,admin-api:** MCP 错误通道值级清洗 + DB 池死锁 fail-fast + OpenAPI 契约/守卫 ([782aa5a](https://github.com/LuluDeer/AutoCodeFlow/commit/782aa5a5c5e04dd665c5131ac619d64f8d917600))
* **mcp-server,executor-python,admin-web:** 凭据剥除绕过修复 + 三方对等/DB 漂移审计 + python 三缺陷 ([14defb4](https://github.com/LuluDeer/AutoCodeFlow/commit/14defb47980b3113baa4e4281a080368b335fa9d))
* **mcp,web:** UUID 入站收紧 + 执行对比裸 token 清零 ([5b67152](https://github.com/LuluDeer/AutoCodeFlow/commit/5b67152047d7dacaa62fedc35e0fbfa98e18c59b))
* **mcp:** 同模式 UUID 字段按后端校验器逐字段收紧 ([6c382f7](https://github.com/LuluDeer/AutoCodeFlow/commit/6c382f727fdc0d27993c4109c7db106e8e77876c))
* **mcp:** 默认项目 ID 不再被 UUID 版本位校验拒绝 ([f15c64a](https://github.com/LuluDeer/AutoCodeFlow/commit/f15c64ac598bbfb1b521e1101129eec6e7571914))
* **security,guards:** 软删事务原子化 + MCP 文档守卫扩面 ([2c973a1](https://github.com/LuluDeer/AutoCodeFlow/commit/2c973a12ae682bf0f20b40d9f9e238751dbc6ae2))
* **security:** 日志注入站点收敛 + 畸形数据父页面兜底 ([76cd10f](https://github.com/LuluDeer/AutoCodeFlow/commit/76cd10f5fb682460f370f6186816f5c1db11bda2))

## [2.4.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.3.0...v2.4.0) (2026-12-04)


### Features

* **acf-cli:** 广播执行目标展示与状态着色 ([8e1ae3e](https://github.com/LuluDeer/AutoCodeFlow/commit/8e1ae3efb4f8d1f3cad460eecdc5a31d27107911))
* **capability,agent,ai,mcp:** 6-agent 并行落地 N3/N13/N14/N17/N19/N27 消费层 ([967aa7f](https://github.com/LuluDeer/AutoCodeFlow/commit/967aa7fba623830188ce138badacaee0064bcdfe))
* **capability,mcp:** 2-agent 并行接线 N24/N25 + N27 注释纠错 ([adf6dfb](https://github.com/LuluDeer/AutoCodeFlow/commit/adf6dfbdddf9376da368efc519ca0082248c5a64))
* **ci:** 真机验收接进 CI（admin-web-browser-e2e）+ 接线守卫 ([91ec0fd](https://github.com/LuluDeer/AutoCodeFlow/commit/91ec0fd7cdb92bf9eafc48285a5e678eda7208d0))
* **executor-desktop:** retryable 升到真机级 + 桌面端独立 i18n 守卫 ([5fa26a9](https://github.com/LuluDeer/AutoCodeFlow/commit/5fa26a909daa18e5304550c4a788632a040a16f1))
* **executors:** config reload, slot release, capability negotiation, and dev tools ([76f2ee8](https://github.com/LuluDeer/AutoCodeFlow/commit/76f2ee80c1aa97e023d196dd330128fa92fd70d9))
* **guards,docs:** e2e 迁移就绪守卫 + 两份开发文档状态事实核查纠偏 ([9709151](https://github.com/LuluDeer/AutoCodeFlow/commit/97091519658c3d6d0a47f249406f8552a2b2a0b1))
* **guards:** MCP 对账扩到下限/枚举/正则 + e2e 守卫识别非 push 条件 ([94e63af](https://github.com/LuluDeer/AutoCodeFlow/commit/94e63af3a3a0b619a9c3778399a590c88ddfbf30))
* **guards:** MCP 对账扩到字节上限/嵌套 DTO/query 幽灵参数 + 桌面通知深链 ([41a45c8](https://github.com/LuluDeer/AutoCodeFlow/commit/41a45c867fd5ee63aa79675a5bf45d607a09b9da))
* **guards:** MCP 工具 schema ↔ admin DTO 自动对账（抓 R20 两个真错 + 15 处缺上限） ([136288e](https://github.com/LuluDeer/AutoCodeFlow/commit/136288e5fe2848a4deb3d0494830e3f3e4a47aa7))
* **mcp:** support slug in sop_get to match agent and REST surfaces ([19d5d29](https://github.com/LuluDeer/AutoCodeFlow/commit/19d5d29cdc1a230d92c07657f633642e00fde00f))
* **platform:** harden desktop bridge, MCP surface and CLI docs ([af4260a](https://github.com/LuluDeer/AutoCodeFlow/commit/af4260adc46db2d8813e8506154712d628d06707))
* **web,api:** 业务人员身份可达——GCO §5 旅程对用户开放 ([f60c018](https://github.com/LuluDeer/AutoCodeFlow/commit/f60c018b99b9bffd54441a03b4e0400da08df514))
* **workbench,capability,im:** 工作台改造 P0-P3 基线（方案卡/能力注册表/Scope链/IM前置/审计归因） ([b1905e6](https://github.com/LuluDeer/AutoCodeFlow/commit/b1905e61fc4da4f28f15a42218dcbbdd5353bbde))


### Bug Fixes

* **admin-web:** 消除业务用户 ADMIN-only 403 死路并统一角色导航 ([04e6d2a](https://github.com/LuluDeer/AutoCodeFlow/commit/04e6d2ac0e0611793cccad529c24636f1f6ca12c))
* **ci:** remove silently-ignored Jest --retryTimes flag, add CLI flag guard ([4b7f850](https://github.com/LuluDeer/AutoCodeFlow/commit/4b7f850816da509276f8be7169ec8638d37b86f8))
* **ci:** unify admin-api TypeScript declaration with lockfile ([c967dd8](https://github.com/LuluDeer/AutoCodeFlow/commit/c967dd8f14859cfa019a5a4550ca7fb447fd23b8))
* **ci:** 守卫链接线与 CI-only 红灯修复 ([0b5b15c](https://github.com/LuluDeer/AutoCodeFlow/commit/0b5b15cbb326b00b068d87af671583c0a78a5fd0))
* **ci:** 收口 develop CI 12 个失败 job（含两轮 Windows 遗漏） ([027fec5](https://github.com/LuluDeer/AutoCodeFlow/commit/027fec5251e66e64158503266526b5ba1aaffbf8))
* **cli:** align artifact commands and tests with current contracts ([71c8f46](https://github.com/LuluDeer/AutoCodeFlow/commit/71c8f46ca4ef050f3ccd125db57b1c8b32ddd5df))
* **deps:** overrides 清除剩余 glob/tar 漏洞（19→0，dev-only 传递依赖） ([01468aa](https://github.com/LuluDeer/AutoCodeFlow/commit/01468aaae5d1b6d5bbce8f24b395a05609014c8d))
* **deps:** 消除 45 条 Dependabot 告警中的可修项（6 个 lockfile 同 major 升级） ([0aa66a9](https://github.com/LuluDeer/AutoCodeFlow/commit/0aa66a96bdcda133280be1803a50ffd0b03c94e4))
* **desktop:** 真机返修——历史页日志查看器关闭后焦点归还到触发按钮 ([da23517](https://github.com/LuluDeer/AutoCodeFlow/commit/da235178a0f389756c81c49398b20cc938041170))
* **docs,a11y:** correct SDK TaskResult example and SavedViewsBar accessibility ([a90993a](https://github.com/LuluDeer/AutoCodeFlow/commit/a90993a6a1cab4af00a53fd611ecfeabb1804e12))
* **executor-node:** install bash in alpine runtime image for shell tasks ([719018b](https://github.com/LuluDeer/AutoCodeFlow/commit/719018bf225b6be9b2b637eef9ccb7ebf17be998))
* **guards:** macOS/Node 26 下「入口判定恒假」导致的守卫自检假绿 ([96b0a6e](https://github.com/LuluDeer/AutoCodeFlow/commit/96b0a6ecdd08864af05cbd772a9d046da59f928c))
* **guards:** strip-comments 不识别正则字面量（同族缺陷第三次）——238 个文件被误伤 ([e2b5d76](https://github.com/LuluDeer/AutoCodeFlow/commit/e2b5d76a7a1bab054822d475819d2a456b8323a3))
* **mcp-server:** agent 工具与 admin DTO 契约漂移（4001 字必 400 + 幽灵参数静默丢弃） ([bbb2ff7](https://github.com/LuluDeer/AutoCodeFlow/commit/bbb2ff79a90b374ef265dbabd53115c6e5ea98f7))
* **mcp:** close redaction fail-open and export/import sentinel round-trip ([ed5f357](https://github.com/LuluDeer/AutoCodeFlow/commit/ed5f357a70dd99016f40d7a5684709abcc513442))
* **platform:** make dev 在 macOS bash 3.2 下不再起不来 ([bd6dad2](https://github.com/LuluDeer/AutoCodeFlow/commit/bd6dad21973cae2b182464af2ceb110f8f4a1781))
* **sdk,admin-api:** close 3xx callback escape and two validation gaps ([79c0614](https://github.com/LuluDeer/AutoCodeFlow/commit/79c06149e7917d4765740afeb88bc618e0c20dc8))
* **sop,mcp:** expose assignment paging instead of silently truncating at 100 ([a4d5755](https://github.com/LuluDeer/AutoCodeFlow/commit/a4d5755ff814445ca9287c7178ea6187751347e7))
* **web-types:** align updatedApp response fields and fix pairing guard ([3a2e6eb](https://github.com/LuluDeer/AutoCodeFlow/commit/3a2e6eb5efc49b92acf3d0294bd28d5e7968cfc5))
* **web,mcp:** gate owner-only UI actions and report executor list truncation ([e7bdcf0](https://github.com/LuluDeer/AutoCodeFlow/commit/e7bdcf06d1b64695887d7bf3cd57777dd00be7c3))

## [2.3.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.2.0...v2.3.0) (2026-11-22)


### Features

* **admin-web:** 管理台展示版本号改由构建期注入，单一事实源 version.txt（P1-9） ([b95318b](https://github.com/LuluDeer/AutoCodeFlow/commit/b95318b8122c785bc17fef1f8d4764e102b4fde7))
* **agent,web:** Agent 会话失败可见 —— 收件箱补上「终态」这一格（R279） ([378a124](https://github.com/LuluDeer/AutoCodeFlow/commit/378a12431db8e2b60bcd597694664b72d94f24b0))
* **agent:** 「积压」自动补入队 —— 本仓第一条自动处置判据，副作用全部封顶（R216） ([dbea247](https://github.com/LuluDeer/AutoCodeFlow/commit/dbea247b67af1ea7b3746e0834262cadb074e1ec))
* **agent:** 「队列空转」接线 —— 接管台第五个徽标，阈值由已有量推导（R207） ([3543f93](https://github.com/LuluDeer/AutoCodeFlow/commit/3543f932ced8ffba8f95a8bb8a7b32124a76ddf9))
* **guards:** `*.selftest.*` 命名即接线契约 —— 把 470 的处置表变成机器判据（R251） ([31ec977](https://github.com/LuluDeer/AutoCodeFlow/commit/31ec97746e55bec692851bd42ce895a5cca972f8))
* **guards:** 9 个真机探针的「不会静默失效」守卫（R229） ([efbe7eb](https://github.com/LuluDeer/AutoCodeFlow/commit/efbe7eb4b080ff9b3fd016edd164e2897992911a))
* **guards:** query 参数 `required` 契约守卫 + 回收 7 条欠账（R287） ([3eea12c](https://github.com/LuluDeer/AutoCodeFlow/commit/3eea12ca868b31e36956e9333158ab74653c1a21))
* **guards:** typecheck:all 必须覆盖 spec 层 —— 把教训 426 机械化（R224） ([65ca921](https://github.com/LuluDeer/AutoCodeFlow/commit/65ca921a1713993e08ca5d335d540bef655d0b20))
* **guards:** 变异体残留检测（本轮真实残留 3 次，人工发现不可靠） ([6df78af](https://github.com/LuluDeer/AutoCodeFlow/commit/6df78af8d49b28181ff1c129f3d337d402ca65ab))
* **security,cli:** 审批预览值级凭据脱敏防线 (C1) + acf deploy stop 确认门 (A3)（R289） ([1fb7d6f](https://github.com/LuluDeer/AutoCodeFlow/commit/1fb7d6f914d65aca647c59dd1c96e8edb4118db9))


### Bug Fixes

* **agent:** 「积压」判据的真实误报 —— 它的前提 jobId===session.id 只对首跑成立（R215） ([19a56e3](https://github.com/LuluDeer/AutoCodeFlow/commit/19a56e339facf3b1d42eeb2acae127d15a8b5295))
* **agent:** AGENT_OBSERVATION_TIMEOUT_MS 从配置读 —— 判据文档写了可配但代码是硬编码（R222） ([d1ec671](https://github.com/LuluDeer/AutoCodeFlow/commit/d1ec67101350ff4107f81aa4a337eb9b43cb5fd9))
* **agent:** 修掉「停摆」判据的真实误报路径 —— 并推翻它自己登记的误报成因（R210） ([d7b9380](https://github.com/LuluDeer/AutoCodeFlow/commit/d7b938074a68b6efa1078f50bf916e2f46bfcf73))
* **agent:** 观测调用超时 —— 修掉 R212 挖出的洞「Redis 卡住 ⇒ 端点挂死」（R213） ([98b2653](https://github.com/LuluDeer/AutoCodeFlow/commit/98b2653afbde09c3f5367946c337ef207181b9a4))
* **api:** 稳定 openapi 导出键序并修复 lint/audit ([88003c8](https://github.com/LuluDeer/AutoCodeFlow/commit/88003c8f657b577bbc24d324409a679ad97c8791))
* **ci:** 修复 develop 首推后的 CI 失败批（secret-scan/迁移/e2e/格式） ([357488c](https://github.com/LuluDeer/AutoCodeFlow/commit/357488c83cd44968df3cfbe97c5e34c91f0ea26b))
* **ci:** 修复依赖集成后的 secret-scan / bundle-drift / openapi-drift ([4b8f647](https://github.com/LuluDeer/AutoCodeFlow/commit/4b8f64784a75752e9768bcf6b3155147622bdc97))
* **deps:** 将 acf-cli/mcp-server 的 minimatch override 提升到 11.0.8（GHSA-g3hv-75wg-m249） ([050d0bb](https://github.com/LuluDeer/AutoCodeFlow/commit/050d0bb3f7b4997999c913a58350e3418862d479))
* **deps:** 收敛 acf-cli/mcp-server 的 minimatch 到 11.0.8 ([2facdbc](https://github.com/LuluDeer/AutoCodeFlow/commit/2facdbc43f934971924f206acdf3d4d6424c63db))
* **guards:** typecheck:all 还漏了 renderer —— R224 同一根因的推广（R225） ([472ab3b](https://github.com/LuluDeer/AutoCodeFlow/commit/472ab3bed69d6bbd234b28a56ba981ae3fef62dc))
* **registry:** admin 侧改用独立键 —— 修「包注册中心」页恒 502（R207 真机缺陷） ([ebf6597](https://github.com/LuluDeer/AutoCodeFlow/commit/ebf65974019bd5492e8e3453799dfacb66d28f35))
* **repo:** 7 个 Python 测试脚本硬编码 `python` —— 新发行版上全部 exit 127（R235） ([747d976](https://github.com/LuluDeer/AutoCodeFlow/commit/747d976031a475edf5b82a521f29e1cc24154f97))

## [2.2.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.1.1...v2.2.0) (2026-11-09)


### Features

* **ci:** 真机 PG 并发自检接入 CI 与全链（R99，链 97→98） ([d1c7df7](https://github.com/LuluDeer/AutoCodeFlow/commit/d1c7df715ff6239b67bbb3bfda76953a7d01a49b))
* **cli:** `task trigger` 支持 --consume-next-fire-point（A6b 残差，R143） ([4d961b8](https://github.com/LuluDeer/AutoCodeFlow/commit/4d961b86b4972acb949107fdf697bb8741325669))
* **desktop:** 三段独立 eslint 配齐 —— 登记表清空，`noLintEntry` 1 → 0（R176） ([c77010a](https://github.com/LuluDeer/AutoCodeFlow/commit/c77010ad9d5810458ee73f793689d4c34fb16ed5))
* **guards:** `lint:api` 接进门禁链（102 → 103 段）+ 修一个「门禁永远绿」的根因（R173） ([4c4d067](https://github.com/LuluDeer/AutoCodeFlow/commit/4c4d0677909c95c345f7442793184a09f9b67d75))
* **guards:** `lint:node` / `lint:web` 也接进门禁链（103 → 105 段）+ 判据④（R174） ([5855812](https://github.com/LuluDeer/AutoCodeFlow/commit/5855812e5dfa85d5d35a170a0e0445446e3ec550))
* **guards:** 3 条零自检守卫补自检并登记，覆盖计数 25 → 28（R155） ([b3dbec6](https://github.com/LuluDeer/AutoCodeFlow/commit/b3dbec6f86f9d7146f8eedf155f0d2b550d67d82))
* **guards:** 4 个 agent-* 守卫补 --selftest 并接进两面（R160） ([0df0d73](https://github.com/LuluDeer/AutoCodeFlow/commit/0df0d73185ecff7849f0665c0841fa2e32fe8b3a))
* **guards:** MCP 错误提示表 ↔ 后端码表的漂移闸（R146，链 101 → 102） ([a13f0b8](https://github.com/LuluDeer/AutoCodeFlow/commit/a13f0b889d2dc575505f25a8126f2d3f85b0ec8d))
* **guards:** posture matrix meta 守卫（R68，链 93→94） ([6a53c8e](https://github.com/LuluDeer/AutoCodeFlow/commit/6a53c8e847898e8a25ca530235979b985c74ce0c))
* **guards:** V8 coverage 死判据守卫（R73，链 94→95） ([5f58c51](https://github.com/LuluDeer/AutoCodeFlow/commit/5f58c518855d9255d7e9619663b24c16b9de9c64))
* **guards:** 三个 package 配齐 eslint + 进 CI 与门禁链（兑现 R175 登记）（R175 续） ([8e9cd46](https://github.com/LuluDeer/AutoCodeFlow/commit/8e9cd46f82d9507eba946cb525783a2994a153f7))
* **guards:** 判据扫描面扩到 agent-* 族（自检面 91/90 → 97/96）（R162） ([0a1577f](https://github.com/LuluDeer/AutoCodeFlow/commit/0a1577fd661df0982fde45ef26b90550beac2a27))
* **guards:** 可选依赖静默 no-op 守卫 + ADR-038 运维段落（R126，链 99→100） ([8cb188f](https://github.com/LuluDeer/AutoCodeFlow/commit/8cb188f34eaee5ac276cbac9b47905bb0b4ae8de))
* **guards:** 禁止通配/前缀式破坏性命令（R114，链 98→99） ([03d8913](https://github.com/LuluDeer/AutoCodeFlow/commit/03d89138afd79d4295e6725100f4065a014dbe87))
* **guards:** 类别单一来源守卫（R92，ADR-034 步骤 5，链 96→97） ([8988fdb](https://github.com/LuluDeer/AutoCodeFlow/commit/8988fdbeb3022d6253e2845e4f18eb8e97c44131))
* **guards:** 覆盖率下限棘轮（R137，链 100→101） ([119165b](https://github.com/LuluDeer/AutoCodeFlow/commit/119165b465d77865bfa6557d44e0e053ed406c2d))
* **guards:** 覆盖率棘轮扩到 admin-api（第三端）+ 双 step 选步确定性（R142） ([176ef68](https://github.com/LuluDeer/AutoCodeFlow/commit/176ef68efdbe2988a56a68fb7e4ec3c8f12f0d0c))
* **guards:** 覆盖率棘轮扩到 admin-web（第四端）+ 修掉一条间歇失败（R158） ([69ea2e3](https://github.com/LuluDeer/AutoCodeFlow/commit/69ea2e31bc136177922a7af482f3700b03608c4c))
* **guards:** 覆盖率棘轮扩到 executor-node + 修「测量失败仍绿」（R138） ([47b6325](https://github.com/LuluDeer/AutoCodeFlow/commit/47b632536677cf4cfa5dd9b34a8e7b4e75339b5d))
* **guards:** 跨端出站姿态一致性判据（R83，三端真跑，链 95→96） ([e8e043f](https://github.com/LuluDeer/AutoCodeFlow/commit/e8e043f28902bf96ccff1e10f18d41b784446bca))
* **guards:** 错误响应格式文档与代码对齐 + 新增守卫防再漂（R178） ([c2d0c39](https://github.com/LuluDeer/AutoCodeFlow/commit/c2d0c39631f6f27d2e869d0b2b5c9bda509402b9))
* **harness:** 钉住不变量 counter&lt;=openRows + 慢通道入口（R118b） ([fcaeb47](https://github.com/LuluDeer/AutoCodeFlow/commit/fcaeb4706152e364b9fb3cfb8e7567a2dad9b423))
* **mcp:** trigger_task 支持 consumeNextFirePoint（A6b 残差，R143） ([6a3f02a](https://github.com/LuluDeer/AutoCodeFlow/commit/6a3f02ad9a4dcd5bd3614b48033f1d53024de859))
* **mcp:** 已知后端错误码补「成因 + 下一步」（R145） ([dc23ad9](https://github.com/LuluDeer/AutoCodeFlow/commit/dc23ad9be56164d0388e327bc02870ad5cde5de4))
* **scripts:** DSN 三种形式兼容 + atlas:refresh 显式入口（R100） ([127bf65](https://github.com/LuluDeer/AutoCodeFlow/commit/127bf652222f0f8a79ea44c7119b3dec0de1a6d0))


### Bug Fixes

* **api,cli,docs:** 补 R201–R206 批次的三处接线缺口（openapi 产物 / 英文映射 / CLI 错误码） ([0f5bb21](https://github.com/LuluDeer/AutoCodeFlow/commit/0f5bb214d11103892a29d98b3278984f208ed94b))
* **api:** 「暂时没有可用执行器」族从 500/409 统一到 503 —— 让前端能自动重试（R178） ([cd6a96f](https://github.com/LuluDeer/AutoCodeFlow/commit/cd6a96fecbefa7d4e7bd227b00ddbe010b5090af))
* **cli:** acf executor 的「Running Tasks」不再是谎报——已占槽位与实际在跑分列（R68-A） ([c884633](https://github.com/LuluDeer/AutoCodeFlow/commit/c8846331fb6e396ddc8903f8b0c275a099d8990d))
* **packages:** 同步三个 package 的 lockfile + 清 2 处死导入（R175 收尾） ([8629338](https://github.com/LuluDeer/AutoCodeFlow/commit/862933852795699de7320f4a8d40b0843808b9fa))
* **selftest:** rollout 自检对齐契约（部署包源/执行器地址改私网）+ 抽共用 helper ([fae7215](https://github.com/LuluDeer/AutoCodeFlow/commit/fae7215433825bcb37efc83ac669985dff6dd2cf))

## [2.1.1](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.1.0...v2.1.1) (2026-11-02)


### Bug Fixes

* **deps:** minimatch 11.0.4 收敛 + 桌面 1.11.0 发版准备 ([9fc3270](https://github.com/LuluDeer/AutoCodeFlow/commit/9fc3270ce994d7f351e3be75f0ae0134e3132353))
* **deps:** minimatch 全量收敛到 11.0.4——一次消掉 5 条 GHSA-g3hv ([00c43ff](https://github.com/LuluDeer/AutoCodeFlow/commit/00c43ffd014e938e55c6283dfde74b786b386f08))

## [2.1.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v2.0.0...v2.1.0) (2026-11-02)


### Features

* **agent,desktop,guards:** OSS 对照调研第四批——折叠账本+不收敛熔断 / 工具面静态裁剪 / 桌面回退可验证 ([f1eaf3c](https://github.com/LuluDeer/AutoCodeFlow/commit/f1eaf3ccebbf26d566e11c3ccd8689b23ac13cc3))
* **agent,executor,docs:** OSS 对照调研第五批——策略指纹+会话级免审 / 门判据清单 / 沙箱姿态可见 / python 内存看门狗 / 分发契约 ([5810367](https://github.com/LuluDeer/AutoCodeFlow/commit/5810367b97e0a2f97ab08a1665a34cbbecd21e42))
* **agent,guards,sop,task:** OSS 对照调研首轮落地五项 ([db12555](https://github.com/LuluDeer/AutoCodeFlow/commit/db125558b8a6e8bcb7c3d62c2a2b057a8f94269b))
* **agent,guards:** OSS 对照调研第六批——Agent 部署零门修复 + 守卫覆盖哨兵 ([5c9fd26](https://github.com/LuluDeer/AutoCodeFlow/commit/5c9fd2693a3982b33ce7cf7eb7353b4bbf5c4ed5))
* **agent,guards:** 事件正文进 payload + 脱敏抽单一实现 + 拼接脚本静态校验（R7/R8 收口） ([f8dce9a](https://github.com/LuluDeer/AutoCodeFlow/commit/f8dce9ae0c41949b0882fea4fc21b332481e5681))
* **agent:** 事件因果链 `causedBySeq`（A2）+ 绑定两个未实装工具 ([526ffa9](https://github.com/LuluDeer/AutoCodeFlow/commit/526ffa99bd1db4ef67fd01acfed48d0a440552b7))
* **ai,agent,deploy,deps,guards:** OSS 对照调研第二批 ([7895ba9](https://github.com/LuluDeer/AutoCodeFlow/commit/7895ba9370a413c55e3c88b4cacf71dcb04cdebc))
* **brand:** 中台与桌面把狐狸放到产品形象位 ([f2fd8c9](https://github.com/LuluDeer/AutoCodeFlow/commit/f2fd8c97f578a83cce4be3e8ede6c2924e4d720a))
* **brand:** 狐狸形象落地——应用图标/中台 favicon/文档站 logo，托盘保留六边形 ([95fbe67](https://github.com/LuluDeer/AutoCodeFlow/commit/95fbe67b5762833756fb8645f622cb51f4b36e31))
* **deploy:** --project / --overlay——修「部署报成功但线上没变」 ([07ea00e](https://github.com/LuluDeer/AutoCodeFlow/commit/07ea00ef5ad34e9634c17e792a72232e9250df3e))
* **guards:** 事件尺寸上限一致性守卫——把**只存在于注释里**的推导变成机械保证（N13） ([d53a8d7](https://github.com/LuluDeer/AutoCodeFlow/commit/d53a8d77a8dc3a26c7e5e1593498e14e159eb43a))
* OSS 对照调研首批落地（安全/正确性/工程纪律 11 项） ([65a90a7](https://github.com/LuluDeer/AutoCodeFlow/commit/65a90a70b406efa3c6a35826577c3c5d18d9a65e))
* **task,agent,web:** OSS 对照调研第八批——尝试世代 / 事件投影对账 / 替身保真守卫 / synthetic 读面 ([476f2a8](https://github.com/LuluDeer/AutoCodeFlow/commit/476f2a8e208fb64ead71d2f167bfe8b611468a95))


### Bug Fixes

* **ci:** 恢复被误删的 test:deploy-script（selftests job 红） ([08e2c16](https://github.com/LuluDeer/AutoCodeFlow/commit/08e2c16f08617bc30f911cae948a63bc83e09d65))
* **ci:** 解 secret-scan 假阳性——脱敏器的注释与夹具被当成真凭据 ([690f906](https://github.com/LuluDeer/AutoCodeFlow/commit/690f9062342078333c0e039372abd7c699ab5f16))
* **deploy:** $name 紧跟全角括号 → ${name}（macOS bash 3.2 会当场中止） ([fb462bc](https://github.com/LuluDeer/AutoCodeFlow/commit/fb462bc03bc0d46063f218d2df54e5ca1c717084))
* **deploy:** frpc poolCount 200 → 0——关闭预热池，止住「随机 404」 ([ff2d182](https://github.com/LuluDeer/AutoCodeFlow/commit/ff2d18296ee8facbf0ee93af7f60fa470cd91e32))
* **executor:** 包下载同源改写 + 连接期重试，pull 长轮询语义修复，补单机部署方案 ([a505f39](https://github.com/LuluDeer/AutoCodeFlow/commit/a505f39dd1164062963eed22ddddd8ab9c1d2178))
* **executor:** 包缓存可观测性 + 5 处真实缺陷修复 ([#137](https://github.com/LuluDeer/AutoCodeFlow/issues/137)) ([4e3a07a](https://github.com/LuluDeer/AutoCodeFlow/commit/4e3a07a208d0e2aa564f652398c7d4a5a1741819))
* **frp:** loginFailExit=false —— frps 重启不再打死客户端 ([8a58516](https://github.com/LuluDeer/AutoCodeFlow/commit/8a5851620a52a7b6ebea1fc37af949a4fc29789d))
* **guards:** 补齐三条守卫缺口（image-pinned / 测试数字 / shell 多字节变量） ([1998cfe](https://github.com/LuluDeer/AutoCodeFlow/commit/1998cfe327308e22667ad2dab8b9728d84ed731e))
* **release:** stub CHANGELOG 纳入广播面——否则每个 Release PR 恒红 ([8b260f2](https://github.com/LuluDeer/AutoCodeFlow/commit/8b260f26afd9ae10bdbdb38c742c0e901d4a4b36))
* **security:** `event_subscriptions.secret` 补 `select: false` + 凭据列守卫（N12） ([0677d95](https://github.com/LuluDeer/AutoCodeFlow/commit/0677d9504f5f73b4a3b32c204258aac5317274a9))
* **security:** 主表正文补脱敏（4 处写入点）——注释与代码相反的那个标本 ([3a4a3bf](https://github.com/LuluDeer/AutoCodeFlow/commit/3a4a3bfdb3869b2ad135d2dbc925fd4620465927))
* **security:** 脱敏收成**一份实现**——小写凭据不再明文外发 + 跨面一致性守卫（候选 N8） ([70d6fba](https://github.com/LuluDeer/AutoCodeFlow/commit/70d6fba84cde347a1656293a0bbc7452bbbda0a3))

## [2.0.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.15.0...v2.0.0) (2026-10-29)


### ⚠ BREAKING CHANGES

* **security:** 产物上传默认拒绝共享令牌（403 ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN）， artifact 下载默认拒绝 ?token= 查询串（401）。存量部署若仍在用共享令牌上传产物或 query 传参， 必须改用 per-executor 令牌 / Authorization 头，或临时打开兼容开关 （EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN / EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT）。 迁移与判定步骤见 docs/UPGRADING.md。

### Features

* **admin-api:** AI 接入从「一个全局 provider + 每厂商一套分支」换成「注册表 + 按用途路由」+ 视频转 SOP 后端闭环 ([d358ddb](https://github.com/LuluDeer/AutoCodeFlow/commit/d358ddb129ee6eced8b3d8e3d2c6bc24cb091af4))
* **agent:** 会话发起人落库 + 审批四眼原则开关（G4，OSS 对照审计） ([3b0cd7b](https://github.com/LuluDeer/AutoCodeFlow/commit/3b0cd7b879a67eaba16a0b6937a8866eff3c0398))
* **desktop:** 三页 V5 改版（配置工作台 / 应用台账 / 历史执行台账）+ 量化巡检工具 ([201e592](https://github.com/LuluDeer/AutoCodeFlow/commit/201e592a865a9f4a027b77b7d8651765db6eca74))
* **docs:** DOC-GUARD——文档指标名 ↔ 运行时注册表双向比对守卫（并行工作区实现，主会话复核后收编） ([327de91](https://github.com/LuluDeer/AutoCodeFlow/commit/327de919fbdd2e1f533faa15a456c8d2cdb68a39))
* **security:** 产物上传要求 per-executor 令牌 + artifact 下载下线 ?token=（SEC-1 / SEC-2） ([0389e0c](https://github.com/LuluDeer/AutoCodeFlow/commit/0389e0c0e0eff2b3e2699c8969c73b5976c9d93b))
* **storage:** S3 日志存储服务端 MinIO → RustFS（Apache-2.0，真实 put/get 已跑通） ([14cf740](https://github.com/LuluDeer/AutoCodeFlow/commit/14cf74099041bf3d046870a44cd27ebfa457ba14))


### Bug Fixes

* **acf-cli:** 受理≠成功 / --json 错误行落盘 / --json 判定被参数值翻转（P2+P3×2） ([7e06d82](https://github.com/LuluDeer/AutoCodeFlow/commit/7e06d820b0bc6defbee6cffe50761c4c5af4c8ed))
* **acf-cli:** 把「待审批」当部署成功、`--wait-timeout 1m` 被吞成 1 秒 ([737e200](https://github.com/LuluDeer/AutoCodeFlow/commit/737e200c40ff7adfbe9ace85c6a2afc7d3f3f19c))
* **admin-api:** @Cron 方法体补顶层异常闸 + 机械守卫（rt-5，审计 P1 上调项） ([05904b9](https://github.com/LuluDeer/AutoCodeFlow/commit/05904b9a97b622a19b98e8cf6db35084f32f5f57))
* **admin-api:** 审计轮 [#7](https://github.com/LuluDeer/AutoCodeFlow/issues/7)/[#11](https://github.com/LuluDeer/AutoCodeFlow/issues/11) 后端收口（per-IP 硬顶 / Agent 审批如实降级 / 列级 CAS） ([63bc11c](https://github.com/LuluDeer/AutoCodeFlow/commit/63bc11c0dbdae039bf39a2aa2382f5d6705346ee))
* **deps:** 修掉两条今天新披露且可修的 moderate CVE + 顺带修出 instance-id 的环境依赖 bug ([3652dea](https://github.com/LuluDeer/AutoCodeFlow/commit/3652dea6761b4b2961dddeebcfc585d7e538e211))
* **executor:** /execute 单一模型 + params 折叠冲突两端拒绝 + env 转发协议清单（EXEC-01/05/07） ([c59741f](https://github.com/LuluDeer/AutoCodeFlow/commit/c59741faef603a4eb152a63fa907d41b400b67f9))
* **mcp:** 写工具少声明的字段会静默丢弃——补 9 个字段 + 空 patch 拒绝 ([06bc8ca](https://github.com/LuluDeer/AutoCodeFlow/commit/06bc8ca77f070bac372b89bf96c7c9599aa2be5b))
* **mcp:** 写面拒绝「脱敏哨兵回传」——读-改-写会把 [redacted] 当真实值存下去 ([4cc9e25](https://github.com/LuluDeer/AutoCodeFlow/commit/4cc9e25523bba2fea8bc8f4762e202a6ad2aea4b))
* **mcp:** 目标执行器被静默替换时必须在响应里说出来（F4） ([6b84e2e](https://github.com/LuluDeer/AutoCodeFlow/commit/6b84e2edd97266b1a6299910d028bef998fb39cf))
* **release:** 包级 CHANGELOG 改「版本可校验的指针 stub」（SDK-DX-05） ([1fc494d](https://github.com/LuluDeer/AutoCodeFlow/commit/1fc494d5241e693f8b8adcb6cc03f02996f63a30))
* **sdk-py:** get_param 改为大小写不敏感——与 node ctx.getParam() 对齐（SDK-DX-09） ([b6bb7d2](https://github.com/LuluDeer/AutoCodeFlow/commit/b6bb7d21797b5cf6af973e3affee145254b9ea9c))
* **sdk:** 可靠性层三态归一 + 对外文档回到代码事实（SDK-DX-01/02/03/06/07/08） ([3004fa8](https://github.com/LuluDeer/AutoCodeFlow/commit/3004fa8f898f1366f0fef73fe5ee50cba1c4ffbc))
* **sdk:** 环形日志溢出改为「就地可见」的 stderr 告警；文档不再声称返回值会自动上报（SDK-DX-04） ([a32270a](https://github.com/LuluDeer/AutoCodeFlow/commit/a32270a5f0a6447acdc9c5b5da83ab4ed6e960b3))
* **tooling:** 本地开发入口三处假成功 + turbo 缓存键缺 7 个变量（P2×2 + P3） ([feb34ff](https://github.com/LuluDeer/AutoCodeFlow/commit/feb34ff90b17bdebae4c59d3b519e49c0f4fc3af))

## [1.15.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.14.0...v1.15.0) (2026-10-26)


### Features

* **admin:** 中台九轮巡检收口——API Key 生命周期、SOP 归档、批量清理与失败归因 ([92a93f8](https://github.com/LuluDeer/AutoCodeFlow/commit/92a93f8c9dc8435a3d8f0c1cc81ab048cb03819a))
* **cli:** app releases 消费 truncated/retainedButTruncated——截断事实不再对 CLI 用户隐身 ([02a187a](https://github.com/LuluDeer/AutoCodeFlow/commit/02a187a90da35fc21ab40d082fddb9f03b37c06a))
* **deployment:** R1 回滚拆分双动作 + R5a 应用包内容寻址存储 ([182e9e7](https://github.com/LuluDeer/AutoCodeFlow/commit/182e9e7dd8e0e1750e5500c4ee6923d20abba914))
* **deployment:** R2 upgrade-all 覆盖面显式化——coverage 分组回显 + skipped 明细 + includeStopped opt-in ([2bddc70](https://github.com/LuluDeer/AutoCodeFlow/commit/2bddc7084816a8ee2d2009a29f9352f99f63d72a))
* **executor:** 5c releases 目录两段化——releases/&lt;version&gt;/&lt;deploymentId&gt;/（§9.7 设计稿实施） ([ec2184e](https://github.com/LuluDeer/AutoCodeFlow/commit/ec2184ec6d5fb9def781ccae9ae5e374fadbc14f))
* **executor:** P1 修复——私有 PyPI 凭据通道（netrc 子进程注入，E2E 实证 401 修复） ([4624e4e](https://github.com/LuluDeer/AutoCodeFlow/commit/4624e4e04342ae782cad2f34e74599239b0af1b2))
* **mcp:** update_task 参数面对齐 UpdateTaskDto——15 新字段 + 2 修复 ([a953e80](https://github.com/LuluDeer/AutoCodeFlow/commit/a953e807e87a2b9a9a10145631daf98b172575d1))


### Bug Fixes

* **acf-cli:** R108 覆盖闸补录 EXECUTOR_COMMAND_RESULT_NOT_OWNED——bf102733 新码(403,command-result meta 跨行回报归属绑定)未同步 CLI 基线的跨包疏漏；按同语义先例 SOP_ASSIGNMENT_NOT_OWNED_BY_EXECUTOR 入领域状态类基段(6 类规则给不出 CLI 处置建议，permission 规则只认 _NOT_OWNER/NO_OWNER)；410/410 ([a6b972a](https://github.com/LuluDeer/AutoCodeFlow/commit/a6b972a1dd03bda37fcec9f6c272fc36459965e3))
* **ci:** check-migrations 第二轮四条守卫收口——env 漂移/裸异常/ADR-026 豁免窗口/恒定时间标记位置 ([ea9dcec](https://github.com/LuluDeer/AutoCodeFlow/commit/ea9dcec19e97dd3514f8c52c381c3d5834e98caf))
* **ci:** R4/R5 提交引入的两处 CI 红收口——根 lock puppeteer 污染清除 + 漏改 spec 的 DataSource 替身 ([f8943ee](https://github.com/LuluDeer/AutoCodeFlow/commit/f8943eea56ec04d384578caf5ed6cb7570d3b0d1))
* **ci:** 二轮红灯——响应 schema 缺口、ip-address ReDoS、多义测试匹配 ([ef5a50f](https://github.com/LuluDeer/AutoCodeFlow/commit/ef5a50fc567fccd44e215067635ed17cd2e73cf0))
* **ci:** 修首推 CI 三处红灯——动态 i18n 键、CLI 错误码归类、测试隔离 ([7e747b0](https://github.com/LuluDeer/AutoCodeFlow/commit/7e747b01ba1149d7708df8aad22ecb7554ad496f))
* **config:** 执行器 shared token 读端点与校验同序（DB 优先 env 兜底）——env 形态部署下向导此前谎报「尚未配置」并诱导写入 DB token 触发全体执行器 401（demo 实测踩中）；install-cmd 503 按错误码分流文案（配置缺失≠服务故障）；demo 栈补 ADMIN_API_URL 且种子不落 DB token；补 3 个既有 spec 的 NestConfigService provider（DI 缺失回归拦截至本轮门禁） ([edc778b](https://github.com/LuluDeer/AutoCodeFlow/commit/edc778b403474f375bb4a27c005ad3710549cb99))
* **deps:** 安全审计轮——5 条新 GHSA 清偿（multer high / body-parser high / fast-uri×4 / nodemailer×3） ([ba5adfc](https://github.com/LuluDeer/AutoCodeFlow/commit/ba5adfc2e9a588b70878a54c70ada720092aeba8))
* **executor-node,sdk:** 日志脱敏三漏网收敛 + SDK 文档漂移两处 ([9c9710e](https://github.com/LuluDeer/AutoCodeFlow/commit/9c9710e4b8eea272ba3a566aba89fbe2ca0f0066))
* **executor,application:** 部署死锁链三层收口——①注册 409 自愈：容器化执行器重建后指纹盐落容器层+MAC 随机致身份漂移，按地址找回旧行却 foreignInstall 恒 409、token 双路全 409、心跳恒 401、部署行永久在途且 stop/删/删应用三面全堵（真机实证 789 次重试）；push 占位行满足 canTakeOverAbandonedAddressRow 三前置（OFFLINE 判死/push 模式/静默超 5min 窗，fail-closed）即接管重签令牌，否则维持 409 ②deploying 超时兜底：既有 detectStuckDeployments sweep 补 DEPLOYMENT_STALL_TIMEOUT_MS=30min（updatedAt=最后心跳续命防误杀慢网络大包）+PENDING 5min+中文判败文案 ③出口链 spec 钉死 sweep 判败→stop→remove 全链放行；SOP 写审计 8 端点补 username 透传（此前操作人显示「系统」且按用户筛不到）；push 链 statusMessage 三处英文直出改可读中文；compose admin-api 挂 admin_uploads 卷（上传包存容器层重建即悬空）；受影响模块 1707+全量 6049 用例绿 ([3ad32be](https://github.com/LuluDeer/AutoCodeFlow/commit/3ad32be928876223769d01e4b849cbc94f2dc637))
* **packages:** 共享包层审计 8 项收口——acf-cli 错误码覆盖活红修复（CORS_ORIGIN_NOT_ALLOWED/EXECUTOR_PACKAGE_STORAGE_PATH_ESCAPED 按 catalog 语义入基线，6 类规则会给误导建议；vitest 410/410）/autocodeflow-http 文档-实现漂移改 parity 地图（四端对齐虚假声称→本包↔node-sdk 两端+互指注释）/熔断 open 类型化 CircuitBreakerOpenError（对齐 node-sdk）/响应体 50MB cap 双包同构（流式双闸+构造参数出口+ResponseTooLargeError）/退避加性均匀 jitter（封顶防短退避被抖动支配）/ProtocolError 保持熔断不重试评估钉死（瞬时形态已被 5xx/429/网络/超时三路覆盖，落到协议错=确定性缺陷）/AI prompt XML 定界+同名闭合标签中和防逃逸（token 预算不变）/db statement_timeout 30s 可配置（PG 方言变体覆盖，短生命周期进程堵死面防护）/mcp-server·node-sdk /api 归一方向互指注释；各包套件 55/178/67/30/302/142/410 全绿 ([59b5ebe](https://github.com/LuluDeer/AutoCodeFlow/commit/59b5ebe49262275af5addda0957094dd52d8c75a))
* **registry-npm:** npm 私服审计收口——N-1 执行器私包安装 401 根治（compose 漏注凭据为与 PyPI netrc 完全对称的缺口；实测否定 token 路线——Bearer base64 被 5.31.1 拒、JWT 60d 静默断裂且存量用户不可重签，改 NPM_REGISTRY_USER/PASS Basic 通道回落 REGISTRY_USER/PASS，executor-node .npmrc 生成 _auth 行 token 优先兜底互斥，--ignore-scripts 闸扩为任一凭据；容器内真客户端探针 401→404 实证）/N-3 max_users:-1 关自助注册+摘 autoflow-public 网络（调用方逐一核对全在 internal）/N-4 npm 代理读面失败路径审计（成功高频低信号不落，recordRegistryReadAudit 与上传同形态，audit 失败不抬 502）/N-5 启动前 umask 077+chmod 600（read_only 容器卷内可行实证）/N-6+N-2 README 矩阵补齐+已知豁免节（search 200/401 回显 oracle 逐条接受理由）/N-8 新增 demo smoke 只读探针 6 项/N-9 verdaccio pin 从 compose 解析防漂移/N-7 空目录清理；registry 37/37+executor-node 170 用例+bug18 42 断言+smoke 6/6 全绿 ([f7078f4](https://github.com/LuluDeer/AutoCodeFlow/commit/f7078f4bbce7cef7dccd92b2f95191989d33bfff))
* **registry-pypi:** 独立审计 13 项收口——P1-1 预认证无界请求体缓冲（FastAPI 依赖解析前 await request.form() 完整消费 body，Starlette 对 file part 无上限，chunked 绕过 Content-Length 预检，50MB 闸只护 /data 不护网络侧，匿名可顶爆 16G tmpfs；中间件层上传路由拒 chunked 411+超限前置 413；连带根治 admin-api 代理 form-data 默认 chunked——显式 content-length 字节级探针验证含非 ASCII filename；tmpfs size=1g 兜底；流式根治评估登记）/P2 删除·下载链审计补全（registry.pypi.delete/download，404 不落防噪声）/P2 Basic 防爆破（对端 IP 键连续 5 次后 2^n 封顶 300s+TTL 清扫+成功清零，429+Retry-After）/P2 sidecar 先写后 link+失败回滚制品（500 必然未发布，孤儿 os.replace 矫正）/P3 启动+节流清扫 .upload 残留/竞态 500 收口（rmtree 幂等 404、stat OSError 跳行）/health 可写性探针 503 真实化/审计字段统一截断+归一化名/name·version 128·64 字节闸/ASCII 凭据启动闸/--no-access-log 保审计留存/wheel dist 段不一致 warning 审计；pytest 198(156+42)+registry 37/37 全绿 ([f2ca70d](https://github.com/LuluDeer/AutoCodeFlow/commit/f2ca70d8d4a97d3680e45dd5259ec5ee82e959de))
* **registry:** 包注册中心在 Docker 部署下必然 502——注入缺失 + Verdaccio 登录死循环 ([f8806be](https://github.com/LuluDeer/AutoCodeFlow/commit/f8806be253c441820e7567421011fdfa47ff5a2b))

## [1.14.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.13.0...v1.14.0) (2026-10-22)


### Features

* **devx:** 激活 demo、真实模型桌面 Agent 与截图多模态诊断 ([4c32264](https://github.com/LuluDeer/AutoCodeFlow/commit/4c322643a75ff375848e96c3717dfa79bfc63bfd))


### Bug Fixes

* **deps:** py-libs 三包 certifi 升到 2026.10.19（清 3 条 critical）+ uv.lock 漂移校正 ([a091617](https://github.com/LuluDeer/AutoCodeFlow/commit/a091617c293233e3be8e6d8421c81dc58503db88))
* **deps:** py-libs 四包 certifi 升到 2026.10.19，并修掉 uv.lock 的 editable 版本漂移 ([bbf3ad0](https://github.com/LuluDeer/AutoCodeFlow/commit/bbf3ad0d82fd8db6bc53e0fdbc301bb4cb9cae41))
* **deps:** 清偿可修复的 Dependabot 告警 ([f17307e](https://github.com/LuluDeer/AutoCodeFlow/commit/f17307eb7cc6fbcef57dc2a7743b4f789af719ea))
* **executor:** 地址告警误报 + 部署下发失败（生产报告 2026-10-22 全量修复） ([8ec47e8](https://github.com/LuluDeer/AutoCodeFlow/commit/8ec47e89d2c039db464669973d5d801d79e07ccc))
* **install,compose:** 执行器地址采集加固 + compose 对外地址必填 ([2da0573](https://github.com/LuluDeer/AutoCodeFlow/commit/2da05734156a4e76cead219fd720c602ea50c74d))

## [1.13.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.12.1...v1.13.0) (2026-10-21)


### ⚠ BREAKING CHANGES

* **desktop:** remove V2 renderer and restore V1 (1.9.2)
* **desktop:** ship V2 renderer as the default UI (2.0.0)

### Features

* **adr-026:** 守卫新增 `--report-saves` —— 盲区①的可见化（60 处候选） ([0bb940b](https://github.com/LuluDeer/AutoCodeFlow/commit/0bb940b6b545208ce27d671e1f453799c1545169))
* **ci:** ADR-026 静态守卫——无条件状态写「只减不增」棘轮 ([4bb9959](https://github.com/LuluDeer/AutoCodeFlow/commit/4bb99599142a1327fcd14d8ab6e50dd209027951))
* **ci:** 新增错误码化回退守卫 —— admin-api 裸内置异常 throw 恒为 0 ([500c8bc](https://github.com/LuluDeer/AutoCodeFlow/commit/500c8bcc03076e8f93c68b617d1aba06df06a9c3))
* **desktop:** ship V2 renderer as the default UI (2.0.0) ([43ec4b2](https://github.com/LuluDeer/AutoCodeFlow/commit/43ec4b23447d53922118255b94dc49ce390c3cb9))
* **errors:** 三端透出 admin-api errorCode/params（python http / python sdk / MCP） ([e6513f9](https://github.com/LuluDeer/AutoCodeFlow/commit/e6513f95b88cce5bc7b1f48f6d9839bc347199c8))
* **executor-desktop:** 多尺寸 UX 打磨与视觉巡检脚本 ([5ec4a88](https://github.com/LuluDeer/AutoCodeFlow/commit/5ec4a8814a6b48b4deceba95488bbaadf78389b7))
* **sdk,cli:** 透传 admin-api 稳定错误码并按 6 类给处置提示 ([1382253](https://github.com/LuluDeer/AutoCodeFlow/commit/138225378550e4e4ecc84b649edea7784d9ee8b0))


### Bug Fixes

* **cli:** 破坏性动作的确认门补全 + 本地数值参数不再静默兜底（R192-A1） ([8ad61fd](https://github.com/LuluDeer/AutoCodeFlow/commit/8ad61fdcfbddca1ad06bb15be0bd25968dae6109))
* **deps:** bump follow-redirects to 1.16.1 and uv to 0.13.4 ([758f35b](https://github.com/LuluDeer/AutoCodeFlow/commit/758f35b960e75044ab9aa82919f9496be401c8da))
* **deps:** mcp-server 锁文件升级 hono 4.13.7 -&gt; 4.13.13（修 GHSA-5r4p-p66f-jhc7） ([d31a0d4](https://github.com/LuluDeer/AutoCodeFlow/commit/d31a0d4872832a141dd4ceceb8642d92403ec910))
* **executor-desktop:** 主进程安全面审计——IPC sender 闸 + check-port 参数闸（R86-A1）+ 两个从未执行的 selftest 接线（R88） ([55ac29e](https://github.com/LuluDeer/AutoCodeFlow/commit/55ac29e7949a113d85e4eaca2f5cad2b725722b4))
* **mcp-server:** env 与 params 补**字节**口径上限——和 R111 的「码点」是两件事（R115） ([a8a9a02](https://github.com/LuluDeer/AutoCodeFlow/commit/a8a9a02f8696ca632255294dfbbe17b00a53adce))
* **mcp-server:** 入参字符串补长度上限，逐字段对齐后端 DTO（R111-A1） ([ba16215](https://github.com/LuluDeer/AutoCodeFlow/commit/ba16215e7efd603e945dfdc5ea5eb451e4f43f48))
* **mcp-server:** 工具出参加一层凭据剥除——上游干净，但只有一层（R110） ([fa5f8fa](https://github.com/LuluDeer/AutoCodeFlow/commit/fa5f8facd1e7e345fd0731cbd97c2b9ba16a8fa3))
* **mcp-server:** 形状漂移不再伪装成「全清」——list_dead_letters 补 isError（R114） ([5ccd81e](https://github.com/LuluDeer/AutoCodeFlow/commit/5ccd81ef29598bb62b503f9582c6dbc1c6da4173))
* **mcp-server:** 收紧 8 个枚举入参并为 params:{} 恢复「无覆盖」语义（R107-A1） ([58a551e](https://github.com/LuluDeer/AutoCodeFlow/commit/58a551e486f26a75be7b676249eef4d04bb9df07))
* **mcp-server:** 空载荷不再伪装成成功——get_execution / timeline 补 isError（R112） ([5c42f74](https://github.com/LuluDeer/AutoCodeFlow/commit/5c42f74e321559a84e4c8771a3c03abbf5bd03ba))
* **notification:** 出站面审计——未注册渠道静默丢告警、渠道开关失效、读面 ?key= 明文（R150-A1） ([ce67bc7](https://github.com/LuluDeer/AutoCodeFlow/commit/ce67bc7ededcfd5587a9c0fa29c15374ce1a84b5))
* **release:** 把 atlas 的两处 lockstep 版本声明纳入 release-please 广播 ([53f0f22](https://github.com/LuluDeer/AutoCodeFlow/commit/53f0f222974cc93d10131ceba8239219ca19ea34))
* **sdk:** 对外 SDK 健壮性审计——错误面统一 / 尊重 Retry-After / 回调路径判定修正（R177-A1） ([103cff3](https://github.com/LuluDeer/AutoCodeFlow/commit/103cff341f0cfd8fc1cc902fae85e70d8d157996))
* **sdk:** 终态回调的单次重试等待封顶 5s——别让「为可靠性做的重试」把终态丢掉（R191） ([135f4b3](https://github.com/LuluDeer/AutoCodeFlow/commit/135f4b332838e632a76643870b2b183de80ed7fb))


### Reverts

* **desktop:** remove V2 renderer and restore V1 (1.9.2) ([7492dda](https://github.com/LuluDeer/AutoCodeFlow/commit/7492dda76ad51115a6a509a20a42019c64362572))


### Miscellaneous Chores

* **release:** 下一版按 minor 走（1.13.0），并校正 SDK README 的版本标注 ([175494e](https://github.com/LuluDeer/AutoCodeFlow/commit/175494efb361542c2fa2fd1ee738e11ce0af4032))

## [1.12.1](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.12.0...v1.12.1) (2026-10-19)


### Bug Fixes

* **deps:** 一次性清偿 38 条 Dependabot 告警——27 条修复（js-yaml / tmp / dompurify / uuid / brace-expansion / glob / undici / vite / esbuild / anyio / pytest）+ 11 条登记豁免（extract-zip / http-cache-semantics / sprintf-js / stream-json，均为上游无修复版） ([d7e5f29](https://github.com/LuluDeer/AutoCodeFlow/commit/d7e5f292759a2b40ce8e2d1aef4f0fd172c8c203))
* **docs-site:** vitepress 1.6.4 → 2.0.0-alpha.20，vite 5 → 8.3.4，esbuild 告警归零 ([d7e5f29](https://github.com/LuluDeer/AutoCodeFlow/commit/d7e5f292759a2b40ce8e2d1aef4f0fd172c8c203))
* **desktop:** 修 history-watcher 真实 fs.watch 冒烟的测试竞态（macOS runner 偶发） ([494ff6a](https://github.com/LuluDeer/AutoCodeFlow/commit/494ff6a9))

### ⚠️ Breaking Changes

* **python-sdk:** `autoflow-sdk` 的 `requires-python` 由 `>=3.9` 收紧到 `>=3.10`。
  anyio 的修复版（4.14.2+）只支持 Python ≥3.10，而 3.9 分支解析到含 **critical** 漏洞
  且无修复版的 4.12.1。Python 3.9 用户需先升级解释器。

<!--
本节经人工校正（release-please 生成时把同一条修复按 develop commit / merge commit /
main merge 列了三次）。这是本仓已记录的已知偏差（见 1.11.0 / 1.10.1 小节注释与
.github/workflows/release-please.yml 的 v1.3.0 注记），根因是「非规范 merge 标题 +
develop 直推 commit」与 release-please 的遍历交互。此处按 1.11.0 的同一做法人工合并。
-->

## [1.12.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.11.0...v1.12.0) (2026-10-18)


### Features

* **api:** 游标分页加性过渡 / 跨实例配置缓存失效 / 可观测性遗留清理 ([704f749](https://github.com/LuluDeer/AutoCodeFlow/commit/704f749e69f30ea52bee2f2ef174e7fd9679af66))
* **api:** 限流白名单守卫 / HTTP RED 指标 / 磁盘堆健康检查 / 备份恢复演练 ([6087b47](https://github.com/LuluDeer/AutoCodeFlow/commit/6087b47fed806411f78f1b8e9fc06b833680e355))
* 优化 CI 流水线并升级 README ([2060b7d](https://github.com/LuluDeer/AutoCodeFlow/commit/2060b7dff7f747630ba3d174d7073bd0ec3e6b33))


### Bug Fixes

* 修复审计报告的 7 项 P1 高危缺陷 ([f3e340d](https://github.com/LuluDeer/AutoCodeFlow/commit/f3e340df29c463ff82c99a620b0f8fe8555eef18))
* 修复审计报告的 P2/P3 缺陷（SDK 连接池、调度器异常、跨连接死锁、部署与脚本） ([5ce4356](https://github.com/LuluDeer/AutoCodeFlow/commit/5ce4356cec56a84bbd767f3e33b2d751e9193379))
* 修复测试隔离缺陷与自检脚本腐烂（三项真实缺陷） ([19aa9fb](https://github.com/LuluDeer/AutoCodeFlow/commit/19aa9fb46439d336a05dd6718fc3d53dafb1e48d))

## [1.11.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.10.1...v1.11.0) (2026-10-16)


### Features

* **i18n,executor,admin:** 全量错误码化 + API 文档双语 + ADR-017 阶段 3 执行器行身份 ([4bfe376](https://github.com/LuluDeer/AutoCodeFlow/commit/4bfe376689ca9d938a41ba799434960dc44f512f))


### Bug Fixes

* **ci,i18n,e2e:** 修首轮 CI 的 6 个红——注入串联/守卫基线/产物摘要/playwright locale ([60659de](https://github.com/LuluDeer/AutoCodeFlow/commit/60659dedfbede1bbc6190e390a7daba250f731ed))
* **e2e,desktop:** 修二轮 CI 余下 2 红——e2e 断言随中文化与读面富化更新 + bundle 字节哈希回填 ([03c8cf4](https://github.com/LuluDeer/AutoCodeFlow/commit/03c8cf4ecc40aa66e3ceb836475c58a7699d65e1))
* **task,e2e:** 修三轮 CI 余下 2 红——pinned 离线被错报「脚本错误」+ e2e 状态级联 ([a3f719b](https://github.com/LuluDeer/AutoCodeFlow/commit/a3f719beec19dd13efbbc25468c25e900bec49b9))
* **task:** EXECUTOR_OFFLINE 判据收成单一事实源——pinned 离线被错报「脚本错误」的根因在第二份副本 ([9e55c12](https://github.com/LuluDeer/AutoCodeFlow/commit/9e55c1261a61f88cea09a7df57c866e740804ab5))

<!--
本节经人工校正（release-please 于 2026-10-16 生成时有两处偏差）：
1. **Features 重复**：同一条 feat 列了两次——596ac76（`Merge pull request #48`，
   取用了 PR 标题）与 4bfe376（该 PR 内的真实 commit）。已删去 merge 那条，
   保留真实 commit。
2. **Bug Fixes 漏三条**：原只列 60659de，漏了 03c8cf4 / a3f719b / 9e55c12——
   三条均属 `git log v1.10.1..v1.11.0` 范围内的真实修复。

⚠️ 该偏差**并非本轮特有**：v1.10.1 小节同样重复（8cbb22f 与 2b4a52f 为同一条
A-11R 消息）。根因是「非规范 merge 标题 + develop 直推 commit」与 release-please
的 PR 关联/遍历交互——`.github/workflows/release-please.yml` 的 v1.3.0 注记
「非规范 merge 标题触发 conventional 解析错误吞掉 feat 遍历」已记录同类现象。
规避建议（任选其一）：
  · develop → main 改 **squash merge**，且 squash 标题写规范 conventional 文案；或
  · 合并 Release PR 前**人工核对**其 CHANGELOG 差异，必要时按本节方式校正。
-->

## [1.10.1](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.10.0...v1.10.1) (2026-10-14)


### Bug Fixes

* **executor,admin,sdk:** A-11R——params 注入字符串回归裸值 + 类型化通道，修 12 天静默停摆 ([2b4a52f](https://github.com/LuluDeer/AutoCodeFlow/commit/2b4a52f29fc37bdfb046feaa34b242cbe4281ff4))

## [1.10.0](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.9.1...v1.10.0) (2026-10-09)


### Features

* **cli,mcp,agent:** 互斥组三面同步补齐——CLI 命令组 + MCP 4 工具 + agent 闸门纳管 ([#41](https://github.com/LuluDeer/AutoCodeFlow/issues/41)) ([cbcd7aa](https://github.com/LuluDeer/AutoCodeFlow/commit/cbcd7aad0bac9b975dab022860112f9d26a1a77c))

## [1.9.1](https://github.com/LuluDeer/AutoCodeFlow/compare/v1.9.0...v1.9.1) (2026-10-09)


### Bug Fixes

* **acf-cli:** 收口无人值守语义（非交互假绿 / 示例 payload / Windows lint） ([8b75be9](https://github.com/LuluDeer/AutoCodeFlow/commit/8b75be97e4d9b2eb763285ccae53cfdb826fcfa6))
* **mcp-server:** 部署缺省不再落 daemon + 补齐 annotations/ADMIN 标注 ([b487ecf](https://github.com/LuluDeer/AutoCodeFlow/commit/b487ecfd8cc437a33926e42d76089a021a962e3d))
* **release:** 根治 release-please lockstep 失效——单一 root 条目 + extra-files 广播 ([#39](https://github.com/LuluDeer/AutoCodeFlow/issues/39)) ([3e5dd7d](https://github.com/LuluDeer/AutoCodeFlow/commit/3e5dd7d5829f874bce1cfeaf10a69216c9cfcd86))
