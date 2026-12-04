# `make dev` macOS bash 3.2 监工修复报告（2026-12-03）

- **任务**：共享任务板 `task-8`（P0：修复 `make dev` 在 macOS bash 3.2 的 `wait -n` 阻塞）
- **执行人**：owner-platform（平台与构建模块）
- **分支/目录**：`develop` / `/Users/zou/project/AutoCodeFlow`
- **验收窗口**：2026-12-03 01:07–01:25（Asia/Shanghai）
- **结论（一句话）**：`make dev` / `./dev.sh start` 在 stock macOS `/bin/bash 3.2.57` 下已能并行启动四个服务（真实 `nest/vite/uvicorn/ts-node-dev` 进程、四个端口真实监听、健康检查全 200）；任一子服务退出会清理其余服务并以非零码退出；Ctrl-C 后端口全部释放、无残留进程。最高证据级别 = **真实进程级集成**。

---

## 1. 根因

- 旧实现位于 `Makefile:61`（`dev` target 内联 `bash -c '...'`）：用 `wait -n` 等待第一个退出的子进程。
- `wait -n` 需要 **bash ≥ 4.3**；stock macOS `/bin/bash` 是 **3.2.57**，在解析期直接报
  `bash: line 0: wait: -n: invalid option` / `wait: usage: wait [n]`，四个服务**一个都没起**（复现见
  [mac-fullstack-2026-12-03.md §4](2026-12-03-mac-fullstack.md)）。
- `./dev.sh start` 是 `exec make dev` 的薄转发（`dev.sh:9`），因此同一路径 100% 失败，不是独立问题。
- 本机事实：`/bin/bash --version` → `GNU bash, version 3.2.57(1)-release (arm64-apple-darwin26)`；
  PATH 中的 `bash` 也是 `/bin/bash`（没有 Homebrew bash ≥4.3）。

## 2. 改动文件

| 文件 | 改动 |
|---|---|
| `Makefile` | `dev` target 的四个服务启动/监工段（原 `wait -n` 内联脚本）替换为调用 `scripts/dev-supervisor.sh`，以 `"name|cwd|command"` 显式声明四个服务；infra 启动、`pg_isready` 轮询、依赖校验、迁移、端口提示与日志全部保持不变 |
| `scripts/dev-supervisor.sh` | **新增**：bash 3.2 兼容的多服务真监工（`kill -0` 轮询 + `trap` 清理 + 独立进程组整组回收） |
| `dev.sh` | **未改**：仍是 `exec make dev`；Makefile 修复后该入口自然恢复 |
| `start-dev.sh` | **未改**：历史弃用脚本，不在此 P0 官方路径上，且其 `wait $API_PID $WEB_PID` 不依赖 `wait -n` |

未触碰应用源码、`.env`、`package-lock`；未 commit / push。

## 3. 监工设计（为什么不是简单删掉 `wait -n`）

`scripts/dev-supervisor.sh` 的行为：

1. 接收 `"name|cwd|command"` 列表；先 `cd` 到仓库根（服务 cwd 相对仓库根）。
2. `set -m` 后逐个并行启动服务；每个后台服务成为**独立进程组组长**，便于整组回收
   `npm -> node/nest`、`uvicorn --reload -> reloader/worker` 等孙进程。
3. 每 0.5s 轮询 `kill -0`：
   - 任一 PID 消失 → `wait "$pid"` 取回退出码 → 打印 `!! 服务 <name> 已退出（exit=<rc>）` →
     清理其余服务 → 以该退出码退出（rc=0 归一为 1，因为开发服务“自己正常退出”仍是意外）。
4. 清理顺序：向所有服务进程组发 `TERM` → 最多等 `DEV_SUPERVISOR_STOP_TIMEOUT` 秒（默认 10）→
   仍存活则 `KILL` 整个进程组 → `wait` 回收僵尸。
5. `trap INT/TERM`：与上面同一清理路径，分别以 **130/143** 退出。
6. 服务 stdout/stderr 直接继承终端，不加重定向、不改前缀，日志行为与原实现一致。

脚本头注记录了为什么不用 `wait -n`，并指向本报告与原始验收报告。

## 4. 验证与证据

### 4.1 静态检查

| 命令 | 退出码 | 结果 |
|---|---|---|
| `bash -n scripts/dev-supervisor.sh`（实际 `/bin/bash` 3.2.57） | 0 | 语法通过 |
| `make -n dev` | 0 | 展开正确，只剩 `bash scripts/dev-supervisor.sh ...`，无 `wait -n` 执行路径 |
| `git diff --check -- Makefile` | 0 | 无空白错误 |

