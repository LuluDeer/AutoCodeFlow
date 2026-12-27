import os
import stat
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from artifacts import is_safe_execution_id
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
    # Strict fullmatch whitelist guard + explicit '..' rejection (rejects '..',
    # '/', '\\', trailing '\n', etc.).
    if '..' in execution_id or not is_safe_execution_id(execution_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='无效的 executionId')

    base = Path(settings.work_dir).resolve()
    # Keep exec_dir and log_file UNRESOLVED so leaf symlinks are never dereferenced
    # before reaching O_NOFOLLOW (resolving log_file previously bypassed _open_log_read's
    # O_NOFOLLOW on symlinks targeting another file inside base).
    exec_dir = base / execution_id
    try:
        dir_st = os.lstat(exec_dir)
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')
    if stat.S_ISLNK(dir_st.st_mode) or not stat.S_ISDIR(dir_st.st_mode):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')

    log_file = exec_dir / f'{execution_id}.log'
    try:
        leaf_st = os.lstat(log_file)
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')
    if stat.S_ISLNK(leaf_st.st_mode) or not stat.S_ISREG(leaf_st.st_mode):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')

    # Verify the leaf via O_NOFOLLOW + fstat(S_ISREG) and confirm exec_dir identity
    # before handing the unresolved path to page_log_lines (whose _open_log_read
    # also enforces O_NOFOLLOW).
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    try:
        fd = os.open(log_file, flags)
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')
    try:
        fst = os.fstat(fd)
        cur_dir_st = os.lstat(exec_dir)
        if (
            not stat.S_ISREG(fst.st_mode)
            or stat.S_ISLNK(cur_dir_st.st_mode)
            or not stat.S_ISDIR(cur_dir_st.st_mode)
            or (cur_dir_st.st_dev, cur_dir_st.st_ino) != (dir_st.st_dev, dir_st.st_ino)
        ):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')
    finally:
        os.close(fd)

    try:
        window, total, has_more = page_log_lines(log_file, fromLine, limit)
    except OSError:
        # 打开阶段被 O_NOFOLLOW 拒绝（ELOOP），或检查后文件被删除/替换：
        # 与「日志文件不存在」同一对外语义（404），不把路径细节回显给调用方。
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='日志文件不存在')
    result = LogsResponse(lines=window, totalLines=total, hasMore=has_more)
    # A3：再让**生成的** LogsResponse 过一遍（与 executor-node 同源、forbid 额外键）——
    # 本地 response_model 管序列化，生成物管「两侧形状不漂移」，缺字段/改字段名在此抛错。
    ProtocolLogsResponse.model_validate(result.model_dump())
    return result
