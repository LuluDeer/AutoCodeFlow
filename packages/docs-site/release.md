# 版本与发布流程

使用 SDK 时，先区分**源码声明的版本、注册表已发布的版本和本地安装的版本**。三者可能因发布时间、私有镜像同步或项目锁文件而不同。

## 版本矩阵

<!-- x-release-please-version -->
当前 lockstep 版本 **2.8.0**，四包版本号一致、同批发布：<!-- x-release-please-version -->

| 包 | 注册表 | 当前版本 | 版本元数据单一来源 |
|----|--------|---------|-------------------|
| `@autocodeflow/sdk` | npm（scoped 公开包） | **2.8.0**<!-- x-release-please-version --> | `packages/autocodeflow-node-sdk/package.json` |
| `autoflow-sdk` | PyPI | **2.8.0**<!-- x-release-please-version --> | `packages/autoflow-sdk/pyproject.toml`（+ `autoflow_sdk.__version__`） |
| `autocodeflow-mcp-server` | npm | **2.8.0**<!-- x-release-please-version --> | `packages/mcp-server/package.json` |
| `@autocodeflow/cli` | npm（scoped 公开包，原 `acf-cli`） | **2.8.0**<!-- x-release-please-version --> | `packages/acf-cli/package.json` |

上表对应仓库源码。CLI 的安装名为 `@autocodeflow/cli`，不要使用目录名 `acf-cli`。Python 任务辅助库 `autocodeflow-ai`、`autocodeflow-db`、`autocodeflow-http`、`autocodeflow-notify` 使用独立的版本线。

## 查询实际版本

在安装 SDK 的项目目录或已激活的虚拟环境里，按所用语言选择一组命令：

```bash
# Node.js：当前项目安装的版本 / 所配 npm 注册表的 latest 标签
npm ls @autocodeflow/sdk --depth=0
npm view @autocodeflow/sdk version

# Python：当前解释器安装的版本 / 所配 Python 包索引上的可用版本
python -m pip show autoflow-sdk
python -m pip index versions autoflow-sdk
```

如果走私有镜像，还可与公共注册表的 [npm 包](https://www.npmjs.com/package/@autocodeflow/sdk)或 [PyPI 包](https://pypi.org/project/autoflow-sdk/)对照。GitHub 将平台 `vX.Y.Z` 标为 **Pre-release**，把 **Latest** 留给桌面端自动更新；这个标记不表示 npm 或 PyPI 的发布状态。

## 发布管道

发布**只由 push tag `vX.Y.Z` 触发**
[.github/workflows/release.yml](https://github.com/LuluDeer/AutoCodeFlow/blob/main/.github/workflows/release.yml)：

1. **version-guard**：校验 tag 与各包 `package.json` / `pyproject.toml` /
   `__init__.py` 的 version 完全一致，不一致即 fail（无
   `workflow_dispatch`，杜绝手动误触发真发布）；
2. **publish-npm / publish-pypi** 并行发布，分别先执行 `npm publish --dry-run` 和 `python -m build`。两者使用 GitHub 的 `release` 环境；需在仓库设置中配置必需审核人，才能强制人工审批。

凭证：npm 侧使用 GitHub secret `NPM_TOKEN`（node 24）；PyPI 侧采用 **PyPI Trusted Publishing（OIDC，`id-token: write`，python 3.12）**，不再使用 `PYPI_API_TOKEN` secret。

## 标准发布步骤

1. 确认 [release-please 工作流](https://github.com/LuluDeer/AutoCodeFlow/blob/main/.github/workflows/release-please.yml)已配置 `RELEASE_PLEASE_TOKEN`。缺少它时工作流会停止，不会回退到默认 `GITHUB_TOKEN`，以免打出的标签无法触发包发布工作流。
2. 审阅 Release PR，核对四包清单、Python `__version__`、文档中的自动更新标记与目标版本一致。
3. 合并后确认 `vX.Y.Z` 标签已触发 `release.yml`。核对版本检查和环境审批状态，最后分别到 npm 与 PyPI 验证产物。仅看到 GitHub Release 不足以证明上传成功。

## 幂等与恢复

- 部分失败时，先核对各注册表是否已经接收对应版本。若失败任务尚未上传产物，修复环境问题后用 `gh run rerun <run-id> --failed` 只重跑失败任务，按环境要求重新审批。
- 已发布的包不能原地覆盖。如果需要修改已发布的内容，使用新版本和新标签。详细操作见[发版检查清单](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/release-checklist.md)。

## 桌面端独立发布

桌面端安装包（`apps/executor-desktop`）**不参与上面 SDK 的 lockstep**，独立发布：

- **独立 workflow**：`.github/workflows/release-desktop.yml`
- **独立 trigger**：push tag `desktop-vX.Y.Z`（区别于 SDK 的 `vX.Y.Z`）
- **守卫**：`desktop-version-guard` 校验 `desktop-v<ver>` 里的 `<ver>` 与
  `apps/executor-desktop/package.json` 的 `version` 一致
- 三平台出包并上传到 `desktop-v<ver>` 命名的 GitHub Release（electron-updater
  通过 `latest*.yml` 的 version 决定可更新性，不依赖 tag 名形态）

## 本地演练（不真发布）

在仓库根目录运行。Node.js 包需先安装开发依赖；Python 建议使用虚拟环境。每组命令在子 shell 内切换目录，不会影响下一组。

```bash
(cd packages/autocodeflow-node-sdk && npm run build && npm publish --access public --dry-run)
(cd packages/autoflow-sdk && python -m pip install build && python -m build --wheel)
```

## 本文档站的构建与发布

文档站是独立的 VitePress 项目（`private: true`，不发布至 npm）。其包清单版本与 SDK 版本无关；页面中的 SDK 版本由 `release-please` 维护。

- **站点**：[GitHub Pages](https://luludeer.github.io/AutoCodeFlow/)，`base: '/AutoCodeFlow/'`。
- **部署**：`.github/workflows/docs-site-deploy.yml`——仅 main push /
  workflow_dispatch 触发（develop push 不部署），官方三件套
  configure-pages / upload-pages-artifact / deploy-pages，前置跑
  文档站同步校验（`sync-check`，源头文档漂移时拦截部署）。
- **CI 验证**：ci.yml `docs-site-build` 在 push/PR 时跑
  sync-check + build（死链会 fail build）。

```bash
cd packages/docs-site
npm ci             # 使用独立锁文件
npm test           # 同步校验与自检
npm run build      # 产物 .vitepress/dist/（已 gitignore）
npm run preview    # 本地预览构建产物
```
