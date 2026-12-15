# 桌面安装包瘦身任务书（首装最小化 + 运行时按需下载）

> **受众**：桌面打包 / 执行器运行时实现 agent、复核 agent。
> **状态**：草稿 · **最后核对**：2026-12-15
> 回答「首装体积到底能压到多少、压在哪、按需下载怎么不把离线用户坑死」；不覆盖 Electron 大版本升级、签名与公证、自动更新清单链路。

## 0. 命题与边界

来源：[ROADMAP](../ROADMAP.md) P1 唯一未做项——「**安装包瘦身（未做）**：桌面安装包按需下载 runtime；首装体积目标 ≤100MB」（`docs/ROADMAP.md:178`）。既有相关材料：[桌面运行时自包含改造](../design/desktop-self-contained-runtime/DESIGN.md)（其 R7 已写「release 体积红线需重新评估」）、[python 多版本 CONTRACT](../design/python-task-upload-and-multiversion/CONTRACT.md)、[离线预填手册](../design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md)、[ADR-005](../adr/adr-005-bundle-same-commit.md)。

命题拆成两条可独立证伪的子命题：

| 子命题 | 结论 | 证据位置 |
| --- | --- | --- |
| P-1「首装 ≤100MB 可达」 | **被实测证伪**（macOS arm64） | 把自有资源**全部删掉**后 dmg 仍 127MB（§2.4）；Electron Framework 未压缩 251MB（§2.3） |
| P-2「移出 playwright + uv 能把发布态 dmg 从 ~230MB 压到 ~131MB」 | 支持（实测 + 压缩比推算） | §2.4 / §2.5 |

范围内：`extraResources` 内容决策、按需下载器、能力上报与降级语义、体积闸与守卫改法。
范围外：Electron 版本与架构（x64/arm64 双包）、签名与公证、`latest*.yml` 自动更新链路、executor-python 容器镜像、uv 下载的**解释器**池本身（那是 OFFLINE-PROVISIONING 的范畴）。

## 1. 现状与契约（代码锚点）

`apps/executor-desktop/electron-builder.yml:16-61` 的 `extraResources` 共 5 条，落点与读取方三方对齐（改一处必须同步另两处，守卫见 §1.2）：

| 资源 | 打包落点 | 运行时读取方 | 缺失时的行为 |
| --- | --- | --- | --- |
| `resources/executor-node/` | `<resourcesPath>/executor-node/` | `src/main/executor-process.ts` spawn 执行器子进程；`index.js` 首行就是 `require('./sourcemap-register.js')` | **fail-closed**：执行器内核缺失，客户端接不到任何任务 |
| `resources/uv/` | `<resourcesPath>/uv/` | `src/main/uv-paths.ts:46` `resolveBundledUvPath` → 子进程 env `UV_BIN`；`apps/executor-node/src/interpreters.ts:189` `resolveUvBin` 的**第 3 顺位** | **能力降级**：声明 `runtimeVersion` 的 Python 任务不可用，不声明版本的存量任务根本不碰 uv；发布侧被 `ACF_UV_REQUIRED=1` 升级为硬失败（`apps/executor-desktop/scripts/bundle-executor.sh:53`） |
| `resources/agent-worker/` | `<resourcesPath>/agent-worker/` | `src/main/index.ts:733-734` → `resolveAgentWorkerEntry` / `buildAgentWorkerSpawnEnv`（`agent-worker-paths.ts:30/57`）→ `process.execPath` + `ELECTRON_RUN_AS_NODE=1` spawn | **fail-closed**：Agent 托管子进程起不来，Agent / SOP 指派全部不可执行 |
| `resources/playwright/` | `<resourcesPath>/playwright/`，worker 经 `PLAYWRIGHT_BROWSERS_PATH` 使用 | `agent-worker-paths.ts:42` `resolveAgentBrowsersPath` → spawn env；worker 内 `src/main/agent/browser.ts:124` `probePlaywright` | **能力降级 + 单条指派 fail-closed**：能力上报不含 `browser`；SOP 若声明 `capabilities: [browser]`，`src/main/agent/agent-host.ts:1127` 直接回报 `permission_denied` 且不进 LLM/GUI 循环 |
| `assets/tray-*.png` | `<resourcesPath>/assets/` | 托盘图标 | 无图标，不影响功能 |

