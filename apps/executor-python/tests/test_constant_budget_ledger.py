"""R13 · task-50：**常量预算的系统性守卫**（元守卫 + A 档表驱动 + B 档不变量）。

## 为什么是「元守卫」而不是 70 条断言

Round 12 的变异普查里，「常量预算」这一类 127/192 存活（66.1%，六类最差）。
根因是结构性的：70 个站点大多是**模块级常量**，import 期求值，coverage 的行
上下文里不出现；现有用例几乎都用 `monkeypatch.setattr(module, 'CONST', 0.05)`
去**驱动分支**，于是「超时分支通不通」被钉住了，「真实预算是多少」没人管——
300 改成 30 照样全绿。

逐个补 70 条 `assert CONST == N` 只能治标，且每改一个常量就要改一条断言、
没人知道为什么是这个数。本文件的解法是三层：

1. **`test_every_numeric_constant_is_registered`（元守卫）**——AST 扫全仓所有
   模块级数值常量、不可变值对象的字段默认值、调用点的数值预算实参，断言每一条
   都在 `constant_budget_ledger.py` 的 A/B/C 登记表里。**新增一个没人钉的常量
   ⇒ 直接红**。这是唯一能覆盖「以后」的判据。
2. **A 档表驱动**——一张表列出「常量 → 期望真实值 → 依据」，逐项 `assert`。
   改常量必须改表，且必须把依据一起改；不可能悄悄漂移。
3. **B 档不变量**——不钉具体值，只钉 `≥1` / 区间 / 上界 / **跨端一致**
   （与 executor-node 同名常量比对，沿用 R11 已建立的跨端断言形态）。

## 判据自证（反证）

* 删掉登记表任意一条 ⇒ 元守卫红（扫描到但未登记）；
* 改掉 A 档某个真实值（如 `UV_PIP_TIMEOUT_SECONDS` 300→30）⇒ A 档用例红。

## C 档为什么不钉

C 档只影响「程度」不影响「判定」：抖动系数、日志截断长度、读块大小、派生单位。
它们的失效不会产生错误结果，只会让某个量变快/变慢，且都已被同模块的 A 档上限
兜住（例如 `Settings.callback_logs_max_chars` 最终仍被 A 档的
`CALLBACK_LOGS_ADMIN_MAX_CHARS` 硬截断）。逐条理由见登记表的 `TIER_C`。
"""
from __future__ import annotations

import ast
import importlib
import re
import sys
from pathlib import Path

import pytest

_APP_DIR = Path(__file__).resolve().parents[1]
if str(_APP_DIR) not in sys.path:  # 与 test_file_lock_wiring 同款（pytest 从 tests/ 起跑）
    sys.path.insert(0, str(_APP_DIR))

from tests.constant_budget_ledger import TIER_A, TIER_B, TIER_C  # noqa: E402
_REPO_ROOT = _APP_DIR.parents[1]
_NODE_ROOT = _REPO_ROOT / 'apps' / 'executor-node'

#: 扫描范围：产品代码全部 .py，排除测试、虚拟环境、缓存与**生成代码**。
#: `generated/` 是协议生成的（由契约测试与跨端生成器守），不属于手写预算。
_SKIP_PARTS = {'tests', '.venv', '__pycache__', 'generated', '.pytest_cache',
               'node_modules', '.git'}
_NAME_RE = re.compile(r'_?[A-Z][A-Z0-9_]*$')
_BUDGET_KWARGS = ('timeout', 'max', 'maxsplit', 'limit', 'depth', 'retries',
                  'attempts')
#: 位置参数形态的预算：`await asyncio.sleep(2)` 之类。
_POSITIONAL_BUDGET_CALLEES = {'sleep'}


# ---------------------------------------------------------------------------
# 扫描器：与登记表键一一对应
# ---------------------------------------------------------------------------

def _fold(node: ast.AST, env: dict[str, object]):
    """常量折叠：只认字面量、同模块已登记的常量名、四则运算。

    不足以求值就返回 None（例如 `os.environ.get(...)`）——这类不是「数值常量」，
    不在本守卫的判据范围内。
    """
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) \
            and not isinstance(node.value, bool):
        return node.value
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        v = _fold(node.operand, env)
        return -v if v is not None else None
    if isinstance(node, ast.Name):
        return env.get(node.id)
    if isinstance(node, ast.BinOp):
        a, b = _fold(node.left, env), _fold(node.right, env)
        if a is None or b is None:
            return None
        try:
            if isinstance(node.op, ast.Add):
                return a + b
            if isinstance(node.op, ast.Sub):
                return a - b
            if isinstance(node.op, ast.Mult):
                return a * b
            if isinstance(node.op, ast.Div):
                return a / b
            if isinstance(node.op, ast.FloorDiv):
                return a // b
            if isinstance(node.op, ast.Pow):
                return a ** b
        except Exception:  # noqa: BLE001 - 除零/溢出都当作「非常量」
            return None
    return None


