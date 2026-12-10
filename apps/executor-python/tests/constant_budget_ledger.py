"""R13 · task-50：**常量预算登记表**（A / B / C 三档）。

## 这张表解决什么问题

Round 12 的 350 个自动变异普查里，「常量预算」这一类 **127 个变异体存活**
（65 red / 127 GREEN，六类最差）。原因不是「忘了写断言」，而是结构性的：

* 70 个站点（`DEFAULT_LOCK_TIMEOUT`、`MAX_BUFFERED_BYTES`、
  `ZIP_DOWNLOAD_TIMEOUT_SECONDS`、auth 退避三件套……）大多是模块级常量，
  在 **import 期**就求值，coverage 的行上下文里根本不出现；
* 现有用例几乎都靠 `monkeypatch.setattr(module, 'CONST', 0.05)` 去**驱动分支**，
  于是它们验证的是「超时分支能不能走通」，而**从不钉真实值**——把 300 改成 30
  照样全绿。

逐个补 70 条 `assert CONST == N` 会产出 70 条脆弱测试：改一个常量要改一条断言，
且没人知道为什么是这个数。所以这里改成**一张表**：每条登记都带
「期望值」与「依据」，改常量时只能改表里那一处，并且必须把依据一起改掉。

## 三档判据（按「改动后果」，不按大小）

* **A 档 · 会致错执行 / 安全问题** —— 必须**逐个钉真实值**。
  判据：改大改小会改变**判定结果**而不是程度。例：超时→0（必失败）或 →∞
  （永不失败）、缓冲上限→无界（OOM）、锁超时→无限等待、下载大小上限→无界、
  协议/权限/退出码契约值漂移。
* **B 档 · 会退化性能 / 资源** —— 用**不变量**钉，不钉具体值。
  判据：只改变「多久 / 多少次 / 多快」，不改变「成不成」。形态：
  `range`（区间）、`lte_key`（必须 ≤ 另一个登记项）、
  `node`（必须与 executor-node 同名常量一致）、`node_regex`（必须与 node
  的 env 默认值一致）。
* **C 档 · 纯调优无行为后果** —— **不钉**，但必须在表里**登记并写明为什么
  可以不管**。判据：只影响离散度 / 日志频率 / 系统调用次数 / 已是其它 A 档
  上限的派生量。

## 元守卫（本轮的真正解法）

`tests/test_constant_budget_ledger.py::test_every_numeric_constant_is_registered`
用 AST 扫全仓**所有模块级数值常量 + 类体数值默认值 + 调用点数值预算实参**，
断言每一条都在本表的 A/B/C 之一。于是「以后又加一个没人钉的常量」会**直接红**，
而不是等下一轮变异普查才发现。

判据自证（反证）：删掉本表任意一条登记 ⇒ 该用例红（扫描到但未登记）。
"""
from __future__ import annotations