### 1.1 决定性细节（按需下载必须处理的三个事实）

1. **worker 的 spawn env 只算一次**：`src/main/index.ts:733-734` 在构造 `AgentWorkerProcess` 时就定下 `entryPath` / `spawnEnv`（`agent-worker-process.ts:86-88`）。下载完浏览器后**不会自动生效**，必须重算 env 并重启 worker（`shutdownWhenIdle` 已存在，`agent-worker-process.ts:321`）。
2. **`probePlaywright` 有模块级缓存且无重置出口**：`browser.ts:96` `playwrightCache` 缓存首次判定结果，除传入 `deps` 的替身路径外无法失效。按需下载接入时必须新增 `resetPlaywrightProbe()`（或改由 worker 重启兜底），否则用户下载完成仍报「本机无浏览器自动化能力」。
3. **playwright revision 是 bundle 内 `browsers.json` 派生的**：`apps/executor-desktop/scripts/bundle-agent-worker.cjs:143-148` 先断言 `playwright` 与 `playwright-core` 版本相同，再用**同版本 CLI** 下载——跨版本下载会得到不同 `chromium-<rev>` 目录名，运行时 `Executable doesn't exist`。按需下载器必须复用同一对齐纪律。

### 1.2 现有守卫（改动会碰到哪几条闸）

| 守卫 | 判据 | 本任务会碰到吗 |
| --- | --- | --- |
| `scripts/check-desktop-bundle-drift.mjs` | ① 语义：bundle **输入源码**摘要 vs 清单；② 字节：CI 里重打产物 sha256 vs 清单（`ci.yml:2789-2826`） | **不碰**——只对 `index.js` 判字节，不覆盖 `.map`；只有改 `bundle-executor.sh` 的 `--source-map` 或 `bundle-agent-worker.cjs` 的 `sourcemap: true` 才需要同 commit 回填清单（ADR-005） |
| `scripts/check-desktop-agent-packaging.mjs:198-277` | 配置面**逐字串**断言：`from: resources/playwright/`、`'playwright'`（agent-worker-paths.ts）、`ACF_BUNDLE_PLAYWRIGHT: '1'`、`ACF_PLAYWRIGHT_REQUIRED: '1'`、`chromium-headless-shell`、`.gitignore` 两条 | **必碰**：任何「把 playwright 移出 extraResources」的改动都会让这张锚点表变红，必须同 commit 更新锚点（含 `--selftest` 反例⑨） |
| `release-desktop.yml:156-179` | 出包前 staged 校验：`resources/agent-worker/dist/index.js`、`browsers.json`、`resources/playwright/chromium_headless_shell-*` 必须存在 | **必碰**：最后一个断言直接禁止「Apple 无浏览器出包」 |
| `release-desktop.yml:181-249` | **解包已生成安装产物**再断言 `resources/uv/uv` 在里面（windows 走 NSIS 嵌套 7z、mac 挂 dmg、linux `--appimage-extract`） | 若 uv 改按需，这条要改成断言「包内**不含** uv 且下载清单可达」 |
| `ACF_UV_REQUIRED` / `ACF_PLAYWRIGHT_REQUIRED` | 把「没打进」从 WARN 升级为 `exit 1`（`bundle-executor.sh:53-63`、`bundle-agent-worker.cjs:119-132`） | **语义要重写**：改为「没打进 ⇒ 必须能按需下载」的双闸，而不是简单删除 |
| 体积闸 | **当前不存在**（`ci.yml` / `release-desktop.yml` 里没有任何安装包体积判据） | 需要新增（§4 T4） |

## 2. 实测体积（证据，2026-12-15 本机）

