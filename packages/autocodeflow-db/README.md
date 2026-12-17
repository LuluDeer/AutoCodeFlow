# autocodeflow-db

> **包名**：`autocodeflow-db`（导入名：`autocodeflow_db`） · **版本**：`0.3.5` · **许可**：`MIT` · **运行时**：Python ≥ 3.10
> AutoCodeFlow 任务脚本的 PostgreSQL 数据库连接辅助库，基于 SQLAlchemy 2.0 + psycopg2，针对短生命周期任务进程做了连接池与语句超时收敛。当前属仓内独立版本线，**不对外发布至公共 PyPI**（见 `scripts/version-lines.json`）。

## 安装

可从仓库源码安装，或构建 wheel 上传至私有 PyPI（`apps/registry-pypi`）后安装：

```bash
# 方式一：源码可编辑安装
pip install -e packages/autocodeflow-db

# 方式二：从私有 PyPI 安装
pip install --index-url http://<registry-pypi-host>:8003/simple/ autocodeflow-db
```

## 核心导出与特性

导出符号：`DatabaseConfig`、`DatabaseSession`、`get_session`、`dispose_engine`。

- **短进程连接池收敛**：默认 `pool_size=2`、`pool_overflow=0`（每任务进程最多 2 条连接），避免高并发任务进程打满 PostgreSQL `max_connections`。
- **连接保活与超时兜底**：启用 `pool_pre_ping=True` 与 `pool_recycle=1800` 秒回收；PostgreSQL 连接默认注入 `statement_timeout=30000ms` 防止单条慢查询长期阻塞连接池。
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
| `echo` | `False` | 是否输出 SQLAlchemy SQL 调试日志 |

## 测试与开发

```bash
cd packages/autocodeflow-db
pip install -e ".[dev]"
pytest tests -q
```

也可在仓库根目录运行 `npm run test:lib-db`。
