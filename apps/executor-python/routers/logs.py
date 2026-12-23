from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from auth import verify_token
from config import settings
from lib.log_page_index import page_log_lines
# A3（kill/logs 契约化）：出参契约（由 protocol.json 生成，勿手改产物）
from generated.protocol_schemas import LogsResponse as ProtocolLogsResponse

router = APIRouter()


class LogsResponse(BaseModel):
    lines: list[str]
    totalLines: int
    hasMore: bool


@router.get(
    '/logs/{execution_id}',
    response_model=LogsResponse,
    dependencies=[Depends(verify_token)],
)
def get_execution_logs(
    execution_id: str,
    fromLine: int = Query(default=0, ge=0),
    limit: int = Query(default=500, ge=1, le=2000),
) -> LogsResponse:
    # Path traversal guard: reject IDs that contain '..' or path separators
    if '..' in execution_id or '/' in execution_id or '\\' in execution_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='无效的 executionId')
    base = Path(settings.work_dir).resolve()
    # B-05: log is written inside the execution's work subdirectory by execute.py
    log_file = (base / execution_id / f'{execution_id}.log').resolve()
    # N5: `startswith(str(base))` 缺路径分隔符——`/data/tasks` 会放行兄弟目录
    # `/data/tasks-evil/...`（`work_dir/<id>` 预置成指向该目录的软链即可触发）。
    # `is_relative_to` 按路径组件比较（等价于 `base + os.sep` 前缀），且已
    # 对两侧 resolve，软链逃逸同样被挡。Python 3.9+（本包 3.12）。
    if not log_file.is_relative_to(base):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='无效的 executionId')

    if not log_file.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')

    # E-21（DEEP_REVIEW 0ef3bbe）：旧实现 read_text().splitlines() 把整份日志（上限
    # 64MB，MAX_LOG_FILE_BYTES）每请求全量读入内存并 splitlines（~3x 峰值内存）。
    # 随后改成按行流式迭代，解决了内存，但**仍是每页整文件扫描**（totalLines 要精确）。
    #
    # Round 4 task-21：与 node `log-page-index.ts` 同款的行索引（lib/log_page_index.py）
    # ——首建索引一次顺序扫描，之后每页从最近检查点起读（最多多读 500 行），文件
    # 追加时只扫新增字节。行切分语义与旧实现逐行一致（见该模块与
    # tests/test_logs.py 的 contract 向量对拍）。
    try:
        window, total, has_more = page_log_lines(log_file, fromLine, limit)
    except OSError:
        # 打开阶段被 O_NOFOLLOW 拒绝（ELOOP），或 exists() 检查后文件被删除：
        # 与「日志文件不存在」同一对外语义（404），不把路径细节回显给调用方。
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')
    result = LogsResponse(lines=window, totalLines=total, hasMore=has_more)
    # A3：再让**生成的** LogsResponse 过一遍（与 executor-node 同源、forbid 额外键）——
    # 本地 response_model 管序列化，生成物管「两侧形状不漂移」，缺字段/改字段名在此抛错。
    ProtocolLogsResponse.model_validate(result.model_dump())
    return result