环境：macOS 27.2.0 / arm64、electron-builder 26.18.0、electron 45.3.2、playwright 1.65.1（`chromium_headless_shell-1255`）。

### 2.1 构建开关的来源（不是本机默认）

`.github/workflows/release-desktop.yml:134-154` 在 `Build installer` 步骤显式开启：`ACF_BUNDLE_UV=1` + `ACF_UV_REQUIRED=1` + `ACF_UV_VERSION=0.13.4` + `ACF_BUNDLE_PLAYWRIGHT=1` + `ACF_PLAYWRIGHT_REQUIRED=1`。**本地默认两个都不开**，所以本机 `resources/uv`、`resources/playwright` 不存在（`electron-builder` 只打印 `file source doesn't exist` 后静默跳过，见 §2.3 日志）。

### 2.2 源目录（`du -sk` + `find -type f | wc -l`）

| 目录 | 体积 | 文件数 | 构成 |
| --- | --- | --- | --- |
| `resources/executor-node/` | 9.0 MB | 4 | `index.js` 4.67 MB、`index.js.map` 4.29 MB、`sourcemap-register.js` 0.04 MB、`index.js.sha256` 75 B |
| `resources/agent-worker/` | 18.9 MB | 4 | `dist/index.js` 7.48 MB、`dist/index.js.map` 11.39 MB、`browsers.json` 1.1 KB、`package.json` 876 B |
| `resources/uv/` | 本地缺失 | 0 | 发布态 1 个文件（见 §2.5） |
| `resources/playwright/` | 本地缺失 | 0 | 发布态 22 个文件（见 §2.5） |
| `assets/tray-*.png` | 4.9 KB | 3 | 1674 / 1654 / 1589 B |

**第一处可白拿的浪费**：两份 bundle 的 `.map` 合计 **15.68 MB**，占源目录总量（27.9 MB）的 56%，其中 `agent-worker` 的 map 比它自己的 JS 还大（11.39 vs 7.48）。

### 2.3 真实产物（本机实测，未开 `ACF_BUNDLE_*`）

命令（产物全部写 `/tmp`，仓库零改动）：

```bash
cd apps/executor-desktop
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --mac --dir --config.directories.output=/tmp/acf-dist-dir
CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder \
  --mac dmg --arm64 --config.directories.output=/tmp/acf-dist-dmg --publish never
```

| 产物 | 体积 | 说明 |
| --- | --- | --- |
| `.app`（`--dir`） | **294 MB** | 安装后占盘 |
| `.dmg` | **123.1 MB** | 用户下载的安装包（electron-builder 26.18.0，未签名） |

`.app` 的内部拆解（`du -sh`）：

| 部分 | 体积 | 归属 |
| --- | --- | --- |
| `Contents/Frameworks/Electron Framework.framework` | 251 MB | Electron 自带（其内 `Versions/A/Electron Framework` 单文件 198 MB、`Resources` 34 MB、`Libraries` 18 MB） |
| `Contents/Resources/agent-worker` | 20 MB | 自有 |
| `Contents/Resources/executor-node` | 10 MB | 自有 |
| `Contents/Resources/app.asar` | 5.6 MB（5824039 B） | 自有（main + preload + renderer） |
| `Contents/Resources/LICENSES.chromium.html` | 5.3 MB | Electron 许可文件，**不可删** |
| `Contents/Resources/icon.icns` + `assets/` | 0.59 MB | 自有 |

### 2.4 增量压缩成本（hdiutil 探针，同内容 + 单项增删）

为了拿到「加/减一项到底让 dmg 变多少」，用同内容的 `.app` 副本做 `hdiutil create -format UDZO -fs HFS+` 探针（不改仓库、不动 electron-builder 配置）：