### 4.2 桩命令验证「子进程退出 → 其余清理 + 非零退出」

直接调用**仓库中的最终脚本**（不是内存替身），四个服务替换为桩命令；每个桩把 PID 写入文件，事后
逐个 `kill -0` 断言消失。原始日志：`/tmp/acf-supervisor-final/{a,b,c,d,e,f}.log`。

| 用例 | 桩场景 | 监督器退出码 | 清理断言 |
|---|---|---|---|
| A | `fast` 0.6s 后 `exit 7`，其余 3 个 `sleep 120` | **7**（约 1s 内） | fast/slow1/slow2/slow3 PID 全部 gone，无 `sleep 120` 残留 |
| B | 四个长驻桩，向监工发 **SIGINT** | **130** | 四个 PID 全部 gone |
| C | 四个长驻桩，向监工发 **SIGTERM** | **143** | 四个 PID 全部 gone |
| D | 一个服务 cwd 不存在（启动即失败） | **1**（非零） | 其余服务被清理，无残留 |
| E | 一个服务正常 `exit 0` | **1**（0 归一为非零） | 其余服务被清理 |
| F | 一个桩 `trap '' TERM` 忽略 TERM，`DEV_SUPERVISOR_STOP_TIMEOUT=1` | **143**（约 2s，未挂死） | 忽略 TERM 的进程也被 KILL，全部 gone |
| G（make 集成） | 临时 Makefile 调用同一监工脚本 + `fast exit 7` 桩 | `make` 退出 **2**，消息 `make: *** [dev-stub] Error 7` | 其余桩清理，无残留 |

> 说明：GNU make 对任何 recipe 失败统一返回 2，但 `Error 7` 证明监工捕获并上报了子进程退出码；
> CI/脚本只需按**非零**判断失败。

A 用例关键日志：

```text
==> 监工已启动（PID 31858，bash 3.2.57(1)-release）：共 4 个服务，任一退出将整体清理。

!! 服务 fast 已退出（exit=7），正在清理其余服务...
  fast.pid pid=31862 gone
  slow1.pid pid=31863 gone
  slow2.pid pid=31864 gone
  slow3.pid pid=31865 gone
```

### 4.3 真机 `make dev`（macOS + 真实四服务）

环境前提（均满足，不是本次脚本修复范围）：`apps/admin-api|admin-web|executor-node/node_modules` 齐、
`apps/executor-python/.venv/bin/uvicorn` 可执行、Docker infra `infra-postgres-1`/`infra-redis-1` healthy、
`apps/admin-api/.env` 存在；迁移由 `make dev` 正常跑完（`[migration-lock] ... running migrations (up)`）。

运行方式：`export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"` 后 `make dev`（前台进程，
Ctrl-C 等价信号发给 make 进程组）。最终日志：`/tmp/acf-dev-supervisor-2026-12-03/make-dev-final.log`。

| 断言 | 结果 | 证据 |
|---|---|---|
| 不再出现 `wait: -n` / `wait: -n: invalid option` | ✅ | 日志 `grep -nE "wait: -n|invalid option"` → `none` |
| 监工以 bash 3.2 启动 | ✅ | 日志第 45 行：`==> 监工已启动（PID 35779，bash 3.2.57(1)-release）：共 4 个服务...` |
| 四服务并行启动 | ✅ | 约 **10s** 后 3105/5176/8001/8002 全部 `LISTEN`（`lsof -nP -iTCP:... -sTCP:LISTEN`） |
| 四个服务健康 | ✅ | 首次健康探测：`api=200 web=200 py=200 node=200`（`/api/health/live`、`/login`、`/health`、`/health`） |
| 真实进程树 | ✅ | make 32522 → 监工 32750 → uvicorn 32756 / vite 32774 / nest 32789 / ts-node-dev 32804（另一次同样本的快照，`make-dev.log`） |
| Ctrl-C（SIGINT 到 make 进程组） | ✅ | `MAKE_EXIT=130` |
| 端口释放 | ✅ | `ALL_PORTS_FREED after ~0s`（另一次运行 ~0.5s） |
| 无残留进程 | ✅ | `lsof` 四端口无输出；`ps` 无 `dev-supervisor/nest start/vite/uvicorn main:app/ts-node-dev` |
| 退出态 | ✅ | 日志尾：`make: *** [dev] Error 130`（Ctrl-C 的预期非零） |

关键日志锚点（`make-dev-final.log`）：第 45 行监工启动、第 47 行 `Uvicorn running on http://0.0.0.0:8001`、
第 63 行 `VITE v8.3.8 ready in 73 ms`、第 91 行 `Application startup complete.`、第 563 行
`Nest application successfully started`。