#: A 档：键 → (期望真实值, 依据)。
#: 键形态：``<相对路径>::<常量名>``，类体字段用 ``<类名>.<字段名>``，
#: 调用点用 ``<相对路径>::<函数名>::<被调名>::<参数名>``。
TIER_A: dict[str, tuple[object, str]] = {
    'artifacts.py::ARTIFACT_RETRY_BUDGET_SECONDS': (10.0,
        '重试阶段总预算；÷10 让 429/503 重试形同虚设，×10 让单产物占槽 100s（node 10_000ms）'),
    'artifacts.py::ARTIFACT_UPLOAD_TIMEOUT_SECONDS': (60.0,
        '单次 PUT 硬超时；过小会截断大产物、过大挂住上传槽。R14/task-53 定夺：与 node '
        'ARTIFACT_UPLOAD_TIMEOUT_MS（60s）统一——两端打同一个 PUT /executions/:id/artifacts/:name、'
        '同一套 100MB 上限与重试预算，语义等价；且必须严格大于 admin 的 REQUEST_TIMEOUT_MS（默认 '
        '30s，实测慢速 PUT 在 30.01s 收到 408），旧值 30.0 与服务端死线相等属竞态'),
    'artifacts.py::MAX_ARTIFACT_COUNT': (20,
        '产物收集上限；降到 2 会静默丢弃后续产物（数据丢失），升到 200 无意义（node 同值 20）'),
    'artifacts.py::MAX_ARTIFACT_SIZE': (104857600,
        '单产物 100MB 上限；无界会 OOM/撑爆磁盘（node MAX_ARTIFACT_SIZE 同值）'),
    'commands.py::_ERROR_MAX_CHARS': (1000,
        '上报 error 截断长度；admin 该字段 @MaxLength(2000)，超出会使整条命令结果被拒（"没有结果行"原始故障）'),
    'commands.py::_REPORTED_TYPE_MAX_CHARS': (64,
        '上报 type 截断长度；admin ExecutorCommandResultDto.type 是 @MaxLength(64)，超出整条 400 丢失'),
    'commands.py::report_command_result::request_with_self_heal::timeout': ((10,),
        '命令结果上报 HTTP 超时；1s 会在慢 admin 上丢结果，100s 会阻塞命令循环'),
    'config.py::DEAD_LETTER_TTL_MAX_DAYS': (30,
        '死信文件最大存活天数（R19/task-79）；与 admin executor-numeric-contract.util.ts 和 '
        'node config.ts 同名同值，改大即死信活过 admin terminal-states 的 30d 查询窗、永远对不上账'),
    'config.py::MAX_RUNNING_EXECUTION_IDS': (10000,
        '心跳体 runningExecutionIds 封顶；与 node config.ts 的 10_000 同值，改小会让容量账本与申报脱节'),
    'config.py::PACKAGE_DOWNLOAD_MAX_BYTES_DEFAULT': (209715200,
        '包下载默认上限 200MB；无界会写满磁盘（node 同量级）'),
    'config.py::PROTOCOL_VERSION': (9,
        '协议版本；与 node/admin 契约同值，漂移即全量请求被拒'),
    'config.py::Settings.git_clone_timeout_seconds': (120,
        'git clone 预算；÷10 让真实仓库克隆必失败、×10 让失败克隆占槽 20min'),
    'config.py::Settings.interpreter_download_timeout_seconds': (300,
        '解释器下载预算；÷10 使 uv python install 大版本必超时'),
    'config.py::Settings.interpreter_single_version_mb': (250,
        '单个解释器版本体积上限；无界会写满池卷（超限即拒下载）'),
    'config.py::Settings.interpreter_total_gb': (4,
        '解释器池总预算；无界会写满共享卷（超限即拒下载）'),
    'config.py::Settings.package_download_max_bytes': (209715200,
        '任务请求里包下载字节上限（默认 200MB）；无界会写满磁盘'),
    'config.py::Settings.pkg_cache_max_bytes': (4294967296,
        '包缓存字节预算（默认 4GiB，0=关闭）；无界会写满磁盘'),
    'config.py::Settings.port': (8001,
        '执行器监听端口；错值导致执行器不可达（部署默认 8001）'),
    'config.py::Settings.task_fsize_limit_mb': (4096,
        '单文件写入上限；无界会写满磁盘'),
    'config.py::Settings.task_memory_limit_mb': (2048,
        '任务内存硬上限；无界会让单个任务打爆宿主（0 仅显式关闭）'),
    'config.py::Settings.task_nofile_limit': (1024,
        'fd 上限；过小会让正常任务 EMFILE 失败'),
    'config.py::Settings.task_timeout_seconds': (300,
        '任务默认超时 5min；÷10 会让长任务被误杀、×10 会让槽位被长期占用（node 默认 300）'),
    'config_pull.py::_fetch_and_apply::post::timeout': ((10,),
        '配置拉取 HTTP 超时；过小使配置永远拉不到'),
    'config_pull.py::_fetch_and_apply::request_with_self_heal::timeout': ((10,),
        '配置拉取 HTTP 超时；同上'),
    'device_identity.py::DEVICE_FINGERPRINT_HEX_LENGTH': (64,
        'SHA-256 十六进制长度；错值使指纹校验失败、跨端归属比对失效'),
    'device_identity.py::DEVICE_PROBE_TIMEOUT_SECONDS': (2.0,
        '探测子进程超时；÷10 使指纹恒缺失、×10 使引导挂起（node 2000ms）'),
    'execution_callback_token.py::CALLBACK_TOKEN_GRACE_SECONDS': (900,
        '回调 token 宽限期；过小使长任务终态回调被拒（数据丢失），过大扩大 token 滥用窗口（node 同值 900）'),
    'interpreters.py::DISCOVERY_TIMEOUT_SECONDS': (5.0,
        '启动期全量探测预算（NFR-10 ≤5s）；÷10 使探测全失败、×10 使启动挂起 50s'),
    'interpreters.py::_UV_NOT_FOUND_EXIT_CODE': (2,
        'uv "未找到" 的退出码契约；错值会把缺 uv 误分类为一般失败'),
    'interpreters.py::_VERIFY_TIMEOUT_SECONDS': (10.0,
        '下载产物校验预算；过小会把完好产物判坏并删除池条目'),
    'js_json.py::MAX_SAFE_INTEGER': (9007199254740992,
        'JS Number.MAX_SAFE_INTEGER（2**53）；跨端 JSON 互操作契约，错值导致大整数精度漂移'),
    'lib/file_lock.py::DEFAULT_LOCK_TIMEOUT': (600.0,
        '跨进程锁默认等待上限：必须大于被保护操作最长耗时（git clone 120s / uv 安装数百秒），过小会误判锁坏、过大等于无限等待'),
    'lib/file_lock.py::_STALE_ATOMIC_LOCK_SECONDS': (300.0,
        '降级后端残留锁清理门龄；过小会抢走仍在使用的锁（互斥失效→池条目损坏），过大使崩溃残留锁长期阻塞'),
    'log_stream_pusher.py::MAX_BUFFERED_BYTES': (10000000,
        '本地推送缓冲上限；×10 使单执行器可占 100MB 堆（OOM），与 node 同值 10MB'),
    'log_stream_pusher.py::MAX_BYTES_PER_CHUNK': (1000000,
        '单次 push 的字节上限；×10 会超出 admin appendLogChunk 体量并丢日志（node 同值 1MB）'),
    'log_stream_pusher.py::ADMIN_LOG_LINE_MAX_CHARS': (512000,
        '实时日志单行字符上限（R18/task-74）；必须等于 admin AppendLogChunkDto.lines 的 '
        '@MaxLength(LOG_LINE_MAX_LENGTH) 与 node 同值，超出会让整片推送 400、同片其它行一起丢'),
    'log_stream_pusher.py::_push_chunk::request_with_self_heal::timeout': ((5.0,),
        '日志分片推送超时；0.5s 会让所有推送失败并丢日志'),
    'main.py::register_executor::post::timeout': ((10,),
        '注册 HTTP 超时；1s 会让注册失败、执行器离线'),
    'pkg_cache.py::DEFAULT_PKG_CACHE_MAX_BYTES': (4294967296,
        '包缓存字节预算 4GiB；×10 会写满磁盘、过小使缓存失效（node pkgCacheMaxBytes 同源）'),
    'request_size_limit.py::MAX_BODY_BYTES': (2097152,
        '入站请求体上限 2MB；无界会让单个请求打爆内存'),
    'routers/execute.py::CALLBACK_DRAIN_TIMEOUT_SECONDS': (10.0,
        '停机 drain 上限；过小会丢未发回调（终态丢失），过大拖死停机（node 10_000ms）'),
    'routers/execute.py::CALLBACK_FILE_MAX_SIZE_BYTES': (67108864,
        '回调落盘文件大小上限 64MB；无界会把磁盘写满'),
    'routers/execute.py::CALLBACK_LIVE_BATCH_SIZE': (100,
        '实时回调批大小；admin 硬拒 >100 的批次，超出将整批丢失（node CALLBACK_BATCH_SIZE=100）'),
    'routers/execute.py::CALLBACK_LOGS_ADMIN_MAX_CHARS': (512000,
        '回调 logs 字段硬上限；admin CallbackItemDto @MaxLength(512_000)，超限整批 400'),
    'routers/execute.py::CALLBACK_LOG_HEAD_CHARS': (500000,
        '回调日志头部保留长度；与 tail 合计即单任务内存上界，×10 让单任务占 5MB 以上'),
    'routers/execute.py::CALLBACK_LOG_TAIL_CHARS': (500000,
        '回调日志尾部保留长度；与 head 合计即单任务内存上界'),
    'routers/execute.py::CALLBACK_RESULT_MAX_BYTES': (4096,
        '回调 result 序列化字节上限；与 node CALLBACK_RESULT_MAX_BYTES 同值，超出会被 admin 拒收'),
    'routers/execute.py::LOG_FILE_MODE': (384,
        '任务日志文件权限 0o600；错值会造成日志越权可读（安全）'),
    'routers/execute.py::MAX_ERROR_MESSAGE_CHARS': (4000,
        '回调 errorMessage 截断上限；admin DTO @MaxLength(4096)，超出整批 400'),
    'routers/execute.py::MAX_LOG_FILE_BYTES': (67108864,
        '磁盘任务日志上限 64MB；无界会写满磁盘（node 同值）'),
    'routers/execute.py::MAX_LOG_MEMORY_CHARS': (10000000,
        '内存日志累积上限；无界会让 `while true; echo` 类任务 OOM 整机'),
    'routers/execute.py::MAX_STREAM_LINE_BYTES': (1000000,
        '单行流上限；过小会让长行任务 ValueError 失败、过大让单行吃满内存'),
    'routers/execute.py::MAX_TASK_TIMEOUT_SECONDS': (86400,
        '任务超时钳制上限 24h；×10 让单个任务把槽位钉死 10 天'),
    'routers/execute.py::PREPARE_LOG_MEMORY_CHARS': (10000000,
        'prepare 阶段输出内存上限；无界会 OOM'),
    'routers/execute.py::TOKEN_TTL_UNBOUNDED_SECONDS': (315360000,
        'timeout=0 的 10 年哨兵；与 node 同值，过小会让"不限时"任务提前失效'),
    'routers/execute.py::UV_PIP_TIMEOUT_SECONDS': (300,
        'pip 安装预算；与 node UV_PIP_TIMEOUT_MS/1000 同值，30s 会把真实依赖树全部判超时'),
    'routers/execute.py::UV_VENV_TIMEOUT_SECONDS': (120,
        'venv 创建预算；与 node UV_VENV_TIMEOUT_MS/1000 同值'),
    'routers/execute.py::ZIP_DOWNLOAD_TIMEOUT_SECONDS': (120.0,
        'zip 包下载总预算；÷10 使大包下载被截断、×10 让慢滴攻击可无限拖（node DEFAULT_TIMEOUT_MS 120s）'),
    'routers/execute.py::ZIP_REQUIREMENTS_MAX_BYTES': (1048576,
        '包内 requirements.txt 解析上限 1MB；超限必须拒而不是截断（node 同值）'),
    'routers/execute.py::_DEAD_LETTER_MAX_PARSE_BYTES': (8388608,
        '死信解析上限 8MB；无界会为拿 executionId 解析几十 MB 文件'),
    'routers/execute.py::_DOWNLOAD_MAX_REDIRECTS': (5,
        '下载重定向上限；×10 放大 SSRF/重定向链攻击面（node maxRedirects=5）'),
    'routers/execute.py::_PREPARE_REAP_TIMEOUT_SECONDS': (5.0,
        '树杀后回收等待上限；过小留僵尸、过大让超时收尾挂死'),
    'routers/execute.py::TREE_KILL_REAP_TIMEOUT_SECONDS': (5.0,
        '异步树杀后回收直接子进程的等待上限；过小留僵尸/归因滞后、过大让停机被 D 状态进程拖住'),
    'routers/execute.py::KILL_ENDPOINT_REAP_TIMEOUT_SECONDS': (1.0,
        'admin kill HTTP 路径的 reap 上限；必须显著低于 admin notifyExecutorKill 的 3s 客户端超时'),
    'routers/execute.py::SHUTDOWN_TREE_KILL_BUDGET_SECONDS': (10.0,
        '停机整批树杀的总 reap 预算；避免 N 个 D 状态进程串行 N×5s 拖长停机'),
    'routers/execute.py::_git_checkout_to_locked::_run_prepare_cmd::timeout': ((30, 60, 60),
        'git fetch/checkout 预算（源码顺序 60/30/60）；6s 会让真实仓库 prepare 必失败'),
    'routers/execute.py::_requirement_key::split::maxsplit': ((1,),
        'requirements 解析只按第一个版本符切分；0 会让 key 退化为整串、包级覆盖失效'),
    'sandbox.py::CPU_HARD_LIMIT_GRACE_SECONDS': (10,
        '软限到硬限的收尾窗口；过小任务来不及 flush 终态、过大让 CPU 限失效'),
    'scheduler.py::PULL_REQUEST_DEADLINE_SECONDS': (45.0,
        'pull 单轮总截止线（R18/task-71）；R17 的 50s 上界与 node PULL_STALL_TIMEOUT_MS '
        '45s 对齐：必须 > 单次 httpx read 35s 且 < 50s，否则慢 connect+read 可到 55–70s'),
    'scheduler.py::_PULL_DUPLICATE_WINDOW_SECONDS': (30.0,
        'pull 载荷去重窗；过小会让同一载荷被重复执行、过大让合法重投被跳过'),
    'scheduler.py::_pull_once::request_with_self_heal::timeout': ((35,),
        'pull 长轮询超时；必须大于服务端 hold（30s），3.5s 会变成空转'),
    'scheduler.py::_send_heartbeat::request_with_self_heal::timeout': ((5,),
        '心跳 HTTP 超时；0.5s 会让心跳全失败、执行器被标离线'),
    'scheduler.py::get_http_client::AsyncClient::timeout': ((10.0,),
        'admin 客户端默认超时；1s 会让所有 admin 调用失败'),
    'task_launcher.py::EXIT_BAD_SPEC': (127,
        'launcher 规格错误退出码；父进程据此分类失败原因（shell 约定 127）'),
    'task_launcher.py::EXIT_LAUNCH_FAILED': (126,
        'launcher 启动失败退出码；父进程据此分类失败原因（shell 约定 126）'),
    'zip_safety.py::MAX_NESTING_DEPTH_CEILING': (16,
        '嵌套 zip 深度上限；与 node zip-guard.ts 的 16 同源，无界会让嵌套炸弹通过'),
    'zip_safety.py::NESTED_PROBE_MAX_BYTES': (67108864,
        '嵌套探测字节上限 64MiB；无界会 OOM'),
    'zip_safety.py::ZipLimits.max_entries': (10000,
        'zip 条目数上限；无界等于允许条目爆炸（node 同值 10_000）'),
    'zip_safety.py::ZipLimits.max_file_bytes': (536870912,
        '单条目解压上限 512MiB；与 node 同值'),
    'zip_safety.py::ZipLimits.max_nesting_depth': (1,
        '默认主动探测嵌套深度；与 node ZIP_GUARD_DEFAULT_LIMITS 同值'),
    'zip_safety.py::ZipLimits.max_ratio': (100,
        'zip 压缩比上限；无界等于关闭 zip 炸弹防线（node 同值 100）'),
    'zip_safety.py::ZipLimits.max_total_uncompressed_bytes': (1073741824,
        '整包解压上限 1GiB；与 node 同值'),
}