| 探针 | dmg | 相对 base | 结论 |
| --- | --- | --- | --- |
| base（现有 `.app`，含两份 map） | 134 MB | — | 探针口径基线 |
| − 两份 `.map` | 130 MB | **−4 MB** | 15.68 MB 文本源映射压成 −4 MB |
| − 全部自有资源（`agent-worker` + `executor-node` 整个删掉） | **127 MB** | −7 MB | **自有 payload 全程只值 7 MB**；Electron 内核 ~127 MB 是硬地板 |
| − map + playwright（`chromium_headless_shell-1255` + `ffmpeg-1013`） | 232 MB | +98 MB | 浏览器是唯一量级项 |
| 上者 + uv 0.13.4 二进制 | 246 MB | +112 MB | uv 增量 14 MB |

### 2.5 发布态推算口径

- 压缩比校正：同内容下 electron-builder dmg / hdiutil 探针 = 123.1 / 134 = **0.92**。
- **发布态 macOS arm64 dmg ≈ 123.1 + 98 × 0.92 + 14 × 0.92 ≈ 226 MB**（区间 220–235）。**未实测**：本机没有 `resources/playwright` / `resources/uv`，跑 `ACF_BUNDLE_*=1` 需要联网下载 209 MB 并写入仓库资源目录，超出本任务「只写一份文档」的授权。
- playwright 发布态体积（`playwright install chromium-headless-shell` 的真实目标，用 `cli.js install --dry-run` 确认）：`chromium_headless_shell-1255` **206.1 MB / 18 文件** + `ffmpeg-1013` **2.9 MB / 4 文件** = **209 MB / 22 文件**。（同机 `chromium-1255` 全量为 376.9 MB / 345 文件，未进包。）
- uv 0.13.4：macOS arm64 二进制 **26.6 MB**（归档 14.3 MB，实测下载）；Windows `uv.exe` **56.3 MB**（取自 `release-desktop.yml:203` 的 CI 日志 `staged uv: 59046912 bytes`，本机未复测）。
- Windows 侧 **未实测**（本机无 wine，出不了 NSIS）。NSIS 用 LZMA 固实压缩、通常优于 dmg，故「≤100MB」**有可能只在 Windows 达成**——这需要一条 CI 打印 `.exe` 字节数的步骤来定论（§4 T4）。

## 3. 三条可选路径

### 3.1 汇总

| 路径 | 内容 | 首装（macOS dmg） | 相对现状 | 用户可感知代价 |
| --- | --- | --- | --- | --- |
| A | 只砍 `.map` + 收紧 Electron locale | ~119 MB | −7 MB | 无（仅堆栈少映射行号） |
| **B（推荐主体）** | A + playwright 移出首装、首次用到浏览器时按需下载 | **~131 MB** | **−95 MB（−42%）** | 首次浏览器任务多一次下载（~96 MB） |
| C | B + uv 移出首装、同样按需下载 | ~118 MB | −108 MB | 首次声明 `runtimeVersion` 的 Python 任务多一次下载（mac 14 MB / win 15 MB） |

**推荐：分批走 B，C 作为独立批次按发布节奏决定；A 作为 B 的第一刀必做。** 理由：浏览器是唯一量级项（98 MB，占发布态 dmg 的 43%），且它的缺失在现有代码里**已经是「能力降级 + 单条指派 fail-closed」的成熟语义**（`agent-host.ts:1127`），不需要新造失败语义；uv 的缺失在发布侧被定义为「残包」（`bundle-executor.sh:56-59`），改按需要先重写这条语义与 `ACF_UV_REQUIRED` 闸，风险显著更高、收益只有 14 MB。

### 3.2 路径 A（零风险第一刀）