### 4.4 真机 `./dev.sh start`（报告中的同路径入口）

`./dev.sh start`（内部 `exec make dev`）实测：约 **10s** 四端口全部监听；监工日志第 45 行
`bash 3.2.57(1)-release`；SIGINT 到 dev.sh 进程组后 `DEV_SH_EXIT=130`，`ALL_PORTS_FREED after ~0s`，
无残留进程；日志无 `wait: -n` / `invalid option`。日志：`/tmp/acf-dev-supervisor-2026-12-03/dev-sh-start.log`。

## 5. 证据级别与边界

- **最高级别：真实进程级集成**——真机 macOS 上真实启动四个开发服务进程、真实端口监听、真实 HTTP
  健康端点响应、真实信号（SIGINT）清理；不是只读静态分析，也不是内存替身。
- 桩命令用例属**进程级（stub）集成**，只证明监工语义（退出码/清理/超时），不证明业务服务本身。
- 未做浏览器级验收（本任务只涉及启动/清理；浏览器路径由 owner-verify 的 task-6 覆盖）。
- `make dev` 的迁移/依赖/Docker 是**环境前提**；本次环境全部满足，因此四服务真实起来了，未出现
  “环境前提导致的起不来”。

## 6. 遗留风险

1. **轮询延迟**：退出检测最坏多等约 `DEV_SUPERVISOR_POLL_INTERVAL`（默认 0.5s）；对开发入口可接受。
2. **进程组边界**：清理依赖 `set -m` 的进程组；若某个服务自行 `setsid`/二次 daemonize 到新会话，
   其孙进程可能逃逸。本仓库四个服务当前均不 daemonize。
3. **停止超时**：默认 10s 后 SIGKILL；admin-api 的优雅关闭在 watch 抖动时曾出现 15s 超时（旧报告 B3），
   极端情况下开发进程会被强杀。可用 `DEV_SUPERVISOR_STOP_TIMEOUT` 调整。
4. **PID 复用**：`kill -0` 按 PID 判活；PID 被系统极快复用属理论风险（短窗口，概率极低）。
5. **端口仍硬编码**：`make dev` 固定 3105/5176/8001/8002；多 agent/多栈并行开发会端口冲突（本轮已
   按 Lead 要求先 `lsof` 检查再实测；期间 owner-web 在 3105/5176 的验证完成后才跑，未 kill 他人进程）。
6. **make 退出码约定**：GNU make 对 recipe 失败统一返回 2（日志里保留子进程 `Error 7`），调用方按非零判断。
7. **~~无自动化回归~~（已收口）**：本次桩验证曾是临时脚本；现固化为
   `scripts/dev-supervisor.selftest.sh`（15 条断言，`npm run test:dev-supervisor`），
   覆盖用法红 / exit 0→1 归一 / 非 0 透传 / 整组回收无残留 / SIGTERM 143 /
   SIGINT 130 / 就绪横幅 / `bash -n` 且代码行无 `wait -n` / 轮询可注入 / **F4 边界**。
   仍未做的只有 `.github/workflows/*.yml` 的 `macos-latest` job 接线（见 §7 P2）。
8. **F4：后台作业形态下 SIGINT 被继承为忽略（已知边界，非缺陷）**：
   以 `make dev &`、CI 包装脚本或任何非交互 shell 的 `&` 启动时，父 shell 会先
   把 SIGINT/SIGQUIT 设为 `SIG_IGN` 再 exec；POSIX 规定「exec 时已被忽略的信号
   进入 shell 后不可再 trap」⇒ 脚本里的 `trap ... INT` 静默失效，
   `kill -INT <pid>` 毫无反应（**TERM 不受影响，正常工作**）。owner-quality 已实测。
   **不引入 `setsid`/pty 依赖无法修复**（恢复 INT 需要在**父进程**一侧改起法，
   不是本脚本能决定的），故按「如实声明边界」收口：
   · 脚本用 `trap -p INT` 检测该形态，启动时打印一行「请用 `kill -TERM`」的提示（不静默）；
   · 语义约定：**前台 pty（Ctrl-C）⇒ 130；后台作业 ⇒ 用 TERM ⇒ 143**；
   · 用例 `scripts/dev-supervisor.selftest.sh` ⑪ 钉三件事：① 必须打印该提示、
     ② 该形态下 `kill -INT` **确实无效**（把边界事实固定住，防止有人误以为已修好）、
     ③ `kill -TERM` 能回收且**孙进程全灭**（真三级进程树 `bash -c 'sleep N & wait'`；
     单层 `sleep` 会被 bash exec 优化掉中间层，导致残留断言变成空断言——已实测踩过）。
   反证：删掉检测块 ⇒ ① 转红；把 `cleanup` 的整组回收改成只杀直接子进程 ⇒ ③ 转红。