#: B 档：键 → (不变量, 依据)。不变量形态：
#:   ('range', lo, hi)                  值必须落在 [lo, hi]
#:   ('lte_key', other_key)           值必须 ≤ 另一个登记项的值
#:   ('node', rel, name, scale)      必须 == node 同名常量 / scale
#:   ('node_regex', rel, pattern, scale) 必须 == node 该正则捕获值 / scale
TIER_B: dict[str, tuple[tuple, str]] = {
    'artifacts.py::ARTIFACT_RETRY_MAX_ATTEMPTS': (('node', 'src/artifacts.ts', 'ARTIFACT_RETRY_MAX_ATTEMPTS', 1),
        '重试次数，只影响重试预算内的尝试次数；与 node 同名常量一致（3）'),
    'artifacts.py::ARTIFACT_UPLOAD_CONCURRENCY': (('node', 'src/artifacts.ts', 'ARTIFACT_UPLOAD_CONCURRENCY', 1),
        '上传并发度，只影响吞吐与在飞连接数；必须与 node 同名常量一致（4）'),
    'auth.py::_TOKEN_CONFLICT_BACKOFF_BASE_SECONDS': (('node', 'src/middleware/auth.ts', 'TOKEN_CONFLICT_BACKOFF_BASE_MS', 1000),
        '409 冲突指数退避基准：过小会打爆 admin、过大拖慢自愈；必须与 node 同值（30s）'),
    'auth.py::_TOKEN_CONFLICT_BACKOFF_MAX_SECONDS': (('node', 'src/middleware/auth.ts', 'TOKEN_CONFLICT_BACKOFF_MAX_MS', 1000),
        '409 退避上限：必须 ≥ 基准且与 node 同值（10min），否则退避永不到顶或提前封顶'),
    'auth.py::_TOKEN_FETCH_BACKOFF_SECONDS': (('node', 'src/middleware/auth.ts', 'TOKEN_FETCH_BACKOFF_MS', 1000),
        'token 拉取失败后的静默窗：过小使每个入站请求都阻塞在 10s 拉取上；与 node 同值（30s）'),
    'config.py::Settings.disk_cleanup_initial_delay_seconds': (('lte_key', 'config.py::Settings.disk_cleanup_interval_seconds'),
        '首次清扫延迟必须 < 清扫周期，否则首轮永远排在下一轮之后'),
    'config.py::Settings.disk_cleanup_interval_seconds': (('range', 3600, 86400),
        '磁盘清扫周期；过小造成 IO 抖动、过大使回收滞后'),
    'config.py::Settings.disk_cleanup_ttl_days': (('lte_key', 'config.py::DEAD_LETTER_TTL_MAX_DAYS'),
        '工作目录保留天数；R19/task-79 起上界不再是「365 天以内随你配」而是**死信对账窗口**'
        '（admin terminal-states 只回查 30d）——必须 ≤ DEAD_LETTER_TTL_MAX_DAYS，'
        '否则死信活过查询窗、永远对不上账；下界 1 由 config.py 的 validator 钳制（0/负值→1）'),
    'config.py::Settings.disk_critical_percent': (('range', 51, 100),
        '磁盘临界水位；必须 > warn 且 ≤100'),
    'config.py::Settings.disk_warn_percent': (('range', 50, 99),
        '磁盘告警水位；过低会频繁误报、过高失去预警意义'),
    'config.py::Settings.heartbeat_interval_seconds': (('node_regex', 'src/config.ts', "HEARTBEAT_INTERVAL_SECONDS',\\s*([0-9_]+)", 1),
        '心跳间隔；必须 5..60s 且与 node 默认一致（30），否则被 admin stale 判定误杀'),
    'config.py::Settings.interpreter_download_concurrency': (('range', 1, 8),
        '解释器下载并发；必须 ≥1（0 会死锁）且 ≤8（池卷 IO 上限）'),
    'config.py::Settings.max_concurrent_tasks': (('node_regex', 'src/config.ts', "MAX_CONCURRENT_TASKS',\\s*([0-9_]+)", 1),
        '并发上限；必须落在 1..MAX_RUNNING_EXECUTION_IDS 且与 node 默认值一致（10）'),
    'config.py::Settings.task_memory_watchdog_interval_ms': (('node_regex', 'src/config.ts', "TASK_MEMORY_WATCHDOG_INTERVAL_MS'?\\s*\\|\\|\\s*'([0-9_]+)'", 1),
        '内存看门狗采样间隔；与 node 默认一致（2000ms），过小会忙轮询'),
    'config.py::Settings.uv_cache_ttl_days': (('range', 0, 365),
        'uv 缓存条目 TTL；0=关闭是合法哨兵，>365 近似不回收'),
    'config_pull.py::CONFIG_RETRY_THROTTLE_MS': (('node', 'src/pull.ts', 'CONFIG_RETRY_THROTTLE_MS', 1),
        '配置拉取失败冷却窗；R14/task-53 定夺：两端同一对端点（GET /executors/config + 本地 '
        '/config/reload）、同一触发条件（configVersion 不一致）⇒ 语义等价，与 node 同值 30s。'
        '过小会打爆 admin、过大拖慢配置生效'),
    'interpreters.py::DISCOVERY_CACHE_TTL_SECONDS': (('range', 30, 600),
        '探测缓存 TTL；必须覆盖一个心跳周期（30s），否则每次心跳都 spawn uv'),
    'interpreters.py::_kill_process_tree::run::timeout': (('range', 1, 60),
        'taskkill 为最佳努力：需有限（0 = 立刻放弃，杀不干净）且不过长（拖住下载路径）'),
    'interpreters.py::_run_uv_sync::communicate::timeout': (('range', 1, 30),
        '树杀后回收 uv 子进程的等待上限；过小留僵尸、过大让超时收尾挂死'),
    'lib/log_page_index.py::LOG_PAGE_CHECKPOINT_LINES': (('node', 'src/log-page-index.ts', 'LOG_PAGE_CHECKPOINT_LINES', 1),
        '日志分页检查点粒度；只影响翻页 IO，与 node 同值 500'),
    'log_stream_pusher.py::MAX_PUSH_ATTEMPTS': (('node', 'src/log-stream-pusher.ts', 'MAX_PUSH_ATTEMPTS', 1),
        '同一片的重试次数；只影响推送韧性，与 node 同值 3'),
    'main.py::_RE_REGISTER_BACKOFF_SECONDS': (('range', 1, 600),
        '重注册退避窗；过小会在 admin 故障时形成注册风暴、过大推迟自愈'),
    'main.py::notify_offline::post::timeout': (('range', 1, 30),
        '停机离线通知为尽力而为；需有限（否则拖住停机）且不过小（否则通知必失败）'),
    'pkg_cache.py::_STALE_PART_TTL_SECONDS': (('range', 3600, 604800),
        '半成品 .part 清理门龄；必须大于最长下载耗时且小于一周'),
    'routers/execute.py::CALLBACK_FILE_MAX_RETRIES': (('node', 'src/callback.ts', 'CALLBACK_FILE_MAX_RETRIES', 1),
        '回调文件重放轮次；只影响重放时长，与 node 同值 150'),
    'routers/execute.py::CALLBACK_REPLAY_BACKOFF_BASE_SECONDS': (('node', 'src/callback.ts', 'CALLBACK_REPLAY_BACKOFF_BASE_MS', 1000),
        '重放退避基准；R14/task-53 定夺：两端重放同一个 POST /executions/callback、同一 150 轮 / '
        'cap 600s 预算 ⇒ 语义等价，与 node 同值 5s（旧注释「node 无门控、每秒重发」是 E-05 之前的'
        '过期描述）。过小会持续顶住恢复中的 admin 回调桶、过大拖长恢复'),
    'routers/execute.py::CALLBACK_REPLAY_BACKOFF_MAX_SECONDS': (('node', 'src/callback.ts', 'CALLBACK_REPLAY_BACKOFF_MAX_MS', 1000),
        '重放退避上限；与 node 同值 600s'),
    'routers/execute.py::CALLBACK_RETRY_ATTEMPTS': (('range', 1, 10),
        '实时回调重试次数；≥1（0 = 一次都不重试）且不宜过大（拖住回调线程）'),
    'routers/execute.py::CALLBACK_RETRY_BASE_DELAY_SECONDS': (('range', 0.1, 60),
        '实时回调退避基准；过小会打爆 admin、过大让单次失败拖住回调线程'),
    'routers/execute.py::CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS': (('range', 0.1, 60),
        '落盘回调的重放扫描周期；过小形成空转轮询、过大推迟重放'),
    'routers/execute.py::DEAD_LETTER_MAX_LOOKBACK_SECONDS': (('range', 3600, 7776000),
        '死信回看窗口；必须覆盖最长重放周期且 ≤90 天'),
    'routers/execute.py::DEAD_LETTER_MAX_REQUEUES': (('node', 'src/callback.ts', 'DEAD_LETTER_MAX_REQUEUES', 1),
        '死信重投次数；与 node 同值 3，改大变成无限重投'),
    'routers/execute.py::DEAD_LETTER_RECONCILE_INTERVAL_SECONDS': (('node', 'src/callback.ts', 'DEAD_LETTER_RECONCILE_INTERVAL_MS', 1000),
        '死信对账周期；与 node 同值 10min'),
    'routers/execute.py::DEAD_LETTER_RECONCILE_LIMIT': (('node', 'src/callback.ts', 'DEAD_LETTER_RECONCILE_LIMIT', 1),
        '死信对账单批上限；与 node 同值 500'),
    'routers/execute.py::DEAD_LETTER_SINCE_SKEW_SECONDS': (('node', 'src/callback.ts', 'DEAD_LETTER_SINCE_SKEW_MS', 1000),
        '死信查询时钟偏移窗；与 node 同值 5min，过小会漏查导致死信永不回收'),
    'routers/execute.py::TASK_LOCK_IDLE_RECYCLE_SECONDS': (('node', 'src/task-worker.ts', 'IDLE_RECYCLE_MS', 1000),
        '任务锁空闲回收窗；与 node 同值 5min，过小会把在用锁摘除（并发重复执行）'),
    'routers/execute.py::_FLUSH_ON_EXIT_TIMEOUT_SECONDS': (('range', 0.1, 10),
        '收尾日志 flush 的等待上限；过小会截断最后一批日志、过大让任务收尾最多多等 10s'),
    'routers/execute.py::_is_bare_git_repo::run::timeout': (('range', 1, 60),
        '本地 git 元数据探测（rev-parse）超时；过小会把完好缓存误判为非 bare'),
    'routers/execute.py::_kill_process_tree_sync::run::timeout': (('range', 1, 60),
        '同步树杀（taskkill）超时；过小杀不干净、过大让 kill 路径挂死'),
    'routers/execute.py::run_task::wait_for::timeout': (('range', 1, 30),
        '任务结束后的收尾等待（两处同值）'),
    'routers/health.py::READY_RESOURCE_LIMIT_PERCENT': (('range', 50, 100),
        '就绪判定的资源水位；过低会永不就绪、过高会过载接单'),
    'routers/health.py::_check_admin_api::get::timeout': (('range', 1, 30),
        '就绪探针访问 admin 的超时；过小会把慢 admin 误判为不可达（执行器永不就绪）'),
    'sandbox.py::CPU_CONCURRENCY_ALLOWANCE': (('range', 1, 64),
        'CPU 时间预算的并发系数；≥1 且防过大'),
    'sandbox.py::CPU_LIMIT_MARGIN_SECONDS': (('range', 1, 600),
        'CPU 软限相对墙钟的余量'),
    'scheduler.py::_HEARTBEAT_CPU_SAMPLE_INTERVAL_SECONDS': (('range', 0.1, 5),
        '心跳 CPU 采样间隔（阻塞采样）；过小抖动、过大拖慢心跳'),
    'scheduler.py::_PULL_EMPTY_BACKOFF_MAX_SECONDS': (('node_regex', 'src/config.ts', "PULL_IDLE_BACKOFF_MAX_MS',\\s*([0-9_]+)", 1000),
        '空轮退避上限；与 node 默认 1s 同值'),
    'scheduler.py::_PULL_EMPTY_BACKOFF_MIN_SECONDS': (('node_regex', 'src/config.ts', "PULL_IDLE_BACKOFF_MIN_MS',\\s*([0-9_]+)", 1000),
        '空轮退避下限；与 node 默认 200ms 同值'),
    'scheduler.py::_PULL_ERROR_BACKOFF_BASE_SECONDS': (('node_regex', 'src/config.ts', "PULL_ERROR_BACKOFF_BASE_MS',\\s*([0-9_]+)", 1000),
        'pull 错误退避基准；与 node 默认 500ms 同值，过小热循环'),
    'scheduler.py::_PULL_ERROR_BACKOFF_MAX_SECONDS': (('node_regex', 'src/config.ts', "PULL_ERROR_BACKOFF_MAX_MS',\\s*([0-9_]+)", 1000),
        'pull 错误退避上限；与 node 默认 30s 同值'),
    'scheduler.py::_send_heartbeat::wait_exponential::max': (('range', 1, 60),
        '心跳重试的指数退避上限；≥1（否则退避退化）且不过大（否则心跳长期停摆）'),
    'task_memory_watchdog.py::DEFAULT_INTERVAL_MS': (('node_regex', 'src/config.ts', "TASK_MEMORY_WATCHDOG_INTERVAL_MS'?\\s*\\|\\|\\s*'([0-9_]+)'", 1),
        '看门狗默认采样间隔；与 node 默认 2000ms 同值'),
    'task_memory_watchdog.py::MIN_INTERVAL_MS': (('range', 50, 2000),
        '采样间隔下限；过小会退化成忙轮询饿死事件循环（详见模块注释）'),
}