- **省多少**：dmg −4 MB（实测），安装后 −15.7 MB；另可收紧 `electronLanguages`（当前 55 个 locale × `locale.pak` 共 8.7 MB，只留 `en`/`zh_CN`/`zh_TW` 约省 8.3 MB 原始）→ dmg 再 −2 MB 量级。
- **改哪些文件**：`apps/executor-desktop/electron-builder.yml`（两条 `extraResources` 的 `filter` 加 `!**/*.map`）；可选 `electronLanguages: [en, zh_CN, zh_TW]`。
- **前置验证（必做）**：`executor-node/index.js` 第 1 行是 `require('./sourcemap-register.js')`，两份 bundle 末尾都有 `//# sourceMappingURL=index.js.map`。缺 map 时 V8 只在**解析堆栈**时提示，理论上不致命——但必须以真机实测证伪：删 map 后抛一个未捕获错误，确认进程行为（退出码、日志）与有 map 时一致。**这是 T1 的唯一验收硬点。**
- **失败/离线时用户看到什么**：无变化（不发网络请求）。
- **回滚**：改回 filter 一行，无需数据迁移。
- **新守卫**：体积闸（T4）先以「记录 + 不阻塞」形态上线，跑几轮拿到基线后转硬闸。

### 3.3 路径 B（推荐，playwright 按需）

- **省多少**：dmg −95 MB（98 × 0.92），发布态 ~226 MB → **~131 MB**。
- **改哪些文件**：
  1. `electron-builder.yml`：移除 `from: resources/playwright/` 条目（或保留但只带一个 `manifest.json`）。
  2. 新增 新增 runtime 下载器（计划落在 `src/main/`，文件名 runtime-downloader） + `.selftest.ts`：`fetch` 流式下载 → sha256 校验 → 写临时文件 → `fs.rename` 原子落盘；落点 `<userData>/runtime/playwright/<revision>/`（与 `uv-paths.ts:75` 选用 userData 的理由一致：安装目录在 Windows 上不可写、升级不丢）。
  3. `src/main/agent-worker-paths.ts`：`resolveAgentBrowsersPath` 增加「随包目录 → userData 目录」两段候选（现只有 `<resourcesPath>/playwright`）。
  4. `src/main/index.ts:733-734`：把 `spawnEnv` 改为函数式，下载成功后重算并重启 worker。
  5. `src/main/agent/browser.ts`：新增 `resetPlaywrightProbe()`（清 `playwrightCache`）。
  6. `scripts/check-desktop-agent-packaging.mjs`：锚点表与 `--selftest` 反例⑨同步改（否则 CI 必红）。
  7. `release-desktop.yml`：`ACF_BUNDLE_PLAYWRIGHT` 默认关；`ACF_PLAYWRIGHT_REQUIRED` 语义改为「包内**不含**浏览器 + 下载清单与期望 sha256 必须在包内」（双闸，不是删除）。
  8. `apps/executor-desktop/scripts/bundle-agent-worker.cjs`：额外产出一份 `runtime-manifest.json`（`playwright-core` 版本、`chromium_headless_shell` revision、`chromium_headless_shell-1255.zip` 的 sha256 与大小），供下载器校验。
- **失败/离线三态（必须逐一写清 UI 文案）**：
  - 成功：下载→校验→重启 worker→能力上报出现 `browser`；SOP 正常执行。
  - 失败（网络/磁盘/校验不符）：**保持旧能力集**，指派回报 `permission_denied` 且 `stopMessage` 含具体原因（`agent-host.ts:1136` 已有字段），**不得**回退成「浏览器能打开但崩溃」。
  - 离线：不重试风暴（指数退避 + 上限），日志与诊断面明确给出「离线：请用 `ACF_PLAYWRIGHT_SOURCE` 预置或改用无浏览器 SOP」。注意这与 [OFFLINE-PROVISIONING](../design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md) 的口径要统一（离线场景的既有答案是「离线预填」）。
- **回滚**：`ACF_BUNDLE_PLAYWRIGHT=1` 重新出包即回到旧形态（代码里两段候选共存，不需要回退代码）；下载器失败不应阻断启动。
- **新守卫**：① 首装体积上限闸（§4 T4）；② 「包内不得出现 `playwright/` 目录」断言（把 `release-desktop.yml:177` 的 `ls -d chromium_headless_shell-*` 反转为 `! ls -d`）；③ `runtime-manifest.json` 的 revision 与 `browsers.json` 一致性闸（防止发出去的清单指向错 revision）。