def _is_immutable_value_class(cls: ast.ClassDef) -> bool:
    """类体字段默认值只有「不可变值对象」才算常量。

    * `@dataclass(frozen=True)`（如 `zip_safety.ZipLimits`）—— 安全上限，
      改一个字段就是改一条红线；
    * pydantic 模型（如 `config.Settings`）—— 部署默认值。

    可变 dataclass（如 `lib/log_page_index._FileIndex`）的字段默认值是可写
    状态，不是常量，不能要求登记。
    """
    for dec in cls.decorator_list:
        if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Name) \
                and dec.func.id == 'dataclass':
            for kw in dec.keywords:
                if kw.arg == 'frozen' and isinstance(kw.value, ast.Constant) \
                        and kw.value.value is True:
                    return True
        if isinstance(dec, ast.Name) and dec.id == 'dataclass':
            return False
    for base in cls.bases:
        name = base.id if isinstance(base, ast.Name) else (
            base.attr if isinstance(base, ast.Attribute) else '')
        if name in ('BaseSettings', 'BaseModel'):
            return True
    return False


def _product_files() -> list[Path]:
    out = []
    for path in sorted(_APP_DIR.rglob('*.py')):
        rel_parts = path.relative_to(_APP_DIR).parts[:-1]
        if any(p in _SKIP_PARTS for p in rel_parts):
            continue
        out.append(path)
    return out


def scan_constants() -> dict[str, object]:
    """扫出「模块级数值常量」与「不可变值对象字段默认值」的键 → 折叠值。"""
    found: dict[str, object] = {}
    for path in _product_files():
        rel = path.relative_to(_APP_DIR).as_posix()
        try:
            tree = ast.parse(path.read_text(encoding='utf-8'))
        except SyntaxError:  # pragma: no cover - 语法错误会先被 pytest 收集炸掉
            continue
        env: dict[str, object] = {}
        for node in tree.body:
            if isinstance(node, (ast.Assign, ast.AnnAssign)):
                target = node.targets[0] if isinstance(node, ast.Assign) else node.target
                if not isinstance(target, ast.Name) or not _NAME_RE.match(target.id):
                    continue
                value = _fold(node.value, env)
                if value is None:
                    continue
                env[target.id] = value
                found[f'{rel}::{target.id}'] = value
        for cls in [n for n in tree.body if isinstance(n, ast.ClassDef)]:
            if not _is_immutable_value_class(cls):
                continue
            class_env = dict(env)
            for node in cls.body:
                if isinstance(node, (ast.Assign, ast.AnnAssign)):
                    target = node.targets[0] if isinstance(node, ast.Assign) else node.target
                    if not isinstance(target, ast.Name):
                        continue
                    value = _fold(node.value, class_env)
                    if value is None:
                        continue
                    class_env[target.id] = value
                    found[f'{rel}::{cls.name}.{target.id}'] = value
    return found


