# autocodeflow-db

> **包名**：`autocodeflow-db`（导入名：`autocodeflow_db`） · **版本与依赖**：[pyproject.toml](pyproject.toml) · **许可**：`MIT` · **运行时**：Python ≥ 3.10
> AutoCodeFlow 任务脚本的 PostgreSQL 数据库连接辅助库，基于 SQLAlchemy 2.0 + psycopg2，针对短生命周期任务进程做了连接池与语句超时收敛。当前属仓内独立版本线，**不对外发布至公共 PyPI**（见 `scripts/version-lines.json`）。

## 安装

在虚拟环境中任选一种方式。源码安装从仓库根目录执行；私有 PyPI 安装要求已上传 wheel，并将示例变量 `PRIVATE_PYPI_URL` 设置为可信的私有索引地址（如 `https://pypi.example.org/simple/`）。

```bash
# 方式一：源码可编辑安装
python -m pip install -e packages/autocodeflow-db
```

```bash
# 方式二：从私有 PyPI 安装
python -m pip install --index-url "${PRIVATE_PYPI_URL:?请先配置私有索引}" autocodeflow-db
```

```bash
# 查看当前环境的版本与安装位置
python -m pip show autocodeflow-db
```

## 核心导出与特性

导出符号：`DatabaseConfig`、`DatabaseSession`、`get_session`、`dispose_engine`。

- **短进程连接池收敛**：默认 `pool_size=2`、`pool_overflow=0`（每任务进程最多 2 条连接），避免高并发任务进程打满 PostgreSQL `max_connections`。
- **连接保活与超时兜底**：启用 `pool_pre_ping=True` 与 `pool_recycle=1800` 秒回收；PostgreSQL 连接默认注入 `statement_timeout=30000ms` 防止单条慢查询长期阻塞连接池。
- **PostgreSQL 会话时区对齐**：默认把连接会话的 `TimeZone` 钉到**进程当前生效的 IANA 时区**（`TZ` 优先，其次 `/etc/localtime` 链接、`/etc/timezone`；不是硬编码 UTC），经 libpq `options` 的 `-c TimeZone=<tz>` 传播，并与 `statement_timeout` 共用同一个 `options` 串。可用 `session_timezone` 显式覆盖，或传 `""` 关闭（opt-out）。
- **无内建凭据**：默认 URL 不含默认账密，未配置 `DATABASE_URL` 时连接即快速失败。
- **自动事务管理**：`session()` 上下文管理器自动完成提交、异常回滚与连接归还。

## 最小可运行示例

### 通过 `DATABASE_URL` 环境变量使用（推荐）

```python
from sqlalchemy import text
from autocodeflow_db import dispose_engine, get_session

try:
    with get_session().session() as sess:
        rows = sess.execute(text("SELECT id, name FROM projects LIMIT 10")).fetchall()
        print(rows)
finally:
    dispose_engine()  # 任务进程退出前释放连接池
```

> SQLAlchemy 2.0 要求原生 SQL 显式使用 `sqlalchemy.text(...)` 包装。

### 显式构造 `DatabaseConfig`

`DatabaseSession` 不持有 `config` 生命周期，显式传入 `DatabaseConfig` 时务必在 `finally` 中调用 `config.dispose()` 释放连接池：

```python
from sqlalchemy import text
from autocodeflow_db import DatabaseConfig, DatabaseSession

config = DatabaseConfig(
    url="postgresql://user:pass@host:5432/autocodeflow",
    pool_size=5,
    pool_overflow=2,
    statement_timeout_ms=15_000,
)
try:
    with DatabaseSession(config).session() as sess:
        sess.execute(text("SELECT 1"))
finally:
    config.dispose()
```

## 主要配置项

| 配置项 / 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL`（或 `url`） | 无凭据占位 URL | PostgreSQL 连接串；`DatabaseConfig.from_env()` 自动读取 |
| `pool_size` | `2` | 常驻连接池大小 |
| `pool_overflow` | `0` | 允许临时溢出的额外连接数 |
| `pool_recycle` | `1800` | 空闲连接回收周期（秒） |
| `statement_timeout_ms` | `30000` | PostgreSQL 语句级超时（毫秒，`0` 表示关闭） |
| `connect_timeout_sec` | `None` | 连接建立超时秒数（向上取整，最小 1 秒） |
| `application_name` | `None` | 写入 `pg_stat_activity` 的客户端名称（`<= 64` 可打印 ASCII） |
| `session_timezone` | `None`（自动） | PostgreSQL 会话时区：`None` 自动解析进程时区；非空 IANA 名显式钉住（如 `Asia/Shanghai`、`UTC`）；`""` 关闭 TimeZone 注入。仅 PostgreSQL 方言生效 |
| `AUTOFLOW_DB_SESSION_TIMEZONE` | 未设置（自动） | `DatabaseConfig.from_env()` 读取：未设置=自动；空/纯空白=opt-out；非空=显式 IANA 时区（去掉首尾空白，非法形态构造时 `ValueError`） |
| `echo` | `False` | 是否输出 SQLAlchemy SQL 调试日志 |

### PostgreSQL 会话时区（F6）

PostgreSQL 的 `timestamp without time zone` 同时受 `DEFAULT now()`（**会话**时区墙钟）与驱动参数绑定（**进程**时区墙钟）影响；会话时区与进程时区不一致时，同一瞬间写出的墙钟会相差一个时区偏移。本包默认与 admin-api 的 `pg-session-timezone.util.ts` 同口径：把进程当前生效的 IANA 时区经 libpq `options` 的 `-c TimeZone=<tz>` 钉到会话，而**不是**硬编码 UTC。

- **解析顺序**：`TZ` 环境变量（`Asia/Shanghai`、`:Asia/Shanghai`、zoneinfo 文件路径；空 `TZ` 按 POSIX 视为 UTC）→ `/etc/localtime` 符号链接指向的 zoneinfo 名 → `/etc/timezone` 首条有效行 → 无可靠线索时**不注入**（沿用 PostgreSQL 服务端默认，与 Node `resolveProcessTimeZone()` 返回 `undefined` 时不注入同口径）。最小镜像如无这些线索，建议显式设 `TZ` 或 `session_timezone="UTC"`。
- **显式控制**：`DatabaseConfig(session_timezone="Asia/Shanghai")` 覆盖进程时区；`session_timezone=""` 关闭 TimeZone 注入（其余 libpq 参数照旧）；`None` 为默认自动。`AUTOFLOW_DB_SESSION_TIMEZONE` 为 `from_env()` 的环境变量入口（未设置=自动、空/纯空白=opt-out、非空=显式），显式配置优先于自动解析。
- **与超时拼接**：与 `statement_timeout` 共用同一个 `options` 串：`-c statement_timeout=30000 -c TimeZone=Asia/Shanghai`（libpq 以空格分隔多个 `-c`）。
- **形态校验**：值须匹配 IANA 形态（ASCII 字母开头，只含字母数字 `_ + - /`，且拒绝空/`.`/`..` 路径段）；含空格、引号、换行、分号等的值构造时抛 `ValueError`，不会进入 libpq `options`。形态合法但 PostgreSQL 不认识的名称由 PG 在连接时报错。仅 PostgreSQL URL 生效；sqlite 等方言的 `connect_args` 仍为 `{}`。

## 测试与开发

```bash
cd packages/autocodeflow-db
pip install -e ".[dev]"
pytest tests -q
```

也可在仓库根目录运行 `npm run test:lib-db`。