### 3.4 路径 C（uv 按需，独立批次）

- **省多少**：dmg −13~14 MB（实测 14 MB）。
- **改哪些文件**：`src/main/uv-paths.ts:46` `resolveBundledUvPath` 增加 userData 候选；`bundle-executor.sh` 去掉 `ACF_BUNDLE_UV` 默认路径、改产出 sha256 清单；`interpreters.ts:140` `bundledUvCandidates` 同步（否则子进程那条顺位永远落空）；`release-desktop.yml:181-249` 的解包断言改成反向断言。
- **为什么不与 B 合并**：uv 缺失当前被定义为「残包」（`bundle-executor.sh:53-63` 注释：全新设备只上报 `runtimes: shell,node`，所有声明版本的 Python 任务不可用），改按需等于**重定义发布承诺**，需要产品拍板（§6 D-1）。
- **失败/离线**：同 B 的三态，但失败面更大——**不声明版本的存量任务本来完全不碰 uv**，所以按需化不会伤它们；声明版本的必须给出和 [OFFLINE-PROVISIONING](../design/python-task-upload-and-multiversion/OFFLINE-PROVISIONING.md) 一致的指引。
- **回滚**：`ACF_BUNDLE_UV=1` 出包即回旧形态。

## 4. 切片（一个切片一个子 agent，文件边界写死）

| 切片 | 目标（用户可验收路径） | 拥有文件 | 不碰 |
| --- | --- | --- | --- |
| **T1** 零风险减重 + 体积基线 | 出包后 dmg/安装体积下降且堆栈行为不变 | `electron-builder.yml`、新增体积守卫脚本（`scripts/` 下，文件名计划为 check-desktop-installer-size，含 `--selftest`）、`release-desktop.yml`（新增一步打印体积） | `src/**`、bundle 脚本、清单文件 |
| **T2** 下载器内核 | 给定 URL + 期望 sha256，能下载/校验/原子落盘/失败清理，三态有单测 | 新增 `src/main/runtime-downloader.ts` + `.selftest.ts`、`package.json` 的 `test:main` 链追加 | 任何调用点、`agent-worker-paths.ts` |
| **T3** playwright 按需接线 | 无浏览器首装 → 能力上报如实无 `browser` → 触发下载 → worker 重启 → 能力出现 | `agent-worker-paths.ts`、`index.ts:733`、`agent/browser.ts`、`bundle-agent-worker.cjs`（清单产出）、`electron-builder.yml`（playwright 条目）、`scripts/check-desktop-agent-packaging.mjs`、`release-desktop.yml`（19x 与 177 行两条闸） | `executor-node/**`、`interpreters.ts`、uv 相关 |
| **T4** 体积红线闸 + 目标收口 | CI 对三平台安装包体积有硬上限；ROADMAP/文档口径更新 | 新增体积闸、`ci.yml`/`release-desktop.yml` 接线、`docs/ROADMAP.md`、`docs/README.md` 索引行 | 打包配置本身 |
| T5（可选）uv 按需 | 同 T3，作用于 Python runtime | `uv-paths.ts`、`interpreters.ts:140`、`bundle-executor.sh`、`release-desktop.yml:181-249` | playwright 链路 |

依赖：T2 → T3 → T4；T1 与 T2 可并行；T5 需 §6 D-1 拍板后启动。

## 5. 验收判据

1. **首装体积（分级，按 §2 实测口径）**
   - 硬闸：macOS arm64 `.dmg` ≤ 140 MB、安装后 `.app` ≤ 190 MB（B 完成后实测基线 ~131 MB / ~180 MB，留 7% 余量）。
   - 目标重述：`docs/ROADMAP.md:178` 的「≤100MB」按 §0 被证伪，改为分平台承诺（见 §6 D-1），Windows 侧先由 CI 打印字节数再定阈值。
   - 闸的形态：解包/读产物真实字节（复用 `release-desktop.yml:181-249` 的解包手法），**不采信源目录 `du`**。