def scan_call_sites() -> dict[str, tuple]:
    """扫出调用点上的数值预算实参（`timeout=` / `max=` / `maxsplit=` …）。

    同一键出现多次时聚合成有序元组——例如 `_git_checkout_to_locked` 里的
    60/30/60 三条 `_run_prepare_cmd(timeout=…)`。多个不同的值本身就是被钉住
    的事实（「源码里恰好是这三档」），不是噪声。
    """
    found: dict[str, list] = {}
    for path in _product_files():
        rel = path.relative_to(_APP_DIR).as_posix()
        try:
            tree = ast.parse(path.read_text(encoding='utf-8'))
        except SyntaxError:  # pragma: no cover
            continue
        parents: dict[ast.AST, ast.AST] = {}
        for parent in ast.walk(tree):
            for child in ast.iter_child_nodes(parent):
                parents[child] = parent
        for call in ast.walk(tree):
            if not isinstance(call, ast.Call):
                continue
            func = call.func
            callee = func.id if isinstance(func, ast.Name) else (
                func.attr if isinstance(func, ast.Attribute) else '?')
            cursor, func_name = call, '<module>'
            while cursor in parents:
                cursor = parents[cursor]
                if isinstance(cursor, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    func_name = cursor.name
                    break
            for kw in call.keywords:
                if kw.arg not in _BUDGET_KWARGS:
                    continue
                value = _fold(kw.value, {})
                if value is None:
                    continue
                key = f'{rel}::{func_name}::{callee}::{kw.arg}'
                found.setdefault(key, []).append(value)
            if callee in _POSITIONAL_BUDGET_CALLEES and call.args:
                value = _fold(call.args[0], {})
                if value is not None:
                    key = f'{rel}::{func_name}::{callee}::arg0'
                    found.setdefault(key, []).append(value)
    return {k: tuple(sorted(v)) for k, v in found.items()}


def scan_all() -> dict[str, object]:
    """登记表键空间 = 常量 ∪ 调用点。"""
    merged: dict[str, object] = dict(scan_constants())
    merged.update(scan_call_sites())
    return merged


def _registry() -> dict[str, str]:
    """键 → 档位（'A' / 'B' / 'C'）。"""
    out = {}
    for key in TIER_A:
        out[key] = 'A'
    for key in TIER_B:
        out[key] = 'B'
    for key in TIER_C:
        out[key] = 'C'
    return out


# ---------------------------------------------------------------------------
# ① 元守卫：每一条数值常量都必须在登记表里
# ---------------------------------------------------------------------------

def test_every_numeric_constant_is_registered():
    """**元守卫**：新增数值常量/预算实参却不登记 ⇒ 红。

    这是本轮的核心判据——它不针对某 70 个已知站点，而是覆盖「以后又加一个
    没人钉的常量」这种情形。反证：删掉登记表里任意一条 ⇒ 本用例红。
    """
    scanned = scan_all()
    registry = _registry()

    unregistered = sorted(set(scanned) - set(registry))
    assert not unregistered, (
        '以下数值常量/预算实参**没有登记**在 tests/constant_budget_ledger.py：\n'
        + '\n'.join(f'  {k} = {scanned[k]!r}' for k in unregistered)
        + '\n\n请按「改动后果」登记到 A（致错/安全，钉真实值）、'
          'B（性能/资源，钉不变量）或 C（纯调优，写明为什么可以不管）。'
    )


def test_registry_has_no_stale_entries():
    """反向：登记表里的键必须仍然存在（常量被删/改名 ⇒ 红，不留僵尸条目）。"""
    scanned = scan_all()
    stale = sorted(set(_registry()) - set(scanned))
    assert not stale, (
        '登记表里有**已不存在**的条目（常量被删或改名了？）：\n'
        + '\n'.join(f'  {k}' for k in stale)
    )


def test_registry_tiers_are_disjoint():
    """同一键不得同时出现在两个档位（否则「钉不钉」的语义自相矛盾）。"""
    overlap = (set(TIER_A) & set(TIER_B)) | (set(TIER_A) & set(TIER_C)) \
        | (set(TIER_B) & set(TIER_C))
    assert not overlap, f'同一键被登记到多个档位：{sorted(overlap)}'


def test_every_registry_entry_carries_a_rationale():
    """每条登记都必须写「依据」——改常量时唯一的说明书就是这一列。"""
    bad = []
    for key, (_spec, why) in list(TIER_A.items()) + list(TIER_B.items()):
        if not isinstance(why, str) or len(why.strip()) < 10:
            bad.append(key)
    for key, why in TIER_C.items():
        if not isinstance(why, str) or len(why.strip()) < 10:
            bad.append(key)
    assert not bad, f'以下登记项缺少可读依据：{sorted(bad)}'


# ---------------------------------------------------------------------------
# ② A 档：表驱动钉真实值
# ---------------------------------------------------------------------------

def _resolve(key: str):
    """把登记键解析成实际值。

    * ``file.py::CONST`` / ``file.py::Class.field`` —— import 模块后取属性；
    * ``file.py::func::callee::kw`` —— 调用点，返回扫描到的元组。
    """
    if key.count('::') >= 3:
        return scan_call_sites()[key]
    rel, name = key.split('::')
    module_name = rel[:-3].replace('/', '.')
    module = importlib.import_module(module_name)
    if '.' in name:
        class_name, field = name.split('.')
        cls = getattr(module, class_name)
        # pydantic 模型的字段默认值在 model_fields 里（类属性被移除）
        fields = getattr(cls, 'model_fields', None)
        if isinstance(fields, dict) and field in fields:
            return fields[field].default
        return getattr(cls, field)
    return getattr(module, name)


@pytest.mark.parametrize('key', sorted(TIER_A))
def test_tier_a_pins_the_real_value(key):
    """A 档：每个「会致错执行 / 安全问题」的常量都钉**真实值**。

    表驱动：常量名 → 期望值 → 依据 全在登记表一处。改常量必须改表，
    且必须同时解释依据为什么变了。
    """
    expected, rationale = TIER_A[key]
    actual = _resolve(key)
    assert actual == expected, (
        f'{key} 的真实值变了：期望 {expected!r}，实际 {actual!r}。\n'
        f'登记依据：{rationale}\n'
        '如果这是有意的改动，请一并更新 tests/constant_budget_ledger.py 的 '
        'TIER_A 条目与它的依据。'
    )


# ---------------------------------------------------------------------------
# ③ B 档：不变量（区间 / 上界 / 跨端一致）
# ---------------------------------------------------------------------------

def _eval_js_number(expr: str) -> float:
    """求值 TS 常量表达式（`512 * 1024 * 1024` / `10_000` / `5 * 60_000`）。

    只接受数字、下划线、括号与 `*` `+` `-`——不足以求值即断言失败，绝不 eval。
    """
    expr = expr.replace('_', '').strip()
    assert re.fullmatch(r'[0-9\s*+()\-]+', expr), f'不支持的 JS 数值表达式: {expr!r}'
    tree = ast.parse(expr, mode='eval')

    def ev(node):
        if isinstance(node, ast.Expression):
            return ev(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return node.value
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            return -ev(node.operand)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult):
            return ev(node.left) * ev(node.right)
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            return ev(node.left) + ev(node.right)
        raise AssertionError(f'不支持的 JS 表达式节点：{type(node).__name__}')

    return ev(tree)


def _node_const(rel: str, name: str) -> float:
    """读 executor-node 源码里的 `const NAME = <数值表达式>;`（只读，不执行）。"""
    source = (_NODE_ROOT / rel).read_text(encoding='utf-8')
    match = re.search(rf'(?:export\s+)?const\s+{re.escape(name)}\s*=\s*([^;]+);', source)
    assert match, f'{rel} 里找不到常量 {name}'
    return _eval_js_number(match.group(1))


def _node_env_default(rel: str, pattern: str) -> float:
    """读 executor-node env 解析里的默认值（`envInt('X', 10)` / `X || '2000'`）。"""
    source = (_NODE_ROOT / rel).read_text(encoding='utf-8')
    match = re.search(pattern, source)
    assert match, f'{rel} 里找不到匹配 {pattern!r} 的 env 默认值'
    return _eval_js_number(match.group(1))


def _check_invariant(key: str, spec: tuple) -> str:
    """返回违规说明；空串表示通过。"""
    actual = _resolve(key)
    kind = spec[0]
    if kind == 'range':
        _kind, low, high = spec
        if isinstance(actual, tuple):
            bad = [v for v in actual if not (low <= v <= high)]
            if bad:
                return f'{key} 的实参 {bad} 越界，要求全部落在 [{low}, {high}]'
            return ''
        if not (low <= actual <= high):
            return f'{key} = {actual!r} 越界，要求落在 [{low}, {high}]'
        return ''
    if kind == 'lte_key':
        other = _resolve(spec[1])
        if actual > other:
            return f'{key} = {actual!r} 必须 ≤ {spec[1]} = {other!r}'
        return ''
    if kind == 'node':
        _kind, rel, name, scale = spec
        expected = _node_const(rel, name) / scale
        if actual != expected:
            return (f'{key} = {actual!r} 与 executor-node 的 {name} = {expected!r} '
                    f'（{rel}，已按 {scale} 换算）不一致')
        return ''
    if kind == 'node_regex':
        _kind, rel, pattern, scale = spec
        expected = _node_env_default(rel, pattern) / scale
        if actual != expected:
            return (f'{key} = {actual!r} 与 executor-node 的 env 默认值 {expected!r} '
                    f'（{rel}）不一致')
        return ''
    raise AssertionError(f'未知的不变量形态：{kind!r}')


@pytest.mark.parametrize('key', sorted(TIER_B))
def test_tier_b_invariants_hold(key):
    """B 档：不钉具体值，只钉不变量（区间 / 上界 / 跨端一致）。

    这样「调优」仍然自由（0.5s→0.6s 不会红），但「退化」不行
    （退避基准→0 会热循环、并发度→0 会死锁、跨端漂移会让同一任务在两种
    执行器上表现不同）。
    """
    spec, rationale = TIER_B[key]
    problem = _check_invariant(key, spec)
    assert not problem, f'{problem}\n登记依据：{rationale}'


# ---------------------------------------------------------------------------
# ④ C 档：不钉，但必须写明「为什么可以不管」
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('key', sorted(TIER_C))
def test_tier_c_entries_document_why_no_guard_is_needed(key):
    """C 档不钉值，但每条都必须给出「无行为后果」的理由。

    这条用例的价值不在断言数值，而在于：想往 C 档塞东西的人必须先把
    「为什么改了也不会出错」写清楚。写不清楚 ⇒ 它其实属于 A 或 B。
    """
    reason = TIER_C[key]
    assert isinstance(reason, str) and len(reason.strip()) >= 10, (
        f'{key} 登记为 C 档但没有给出可读理由')
    # 判据自证：C 档的键必须真的能被扫描到（不能拿不存在的键占位）。
    assert key in scan_all(), f'{key} 不在扫描结果里（僵尸 C 档条目）'


# ---------------------------------------------------------------------------
# ⑤ 分档统计（把「三档各多少条」变成可复核的数字，而不是报告里的手写数）
# ---------------------------------------------------------------------------

def test_tier_counts_are_reported_and_consistent():
    """三档条数必须自洽，且 A/B 覆盖了 Round 12 存活站点的绝大多数。

    Round 12 的 127 个存活变异体落在 70 个站点上；这里的 A+B+C 就是那 70 个
    站点的**完整归属**——每个站点要么被钉真实值，要么被钉不变量，要么被
    明确判为「无行为后果」。不允许有第 4 种归宿。
    """
    scanned = scan_all()
    assert set(TIER_A) | set(TIER_B) | set(TIER_C) == set(scanned)
    assert len(TIER_A) >= 60, f'A 档只有 {len(TIER_A)} 条，疑似漏登记'
    assert len(TIER_B) >= 40, f'B 档只有 {len(TIER_B)} 条，疑似漏登记'
    # A 档必须显著多于「只为 Round 12 那几个」的量级：它是逐个钉的真实值。
    assert len(TIER_A) > len(TIER_C)


# ---------------------------------------------------------------------------
# ⑥ 可变状态变量的**初值**（不在元守卫的键空间里，必须单独钉）
#
# `auth.py::_token_conflict_interval_seconds` 是**小写可变状态**：它不是常量，
# 会被 `_record_token_conflict` 翻倍、被 `_clear_token_conflict` 复位。元守卫
# 按 `_?[A-Z][A-Z0-9_]*` 扫常量，**故意**不收它——把可变状态当常量登记会让
# 「复位到基准」这个语义变成一条假的硬编码断言。
#
# 但它的**初值**必须等于基准：Round 12 的变异体把 `30.0` 改成 `3.0`/`300.0`
# 全绿，因为没有任何用例检查「进程刚起来、还没发生任何冲突时的退避间隔」。
# 初值错的后果：首次 409 之后立刻重试（打爆 admin）或长时间静默（自愈变慢）。
# ---------------------------------------------------------------------------

def test_token_conflict_interval_starts_at_backoff_base():
    """409 冲突的**当前**退避间隔初值必须等于基准（首次冲突前没有历史可翻倍）。"""
    import auth

    auth.reset_conflict_state_for_test()
    assert auth._token_conflict_interval_seconds == auth._TOKEN_CONFLICT_BACKOFF_BASE_SECONDS
    # 绝对值也要钉住：基准是 30s（node TOKEN_CONFLICT_BACKOFF_BASE_MS/1000）。
    assert auth._token_conflict_interval_seconds == 30.0
    # 复位路径同样要回到基准（不只是模块 import 那一刻对）。
    # 注意：首次冲突只**锚定**在基准（`_registration_conflict` 由 False 变 True，
    # 走 else 分支取基准），第二次起才翻倍——这是与 node auth.ts 逐条对齐的语义。
    auth._record_token_conflict()
    assert auth._token_conflict_interval_seconds == 30.0, '首次冲突锚定在基准，不翻倍'
    auth._record_token_conflict()
    assert auth._token_conflict_interval_seconds == 60.0, '连续冲突必须指数退避'
    auth._clear_token_conflict()
    assert auth._token_conflict_interval_seconds == 30.0, '任何非 409 结果必须复位到基准'
