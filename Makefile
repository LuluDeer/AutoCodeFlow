.PHONY: help dev install infra-up infra-down build start stop restart clean test lint typecheck sem-index sem-sync sem ref check ui-audit ui-audit-selftest ui-audit-diff db-migrate db-seed logs status \
        demo demo-down demo-reset demo-desktop demo-desktop-agent demo-desktop-diagnose demo-headless-agent demo-ops-agent \
        deploy deploy-source deploy-dry-run doctor selftest-deploy

# ── AutoFlow 开发命令入口 ──────────────────────────────────────
# 所有命令均可通过 make <target> 调用

# E-28（DEEP_REVIEW 0ef3bbe）：docker-compose v1 独立二进制 2023 年起 EOL，现代
# Docker 只带 `docker compose` v2 插件。make 解析期探测一次：优先 v2，回退 v1 独立
# 二进制。所有 compose 调用统一走 $(DC)，不再硬编码 v1 命令。
DC := $(shell docker compose version >/dev/null 2>&1 && echo "docker compose" || echo "docker-compose")

help: ## 显示所有可用命令
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-20s\033[0m %s\n", $$1, $$2}'

# ── 开发环境 ──────────────────────────────────────────────────
dev: ## 启动完整开发环境（infra 容器 + 全部应用服务；等价 ./dev.sh start）
	@echo "==> 启动基础设施（Postgres + Redis）..."
	$(DC) -f infra/docker-compose.yml up -d
	# 就绪判据必须是 pg_isready 轮询，不能是固定 sleep：postgres:16-alpine 首次
	# initdb 常需 3~8s，清卷后的 `make dev` 会在 `sleep 5` 后撞
	# ECONNREFUSED（migration:run 直接失败），且表现为"时好时坏的首跑"。
	# deploy.sh:798 早就有同源实现（含"必须显式 -h 127.0.0.1"的教训），此处对齐。
	@echo "==> 等待基础设施就绪（pg_isready，最多 60s）..."
	@for i in $$(seq 1 60); do \
	  $(DC) -f infra/docker-compose.yml exec -T postgres \
	    pg_isready -U $${POSTGRES_USER:-autoflow} >/dev/null 2>&1 && break; \
	  sleep 1; \
	done
	@echo "==> 校验依赖已安装（缺失请先跑 make install）..."
	@for d in apps/admin-api apps/admin-web apps/executor-node; do \
	  if [ ! -d "$$d/node_modules" ]; then \
	    echo "!! $$d/node_modules 缺失：请先执行 make install 再 make dev" >&2; exit 1; \
	  fi; \
	done
	@if [ ! -d apps/executor-python/.venv ]; then \
	  echo "!! apps/executor-python/.venv 缺失：请先执行 make install 再 make dev" >&2; exit 1; \
	fi
	@echo "==> 依赖就绪。"
	@echo "==> 运行数据库迁移..."
	cd apps/admin-api && npm run migration:run
	@echo "==> 启动所有开发服务..."
	@echo "  admin-api:       http://localhost:3105"
	@echo "  admin-web:       http://localhost:5176"
	@echo "  executor-python: http://localhost:8001"
	@echo "  executor-node:   http://localhost:8002"
	@echo "  API Docs:        http://localhost:3105/api/docs"
	# 四个后台服务 + 监督必须在**同一个 shell** 里：make 每个 recipe 行都是独立
	# /bin/sh，旧写法里的裸 `@wait` 在那个 shell 里没有子进程可等，立即返回 0
	# ⇒ `make dev` / `./dev.sh start` 恒成功（服务全挂也是 0），且子进程被
	# 孤儿化、Ctrl-C 只杀 make（端口残留）。
	# 监工已收口到 scripts/dev-supervisor.sh：bash 3.2 兼容的 `kill -0` 轮询 +
	# trap 清理，服务各自独立进程组（整组回收孙进程）。旧实现依赖 bash 4.3+
	# 的作业等待特性，stock macOS /bin/bash 3.2.57 在解析期即报错，四个服务
	# 一个都起不来（2026-12-03 实测）；细节见 scripts/dev-supervisor.sh 头注。
	@bash scripts/dev-supervisor.sh \
	  "admin-api|apps/admin-api|exec npm run start:dev" \
	  "admin-web|apps/admin-web|exec npm run dev" \
	  "executor-python|apps/executor-python|exec .venv/bin/uvicorn main:app --host 0.0.0.0 --port 8001 --reload" \
	  "executor-node|apps/executor-node|exec npm run dev"

install: ## 安装所有项目依赖
	cd apps/admin-api && npm install
	cd apps/admin-web && npm install
	# O-6: 同 dev target——uv 优先，回退 venv+pip
	cd apps/executor-python && \
	  if command -v uv >/dev/null 2>&1; then \
	    ([ -d .venv ] || uv venv .venv) && uv pip install -r requirements.txt; \
	  else \
	    ([ -d .venv ] || python3 -m venv .venv) && .venv/bin/pip install -r requirements.txt; \
	  fi
	cd apps/executor-node && npm install
	@echo "==> 所有依赖安装完成"

# ── 基础设施 ──────────────────────────────────────────────────
infra-up: ## 仅启动基础设施（Postgres + Redis）
	$(DC) -f infra/docker-compose.yml up -d
	@echo "==> 基础设施已启动"
	@echo "  Postgres: localhost:5432"
	@echo "  Redis:    localhost:6379"

infra-down: ## 停止基础设施
	$(DC) -f infra/docker-compose.yml down
	@echo "==> 基础设施已停止"

# ── 构建与部署 ──────────────────────────────────────────────
build: ## 构建所有 Docker 镜像
	$(DC) build
	@echo "==> 镜像构建完成"

start: ## 启动完整服务（生产模式）
	$(DC) up -d
	@echo "==> 服务已启动"

stop: ## 停止所有服务
	$(DC) down
	@echo "==> 服务已停止"

restart: stop start ## 重启所有服务

# ── 代码质量 ──────────────────────────────────────────────────
# ARCH-20: 委托给根 package.json 的统一入口（npm run test:unit / typecheck:all /
# lint:all），避免两处命令清单漂移 —— Makefile 仅保留少数高频便捷目标。
test: ## 运行所有测试（等价 npm run test:unit，覆盖全部子项目）
	npm run test:unit

lint: ## 运行代码检查（等价 npm run lint:all）
	npm run lint:all

typecheck: ## 运行 TypeScript 类型检查（等价 npm run typecheck:all）
	npm run typecheck:all

sem-index: ## 重建中文语义索引（增量；需 LM Studio server：lms server start）
	python3 scripts/sem-search.py build

sem-sync: ## 先同步 codegraph 索引，再增量重建语义索引（刚改完代码后用）
	codegraph sync
	python3 scripts/sem-search.py build

sem: ## 中文需求语义检索，用法：make sem Q="任务超时怎么重试" EN="retry backoff"
	@test -n "$(Q)" || (echo '用法: make sem Q="中文需求" [EN="english keywords"]'; exit 1)
	python3 scripts/sem-search.py "$(Q)" $(if $(EN),--en "$(EN)",) -k $(or $(K),8)

ref: ## 参考库跨库检索（代号 R1..R5），用法：make ref Q="..." [EN="..."] [ONLY=R1,R4]
	@test -n "$(Q)" || (echo '用法: make ref Q="中文需求" [EN="english keywords"] [ONLY=R1,R4]'; exit 1)
	python3 /Users/zou/project/opensource/tools/refsearch.py "$(Q)" $(if $(EN),--en "$(EN)",) $(if $(ONLY),--only "$(ONLY)",) -k $(or $(K),10)

check: ## 改动后的验收门：sync + 受影响包 typecheck + 改动文件 lint + 相邻测试
	@node scripts/check.mjs $(if $(FILES),--files "$(FILES)",) $(if $(NO_SYNC),--no-sync,)

ui-audit-selftest: ## 跑统一前端几何/遮挡/排版探针的真 Chromium 正负样本自检（25/25）
	@node scripts/ui-audit/probe.selftest.mjs

ui-audit: ## 跨 admin-web / executor-desktop 真浏览器布局/排版/层级/遮挡扫描（产红框叠层图 + 报告）
	@node scripts/ui-audit/run-ui-audit.mjs --grid $(if $(TARGET),--target "$(TARGET)",) $(if $(PAGES),--pages "$(PAGES)",) $(if $(MODES),--modes "$(MODES)",) $(if $(LOCALE),--locale "$(LOCALE)",) $(if $(DATA),--data "$(DATA)",) $(if $(INTERACTIONS),--interactions,) $(if $(EXTENDED),--extended,) $(if $(NARROW),--narrow,) $(if $(SCROLL_SWEEP),--scroll-sweep,) $(if $(OUT),--out "$(OUT)",) $(if $(FAIL_ON),--fail-on "$(FAIL_ON)",)

ui-audit-diff: ## 对比两份 ui-audit 报告（按 target/page/kind 做差集），用法：make ui-audit-diff BASE=<旧 json> [CUR=<新 json>]
	@test -n "$(BASE)" || (echo '用法: make ui-audit-diff BASE=<baseline audit-report.json> [CUR=<current audit-report.json>]'; exit 1)
	@node scripts/ui-audit/compare-audits.mjs "$(BASE)" "$(or $(CUR),artifacts/verification/ui-audit/audit-report.json)"

i18n-units: ## 重新生成 admin-web i18n 单元清单（units.generated.ts）
	cd apps/admin-web && npm run i18n:units

check-i18n-units: ## 校验 units.generated.ts 与 bundle 文件系统无漂移（不一致 exit 1）
	cd apps/admin-web && npm run check:i18n:units

# ── 数据库 ────────────────────────────────────────────────────
db-migrate: ## 运行数据库迁移
	cd apps/admin-api && npm run migration:run
	@echo "==> 数据库迁移完成"

db-migrate-revert: ## 回滚最后一次迁移
	cd apps/admin-api && npm run migration:revert

demo: ## 一键本地演示（隔离端口 + 自动 .env.demo + seed + 验证首跑）
	./scripts/demo.sh

demo-down: ## 停止演示栈（保留数据卷）
	./scripts/demo.sh --down

demo-reset: ## 停止演示栈并删除数据卷 + .env.demo
	./scripts/demo.sh --reset

demo-desktop: ## Linux X11 桌面 Agent GUI 驱动演示（Xvfb，无需 Docker）
	./scripts/demo-desktop-gui.sh

demo-desktop-agent: ## 桌面 Agent 端到端 mock-plan 演示（SOP → GUI → 试跑 → 验收）
	./scripts/demo-desktop-agent.sh

demo-desktop-diagnose: ## 截图诊断演示：错误输入 → 真实模型看截图 → 修正（需 ACF_LLM_*）
	./scripts/demo-desktop-agent-diagnose.sh

demo-headless-agent: ## Headless 执行器 Agent：真实 SOP 指派 → 执行 → 验收（需 AI provider）
	node scripts/demo-headless-agent.mjs

demo-ops-agent: ## 中台 ops Agent：真实模型调只读工具分析任务（需 AI provider）
	node scripts/demo-ops-agent.mjs

demo-seed: ## 造一套演示数据（demo- 前缀任务；需 admin-api 已启动）
	node scripts/demo-seed.mjs

demo-seed-selftest: ## demo-seed 纯函数自检
	node scripts/demo-seed.selftest.mjs

db-migrate-gen: ## 生成新的迁移文件
	cd apps/admin-api && npm run migration:generate

# ── 部署（deploy.sh 双模）────────────────────────────────────
# P0：一键部署脚本。不带 --mode 时默认 docker（与旧 deploy.sh 行为一致）。
# 详细用法: ./deploy.sh --help
deploy: ## 部署（Docker 模式，等同旧 ./deploy.sh）
	./deploy.sh

deploy-source: ## 源码模式部署（生产推荐；需 root）
	sudo ./deploy.sh --mode source --env production

deploy-dry-run: ## 试跑部署流程（不改系统）
	./deploy.sh --mode source --env production --dry-run

doctor: ## 环境体检（部署前/排障用）
	./deploy.sh doctor

selftest-deploy: ## deploy.sh 自检（29 项纯逻辑回归）
	bash scripts/deploy.selftest.sh

# ── 监控与调试 ────────────────────────────────────────────
logs: ## 查看所有服务日志
	$(DC) logs -f --tail=100

status: ## 查看服务运行状态
	$(DC) ps
	@echo ""
	@echo "==> 健康检查端点:"
	# E-28（DEEP_REVIEW 0ef3bbe）：admin-api 全局前缀 api，liveness 端点统一为
	# /api/health/live（旧提示写 /health 恒 404，status 恒报「未运行」）。执行器
	# 两侧仍打自身 /health。
	@echo "  admin-api:       curl -s http://localhost:3105/api/health/live"
	@echo "  executor-python: curl -s http://localhost:8001/health"
	@echo "  executor-node:   curl -s http://localhost:8002/health"

clean: ## 清理构建产物和缓存（不删根 node_modules / 工具缓存）
	# E-30（DEEP_REVIEW 0ef3bbe）：旧实现从仓库根 find -name node_modules -exec rm -rf
	# 会连根 package.json 的 node_modules（npm run test:unit/lint:all 的载体）、.zcode
	# 下依赖、docs-site 等全部子项目依赖一起删——"清理构建产物"变成全量重装；
	# `-name dist` 还会误删任何叫 dist 的数据目录。改为只在 apps/* packages/* 下清
	# node_modules/dist/__pycache__，根 node_modules 与 .zcode 不碰。
	find apps packages -name 'node_modules' -type d -prune -exec rm -rf {} +
	find apps packages -name '__pycache__' -type d -prune -exec rm -rf {} +
	find apps packages -name 'dist' -type d -prune -exec rm -rf {} +
	find apps packages -name '.pytest_cache' -type d -prune -exec rm -rf {} +
	find apps packages -name '*.pyc' -delete
	@echo "==> 清理完成"
