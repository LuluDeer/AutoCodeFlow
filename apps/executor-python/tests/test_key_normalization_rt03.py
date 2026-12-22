"""RT-03 回归锁：executionId / task.id 的「Windows 归一化键」并发判重（python 侧）。

Windows（及 macOS 默认大小写不敏感卷）上 ``abc`` / ``ABC`` / ``abc.`` 指向
同一个 ``<work_dir>/<id>`` 与 ``.venvs/<id>``；而 live 注册表 / per-task 锁按
原字符串为键。本文件钉住：
  * 纯函数 ``normalize_key_for_win32`` 与 node ``normalizePathKeyForWin32`` 同判据；
  * ``register_live_execution`` 对归一化后同名的 executionId / task_key 拒绝；
  * ``accept_execution`` 在登记前 400 拒绝，且不泄漏 live 条目/容量；
  * 原值相同的 task.id 仍按既有「同任务串行」语义放行；正常小写 id 仍通过。
"""
import pytest

from routers import execute as execute_module
from routers.execute import ExecuteRequest, ExecutionRejected
import scheduler as sched


class _FakeTaskHandle:
    def add_done_callback(self, cb):
        pass


@pytest.fixture
def fake_bg(monkeypatch):
    """把后台执行换成关闭协程的假任务（不真的跑 _run_and_callback）。"""
    saved_running = sched.running_count
    sched.running_count = 0
    created = []

    def fake_create_task(coro):
        created.append(coro)
        coro.close()
        return _FakeTaskHandle()

    monkeypatch.setattr(execute_module.asyncio, 'create_task', fake_create_task)
    yield created
    sched.running_count = saved_running


def _accept(execution_id, task):
    return execute_module.accept_execution(
        ExecuteRequest(executionId=execution_id, task=task)
    )


def test_normalize_key_for_win32_matches_node_rule():
    n = execute_module.normalize_key_for_win32
    assert n('abc') == 'abc'
    assert n('abc.') == 'abc'
    assert n('abc..') == 'abc'
    assert n('ABC') == 'abc'
    assert n('A1_b.c-d') == 'a1_b.c-d'
    assert n('a.b') == 'a.b'
    assert n('task-a-3.7') == 'task-a-3.7'
    # 小写 UUID 逐字节不变
    uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
    assert n(uuid) == uuid


def test_register_live_execution_rejects_normalized_execution_id_collisions():
    first = execute_module.register_live_execution('rt03-reg-abc')
    assert first is not None
    try:
        assert execute_module.register_live_execution('rt03-reg-abc.') is None
        assert execute_module.register_live_execution('RT03-REG-ABC') is None
        # 原值相同仍是既有重复领取守卫
        assert execute_module.register_live_execution('rt03-reg-abc') is None
        # 被拒不登记条目
        assert execute_module.list_active_execution_ids() == ['rt03-reg-abc']
    finally:
        execute_module.unregister_live_execution('rt03-reg-abc')
    # 释放后顺序使用变体仍允许（归一化只用于并发判重）
    again = execute_module.register_live_execution('rt03-reg-abc.')
    assert again is not None
    execute_module.unregister_live_execution('rt03-reg-abc.')


def test_register_live_execution_rejects_case_variant_task_key_but_allows_same():
    first = execute_module.register_live_execution(
        'rt03-reg-task-e1', task_key='rt03-reg-task'
    )
    assert first is not None
    try:
        # 不同原值、归一化后同名 ⇒ 共享 .venvs 目录却各持不同的锁 → 拒绝
        assert execute_module.register_live_execution(
            'rt03-reg-task-e2', task_key='RT03-REG-TASK'
        ) is None
        # 同原值 task key ⇒ 既有同任务串行语义（同一把 per-task 锁）→ 允许
        same = execute_module.register_live_execution(
            'rt03-reg-task-e3', task_key='rt03-reg-task'
        )
        assert same is not None
        assert same.task_id == 'rt03-reg-task'
        # 不同 task key 正常通过
        other = execute_module.register_live_execution(
            'rt03-reg-task-e4', task_key='rt03-other-task'
        )
        assert other is not None
        assert sorted(execute_module.list_active_execution_ids()) == [
            'rt03-reg-task-e1',
            'rt03-reg-task-e3',
            'rt03-reg-task-e4',
        ]
    finally:
        for eid in ('rt03-reg-task-e1', 'rt03-reg-task-e3', 'rt03-reg-task-e4'):
            execute_module.unregister_live_execution(eid)