## 7. 平台模块后续切片建议（优先级 / 文件边界）

| 优先级 | 切片 | 文件边界 |
|---|---|---|
| P1 | **dev 端口/环境可配置 + 端口占用 fail-fast**：支持 `DEV_PORT_*` 覆盖并在启动前探测占用，避免多 agent 并行开发抢占 3105/5176/8001/8002；同时为 admin-web 提供与 `VITE_API_PROXY_ORIGIN_REWRITE` 联动的默认注入点（与 task-9/B2 对齐） | `Makefile`、`scripts/dev-supervisor.sh`、`docs/audit/**` |
| P1 | **启动就绪门禁**：`make dev` 在宣布“启动完成”前轮询四个健康端点（带超时、失败非零并打印哪个服务未就绪），当前仅由人工看端口 | `scripts/dev-supervisor.sh`、`Makefile` |
| P2 | **`make dev-stop` / `make dev-status`**：写 `runtime/dev-supervisor.pid`、支持从另一终端优雅停止与状态查询（当前只有 Ctrl-C；报告口径里的 `make dev-stop` 实际不存在） | `Makefile`、`scripts/dev-supervisor.sh`、`scripts/dev-*.sh` |
| P2 | **macOS CI 回归守护**：`macos-latest` 上跑 `bash -n` + 桩 selftest（A/B/F 最小集），把 `wait -n` 类回归挡在合并前 —— **本项已落地**：`scripts/dev-supervisor.selftest.sh`（15 条断言，`npm run test:dev-supervisor`）覆盖用法红 / exit 0→1 归一 / 非 0 透传 / 整组回收无残留 / SIGTERM 143 / SIGINT 130 / 横幅 / `bash -n` 且代码行无 `wait -n` / 轮询可注入 / 后台形态 SIGINT 边界三条；**尚缺**的是 `.github/workflows/*.yml` 上的 `macos-latest` job 接线 | `.github/workflows/*.yml`、`scripts/dev-supervisor.selftest.sh`（已新增） |
| P3 | **`start-dev.sh` 收敛**：改为 `exec ./dev.sh start` 或直接删除（历史弃用脚本，仍只起两个服务，易与官方入口漂移） | `start-dev.sh` |

> 另：按 AGENTS.md §4.5，本轮 `docs/AGENT_HANDOFF.md` 的「本次交接」段需由 Lead 统一汇总（本任务文件边界不含该文件）。

## 8. 复跑方法

```bash
cd /Users/zou/project/AutoCodeFlow
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"

# 静态检查
bash -n scripts/dev-supervisor.sh          # exit 0
make -n dev                                # exit 0

# 真机启动（Ctrl-C 停止；期望四端口 3105/5176/8001/8002 均监听）
make dev
# 或 ./dev.sh start

# Ctrl-C 后复查
lsof -nP -iTCP:3105 -iTCP:5176 -iTCP:8001 -iTCP:8002 -sTCP:LISTEN   # 无输出
ps -eo pid,command | grep -E 'dev-supervisor|nest start|vite|uvicorn main:app|ts-node-dev' | grep -v grep  # 无输出
```

桩命令最小复跑（把 `fast` 换成 `sleep 0.6; exit 7`，其余长驻）：

```bash
bash scripts/dev-supervisor.sh \
  "fast|/tmp|sleep 0.6; exit 7" \
  "slow1|/tmp|exec sleep 120" \
  "slow2|/tmp|exec sleep 120" \
  "slow3|/tmp|exec sleep 120"
# 期望 exit=7，且 ps 无 sleep 120 残留
```

## 9. 证据文件清单

| 文件 | 说明 |
|---|---|
| `/tmp/acf-dev-supervisor-2026-12-03/make-dev-final.log` | 最终产物 `make dev` 真机启动 + Ctrl-C 清理日志（含 `监工已启动`/四服务启动/`Error 130`） |
| `/tmp/acf-dev-supervisor-2026-12-03/make-dev.log` | 首次 `make dev` 完整日志（含真实进程树快照与迁移日志） |
| `/tmp/acf-dev-supervisor-2026-12-03/dev-sh-start.log` | `./dev.sh start` 真机启动 + Ctrl-C 清理日志 |
| `/tmp/acf-supervisor-final/{a,b,c,d,e,f}.log` | 六个桩命令用例日志（退出码/清理/超时） |
| `/tmp/acf-dev-supervisor-2026-12-03/make-stub.log` | 临时 Makefile 调用监工的退出码传播日志 |