#: C 档：键 → 为什么可以不钉（只影响程度/离散度/IO 次数，无判定后果）。
TIER_C: dict[str, str] = {
    'artifacts.py::ARTIFACT_RETRY_JITTER_RATIO': '抖动系数：只改变退避的离散度，不改变任何判定边界；node 同为 0.2',
    'artifacts.py::_CHUNK': '上传读块大小：只影响系统调用次数与吞吐，无行为后果',
    'config.py::Settings.callback_logs_max_chars': '回调日志截断长度：只影响保留的日志量，最终载荷仍被 CALLBACK_LOGS_ADMIN_MAX_CHARS（A 档）硬截断',
    'config.py::Settings.task_cpu_limit_seconds': '0 = 按墙钟推导 CPU 限制的哨兵，非独立预算',
    'config.py::Settings.task_nproc_limit': '0 = 不设 nproc 上限的哨兵',
    'config.py::Settings.uv_cache_max_mb': '0 = 关闭体积上限的哨兵，非执行路径预算',
    'lib/log_page_index.py::_READ_CHUNK_BYTES': '读块大小：只影响系统调用次数',
    'main.py::wait_for_tasks::sleep::arg0': '停机等待轮询间隔：只影响停机收敛速度，不影响是否收敛',
    'routers/execute.py::DEAD_LETTER_COUNT_CACHE_TTL_SECONDS': '死信计数缓存 TTL：只影响管理视图新鲜度，不参与执行判定',
    'routers/execute.py::_LOG_FLUSH_EVERY_LINES': '日志批量落盘行数：只影响写盘频率，flush 时机由其它路径保证',
    'scheduler.py::_PULL_EMPTY_ROUND_FAST_SECONDS': '空轮快慢阈值：只影响选哪种退避时长',
    'scheduler.py::_PULL_ERROR_BACKOFF_JITTER_RATIO': '抖动系数：只改变退避离散度',
    'scheduler.py::_VERSION_DRIFT_WARN_INTERVAL_SECONDS': '版本漂移告警节流：只影响日志频率',
    'scheduler.py::_send_heartbeat::wait_random::max': '心跳重试抖动跨度：只改变重试时刻的离散度（防惊群），不改变重试次数或成败',
    'zip_safety.py::_CHUNK_SIZE': 'zip 读写块大小：只影响系统调用次数',
    'zip_safety.py::_GIB': '单位换算常量（1GiB）；所有派生上限已由 A 档逐值钉住',
    'zip_safety.py::_MIB': '单位换算常量（1MiB）；所有派生上限已由 A 档逐值钉住',
}