2. **按需下载三态**：成功（能力从无到有、下载后续跑成功、sha256 命中）；失败（能力保持「无」，指派 `permission_denied` + 可诊断 `stopMessage`，无半成品目录残留）；离线（不重试风暴、明确指引、不影响其它能力）。
3. **sha256 校验**：校验失败必须删除临时文件且**不**覆盖既有可用版本；清单缺 sha256 视为配置错误（fail-closed，不允许「跳过校验」的分支）。
4. **版本对齐**：下载的 `chromium_headless_shell-<rev>` 必须等于 bundle 内 `playwright-core/browsers.json` 的 revision；CI 断言 `runtime-manifest.json` 的 revision 与 `browsers.json` 一致；跨版本不一致时出包即红。
5. **不破坏既有面**：
   - `npm run test:main`（含 `agent-worker-process.selftest` 真 bundle 冒烟、`agent-worker-paths.selftest`、`browser.selftest` 注入式探活）全绿；
   - `node scripts/check-desktop-agent-packaging.mjs --selftest` 与 `check-desktop-bundle-drift.mjs --selftest` 全绿（锚点表与反例同步更新后）；
   - `desktop-e2e.yml` 三例与 `e2e/offline-journey.spec.js` 不回归（注意：e2e 只构建 main + renderer、不 spawn worker，因此**不能**用它替代 T3 的浏览器路径验收——那一级必须真机手测或新增真产物用例）。
6. **分级汇报纪律**：T1/T2 到单测级即可；T3 的「下载→能力出现→SOP 跑通」必须到**真机 + 真产物**级，不得用注入替身冒充。

## 6. 风险与未决

1. **D-1（需拍板）**：ROADMAP 的「≤100MB」是否改为分平台承诺。推荐：macOS dmg ≤ 140 MB / Windows `.exe` 待 CI 实测后定（NSIS LZMA 可能本就 ≤100 MB）/ 安装后 ≤ 190 MB。**不改目标就会永远无法关账**——实测显示 Electron 内核本身 ~127 MB。
2. **D-2（需拍板）**：按需下载的触发时机。候选：(a) 用户显式点「安装浏览器能力」；(b) 收到声明 `browser` 的 SOP 时自动下载（可能拖长首条指派时长）；(c) 安装完成后后台静默预热。推荐 (a)+(b)：显式入口保底，指派路径给一次性提示而非阻塞下载。
3. **R-1**：`probePlaywright` 的缓存与 worker spawn env 都是「一次定型」（§1.1），实现若漏掉 `resetPlaywrightProbe`/worker 重启，症状是「下载成功但仍报不可用」——必须有一个反证用例（清缓存前后判定翻转）。
4. **R-2**：下载源可用性。当前唯一来源是 `cdn.playwright.dev`（`install --dry-run` 实测回退链为 `playwright.download.prss.microsoft.com`）。国内网络需镜像配置项，否则「按需下载」在国内=「永远失败」。需与既有 `UV_PYTHON_INSTALL_MIRROR`/`PYPI_REGISTRY_URL` 一致地提供镜像开关。
5. **R-3**：`ACF_*_REQUIRED` 的语义重写是本次最容易做成「静默放行」的地方——历史上 desktop-v1.5.1 正是「开关关掉 + WARN + exit 0」产出了残包。任何放宽都必须配一条 CI 反向断言。
6. **R-4**：`.map` 出包后，线上崩溃堆栈只剩 bundle 行号。若支持团队依赖源映射排查，需要把 map 作为**独立 artifacts** 上传 CI（不占安装包），否则等于把排障能力换成 4 MB。
7. **R-5**：Windows uv.exe 56.3 MB 只有 CI 日志一手证据（本机未复测），若实际更小，C 路径收益还要打折。
8. **R-6**：本次只实测了 macOS arm64。x64、Windows、Linux 的压缩比与 Electron 体积不同，三平台的体积闸阈值必须分别实测校准，不要照搬 131 MB。