def test_accept_execution_rejects_normalized_execution_id_collision(fake_bg):
    first = _accept(
        'rt03-acc-abc',
        {'id': 'rt03-acc-task-1', 'runtime': 'node', 'entrypoint': 'index.js'},
    )
    assert first['status'] == 'accepted'
    assert execute_module.execution_exists('rt03-acc-abc')

    for variant in ('rt03-acc-abc.', 'RT03-ACC-ABC'):
        with pytest.raises(ExecutionRejected) as excinfo:
            _accept(
                variant,
                {'id': 'rt03-acc-task-2', 'runtime': 'node', 'entrypoint': 'index.js'},
            )
        assert excinfo.value.status_code == 400
        assert '已在本执行器上活跃' in excinfo.value.detail
        assert execute_module.execution_exists(variant) is False

    # 被拒不泄漏 live 条目 / 不多占容量：只留下首个登记，running_count == 1
    assert execute_module.list_active_execution_ids() == ['rt03-acc-abc']
    assert sched.running_count == 1

    # 释放后顺序使用大小写/尾点变体仍允许（归一化只用于并发判重）
    execute_module.unregister_live_execution('rt03-acc-abc')
    after = _accept(
        'rt03-acc-abc.',
        {'id': 'rt03-acc-task-3', 'runtime': 'node', 'entrypoint': 'index.js'},
    )
    assert after['status'] == 'accepted'
    assert execute_module.execution_exists('rt03-acc-abc.') is True


def test_accept_execution_rejects_case_variant_task_id_collision(fake_bg):
    first = _accept(
        'rt03-acc-task-a',
        {'id': 'rt03-shared-task', 'runtime': 'node', 'entrypoint': 'index.js'},
    )
    assert first['status'] == 'accepted'

    with pytest.raises(ExecutionRejected) as excinfo:
        _accept(
            'rt03-acc-task-b',
            {'id': 'RT03-SHARED-TASK', 'runtime': 'node', 'entrypoint': 'index.js'},
        )
    assert excinfo.value.status_code == 400
    assert '归一化后同名' in excinfo.value.detail
    assert execute_module.execution_exists('rt03-acc-task-b') is False
    assert sched.running_count == 1

    # 原值相同 task.id：既有同任务串行语义 → 允许领取（同一把 per-task 锁）
    same = _accept(
        'rt03-acc-task-c',
        {'id': 'rt03-shared-task', 'runtime': 'node', 'entrypoint': 'index.js'},
    )
    assert same['status'] == 'accepted'
    assert sched.running_count == 2

    # 正常合法 id 不受影响
    other = _accept(
        'rt03-acc-task-d',
        {'id': 'rt03-other-task', 'runtime': 'node', 'entrypoint': 'index.js'},
    )
    assert other['status'] == 'accepted'
    assert sched.running_count == 3


def test_accept_execution_rejects_case_variant_fallback_task_key(fake_bg):
    # 空 task.id ⇒ 任务键回落 executionId（既有语义）
    first = _accept(
        'rt03-fb-abc',
        {'id': '', 'runtime': 'node', 'entrypoint': 'index.js'},
    )
    assert first['status'] == 'accepted'

    with pytest.raises(ExecutionRejected) as excinfo:
        _accept(
            'rt03-fb-other',
            {'id': 'RT03-FB-ABC', 'runtime': 'node', 'entrypoint': 'index.js'},
        )
    assert excinfo.value.status_code == 400
    assert '归一化后同名' in excinfo.value.detail
    assert execute_module.execution_exists('rt03-fb-other') is False
    assert sched.running_count == 1

    # executionId 允许尾点（task.id 不允许）：回退任务键的尾点同样折叠
    dotted = _accept(
        'rt03-fb-dot.',
        {'id': '', 'runtime': 'node', 'entrypoint': 'index.js'},
    )
    assert dotted['status'] == 'accepted'
    with pytest.raises(ExecutionRejected):
        _accept(
            'rt03-fb-dot-other',
            {'id': 'RT03-FB-DOT', 'runtime': 'node', 'entrypoint': 'index.js'},
        )
    assert execute_module.execution_exists('rt03-fb-dot-other') is False


def test_accept_execution_accepts_normal_lowercase_uuid(fake_bg):
    uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
    res = _accept(
        uuid,
        {
            'id': '3f2504e0-4f89-41d3-9a0c-0305e82c3302',
            'runtime': 'node',
            'entrypoint': 'index.js',
        },
    )
    assert res['status'] == 'accepted'
    assert execute_module.execution_exists(uuid) is True
    assert sched.running_count == 1
