"""SEC-02 续：secrets 键名闸的 **node ↔ python 可执行对等判据**（回归钉）。

## 为什么需要这个文件

``apps/executor-python/secret_env.py`` 与 ``apps/executor-node/src/secret-env.ts``
都自称「逐条对等」，但此前两侧各测各的：node 的 ``secret-env.spec.ts`` 与 python
的 ``test_secret_env.py`` 各自断言自己的期望值，**没有任何东西把两侧的判定放在
同一批语料上比一次**。历史上已经因此分叉过一次——python 的 ``$`` 匹配末尾换行，
放行 ``"FOO\\n"``，node 拒绝；同一份 secrets 在两端得到相反的注入结果（已用
``fullmatch`` 修，见 ``secret_env.py`` 的 Round6-P3-3 注释）。这类分叉会再发生，
所以把「对等」本身变成可执行判据：

1. **同一批语料**（``PARITY_CORPUS``）：每行 ``(name, node_expected, note)``，
   node 期望值不是猜的——来自 node 真实实现/其 spec/共享协议向量，并由下面
   两层独立 oracle 逐条交叉验证；
2. **node 侧 oracle ①（静态重建）**：从 node **真实源码**解析
   ``SAFE_SECRET_NAME_RE`` / ``RESERVED_SECRET_NAMES`` / ``...ENV_WHITELIST`` /
   两条前缀规则，对语料算出 node 判定。源码结构另有守卫（规则条数、正则原文、
   ``VIRTUAL_ENV`` 不得出现），node 一改规则本文件就转红、要求同步语料；
3. **node 侧 oracle ②（共享协议向量）**：
   ``packages/executor-protocol/protocol.json`` 的 ``secrets.vectors`` 是 node
   契约测试（``executor-protocol-contract.spec.ts``）对 node 真实实现逐条断言
   过的同一份向量，本文件断言语料覆盖它且结论一致；
4. **node 侧 oracle ③（真跑，可选）**：本机有 ``node`` +
   ``apps/executor-node/node_modules/ts-node`` 时，直接 ``require`` node 的
   ``src/secret-env.ts`` 跑同一批语料。CI 的 ``executor-python-test`` 只装
   python 依赖（不装 node_modules）⇒ 按设计 skip；静态重建 + 协议向量仍是
   硬闸，本地/装了 node 依赖的环境会额外真跑 node 实现。

## 已知差异显式登记（不是漏测）

* ``VIRTUAL_ENV``：**python 更严**（拒绝），node 放行。python 的
  ``_ENV_WHITELIST`` 转发 VIRTUAL_ENV（python 运行时专属），它属于本端平台
  变量；node 白名单没有这一项，故 node 的保留名集合里也没有它。python 侧刻意
  不把它并进 ``_RESERVED_SECRET_NAMES``（那是三端强制同集的集合，改它要连带
  admin/node 的 parity spec）。本文件把它登记为**唯一**已知不对称，并在
  ``test_registered_asymmetry_is_the_only_one`` 里证明「除此之外没有分叉」；
  node 侧补上这一条（或 protocol.json 登记为 runtimeOnly）后应删除该登记。
* 非字符串叶子值的序列化（``True`` → ``'True'`` vs node ``'true'``）：secrets
  叶子按契约是**字符串**（node secret-env.ts 注释原话），布尔/浮点只可能来自
  直连 ``/api/execute`` 的手工载荷；两侧判定（注入/跳过）一致，只是 JS
  ``String()`` 与 python ``str()`` 的字面不同。登记为契约外残差，见
  ``TestOutOfContractValues``，本批不修（单侧改无法收敛，且与「更严」无关）。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

import pytest

import secret_env as secret_env_module

from secret_env import (
    _RESERVED_SECRET_NAMES,
    _SAFE_SECRET_NAME_RE,
    inject_secret_env,
    is_injectable_secret_name,
)

_REPO_ROOT = Path(__file__).resolve().parents[3]
_NODE_APP = _REPO_ROOT / 'apps' / 'executor-node'
_NODE_SECRET_ENV = _NODE_APP / 'src' / 'secret-env.ts'
_NODE_ENV_WHITELIST = _NODE_APP / 'src' / 'env-whitelist.ts'
_NODE_SECRET_ENV_SPEC = _NODE_APP / 'src' / 'secret-env.spec.ts'
_NODE_EXECUTE_TS = _NODE_APP / 'src' / 'routes' / 'execute.ts'
_PROTOCOL_PATH = _REPO_ROOT / 'packages' / 'executor-protocol' / 'protocol.json'
_PY_EXECUTE = Path(__file__).resolve().parents[1] / 'routers' / 'execute.py'


# ---------------------------------------------------------------------------
# 语料：同一批名字，两侧必须给出同一个判定
#
# 每行 ``(name, node_expected, note)``。node 期望值的取证来源（逐条可查）：
#   * node 实现：src/secret-env.ts:40（正则）、:64-78（保留名集合）、
#     :81-88（isInjectableSecretName 的判定顺序）；
#   * node spec：src/secret-env.spec.ts:18-30（合法名）、:34-48（非法形状）、
#     :50-96（保留名/前缀）、:98-175（写入行为）；
#   * 共享向量：packages/executor-protocol/protocol.json 的 secrets.vectors
#     （node 契约测试对真实实现逐条断言过）。
# 本表由 ``TestNodeSideOracle`` 用「源码重建」与「协议向量」两层逐条复算，
# 任何一行与 node 现状不符都会转红。
# ---------------------------------------------------------------------------
PARITY_CORPUS: list[tuple[str, bool, str]] = [
    # ── 合法名：第三方 SDK 认的规范名必须能用 ──────────────────────────────
    ('FEISHU_APP_ID', True, '生产故障的原名（node spec:18-30）'),
    ('FEISHU_APP_SECRET', True, '生产故障的原名'),
    ('AWS_ACCESS_KEY_ID', True, 'boto3 认的规范名'),
    ('AWS_SECRET_ACCESS_KEY', True, 'boto3 认的规范名'),
    ('OPENAI_API_KEY', True, 'openai 认的规范名；协议向量 plain-sdk-name-injectable'),
    ('GITHUB_TOKEN', True, '常见 CI 凭据名'),
    ('MY_KEY_1', True, '数字/下划线在非首字符合法'),
    ('_private', True, '下划线开头合法'),
    ('_PRIVATE_TOKEN', True, '协议向量 underscore-leading-injectable'),
    ('lowercase_ok', True, '大小写敏感环境里小写名同样合法'),
    ('access_token', True, '任务书点名的正常名（OAuth 常见拼写）'),
    ('A', True, '最短合法名'),
    ('_', True, '单下划线合法'),
    ('__', True, '双下划线合法（注意：__proto__ 本身是原型语义键名，三端都拒绝，另列于下方）'),
    ('A1', True, '字母+数字'),
    ('_FOO', True, '下划线开头'),
    ('__FOO__', True, '下划线包围'),
    ('AUTOFLOW', True, '无下划线 → 不命中 AUTOFLOW_ 前缀（前缀规则不是「以 AUTOFLOW 开头」）'),
    ('A' * 10_000, True, '超长名：两侧都**没有**长度上限（与 params 的 64 上界刻意不同）'),

    # ── 近似拼写（保留名/前缀规则是**精确集合**与 **startswith**，不是子串匹配）──
    ('PATHX', True, '保留名是精确集合：PATHX 不是 PATH'),
    ('XPATH', True, '子串含 PATH 不等于保留名'),
    ('HOMEDRIVE2', True, '保留名精确匹配'),
    ('AUTOFLOWX', True, 'AUTOFLOW_ 前缀必须带下划线；AUTOFLOWX 不命中'),
    ('XAUTOFLOW_FOO', True, '前缀在开头才命中'),
    ('VIRTUAL_ENVX', True, 'python 的 VIRTUAL_ENV 规则是精确匹配（不是前缀）'),
    ('NPM_CONFIG_CACHE_EXTRA', True, '保留名精确匹配'),
    ('EXECUTOR_SHARED_TOKEN_X', True, '保留名精确匹配'),
    ('autoflow', True, '小写且无下划线 → 不命中 AUTOFLOW_ 前缀'),
    ('task_id', False, '保留名大小写不敏感：小写形态同样拒绝'),
    ('Task_Id', False, '混合大小写形态同样拒绝'),
    ('pythonx', False, 'PYTHON 前缀大小写不敏感'),

    # ── 保留名：执行器注入的任务作用域变量 + 环境白名单 + 执行器密钥 ─────────
    ('PATH', False, '保留名闸门的存在理由（node spec:51-54）'),
    ('Path', False, 'Windows 拼法：保留名按大写归一'),
    ('path', False, '小写形态同样拒绝'),
    ('HOME', False, '环境白名单透传的宿主变量'),
    ('TMPDIR', False, '协议向量 reserved-host-whitelist-TMPDIR'),
    ('NODE_PATH', False, '执行器注入 + 白名单双来源（集合去重）'),
    ('npm_config_cache', False, 'node 白名单里的小写条目——集合必须预大写，否则 NPM_CONFIG_CACHE 绕过'),
    ('NPM_CONFIG_CACHE', False, '小写条目的大写形态必须同样被拒'),
    ('ProgramData', False, 'Windows 白名单混合拼写'),
    ('PROGRAMDATA', False, '混合拼写的大写形态'),
    ('EXECUTION_ID', False, '任务作用域变量（覆盖会让回调/追踪静默失效）'),
    ('TASK_ID', False, '任务作用域变量'),
    ('TASK_NAME', False, '任务作用域变量'),
    ('EXECUTOR_SHARED_TOKEN', False, '执行器密钥，本就不该进子进程'),
    ('EXECUTOR_SECRET', False, '执行器密钥'),
    ('EXECUTION_CALLBACK_SECRET', False, '回调 HMAC 源密钥（N23）'),
    ('PYTHONIOENCODING', False, 'I18N-01 的编码开关，执行器必须独占（前缀规则）'),
    ('PYTHONUTF8', False, 'I18N-01 的编码开关'),
    ('PYTHONPATH', False, '解释器行为开关'),
    ('PYTHONHASHSEED', False, '解释器行为开关'),

    # ── 原型语义键名：三端同拒（python dict 本无问题，但判定必须一致）──────
    ('__proto__', False, '对象原型语义：node 普通对象赋值会被 Object.prototype setter 吞值；python/admin 同判拒绝'),
    ('constructor', False, '对象原型语义键名族，三端同判拒绝'),
    ('prototype', False, '对象原型语义键名族，三端同判拒绝'),

    # ── 前缀规则：AUTOFLOW_ 是 params 命名空间，PYTHON* 是解释器开关 ────────
    ('AUTOFLOW_', False, '只有前缀本身也拒绝（startswith）'),
    ('AUTOFLOW_MY_KEY', False, '协议向量 reserved-prefix-AUTOFLOW_'),
    ('autoflow_callback_token', False, '协议向量 reserved-prefix-AUTOFLOW-case-insensitive'),
    ('AUTOFLOW_CALLBACK_TOKEN', False, '平台回调令牌的命名空间，绝不能被 secret 抢占'),
    ('PYTHON', False, '前缀本身（startswith 不是完整枚举）'),
    ('PYTHONX', False, '协议向量 reserved-prefix-PYTHON-minimal：前缀即拒绝'),
    ('PYTHONIC', False, '前缀规则不区分「像不像真开关」'),

    # ── 非法形状：两侧同判拒绝（静默跳过 + warn，不抛错） ──────────────────
    ('', False, '协议向量 illegal-empty；空键名'),
    ('FOO\n', False, 'Round6-P3-3 历史缺陷载荷：旧 python 正则放行、node 拒绝'),
    ('FOO ', False, '尾随空格'),
    ('FOO\t', False, '尾随制表符'),
    ('FOO\r', False, '尾随 CR'),
    ('FOO\r\n', False, '尾随 CRLF'),
    ('\nFOO', False, '首部换行'),
    (' FOO', False, '首部空格'),
    ('FO\nO', False, '内嵌换行'),
    ('1FOO', False, '数字开头（环境变量名非法）'),
    ('1KEY', False, '数字开头'),
    ('FOO-BAR', False, '短横线'),
    ('MY-KEY', False, '短横线'),
    ('my.key', False, '点'),
    ('A.B', False, '协议向量 illegal-dot'),
    ('FOO=BAR', False, '等号：node spawn 构造 env 会直接抛错'),
    ('A=B', False, '协议向量 illegal-equals'),
    ('FOO BAR', False, '空格'),
    ('MY KEY', False, '协议向量 illegal-space'),
    ('$HOME', False, 'shell 展开符'),
    ('A/B', False, '斜杠（路径语义）'),
    ('KEY; rm -rf /', False, 'shell 注入形态'),
    ('名字', False, '非 ASCII：JS/Python 字符类都只含 ASCII'),
    ('FOO\x00', False, 'NUL：env 名不可能表达'),
    ('FOO\u2028', False, 'JS 行分隔符：无 m 标志时 $ 也不匹配它之前'),
    ('FOO\u00a0', False, '不换行空格：fullmatch/JS $ 都不放行'),
]

# 已知、有理由、且**只允许这些**的不对称：``(name, node_expected, python_expected, reason)``
KNOWN_ASYMMETRY: list[tuple[str, bool, bool, str]] = [
    (
        'VIRTUAL_ENV',
        True,
        False,
        'python 更严：VIRTUAL_ENV 在 python 的 _ENV_WHITELIST（routers/execute.py:1032）'
        '里是平台透传变量，被 secret 覆盖会让 sys.prefix/pip 目标指向错误环境；'
        'node 白名单无此项。python 刻意不并入 _RESERVED_SECRET_NAMES（三端强制同集），'
        '只在注入闸门单端拒绝。node 侧补上后删除本登记。',
    ),
    (
        'virtual_env',
        True,
        False,
        '大小写归一后同 VIRTUAL_ENV（python 用 upper() 查表，node 用 toUpperCase()）。',
    ),
    # 2026-12-07：原型语义键名（__proto__/constructor/prototype）已从本表删除——
    # 三端同批收敛为一致拒绝，不再是「node 更严」的单端差异；对应样本已并入
    # PARITY_CORPUS（期望 False）。若任一端回退，test_registered_asymmetry_is_the_only_one
    # 会把「未登记的两侧分叉」报红。
]

_CORPUS_BY_NAME: dict[str, bool] = {row[0]: row[1] for row in PARITY_CORPUS}
_ASYMMETRY_BY_NAME: dict[str, tuple[bool, bool]] = {
    row[0]: (row[1], row[2]) for row in KNOWN_ASYMMETRY
}


# ---------------------------------------------------------------------------
# node 源码解析（静态重建 oracle）
# ---------------------------------------------------------------------------


def _strip_comments(text: str) -> str:
    """剥掉 ``//`` 与 ``#`` 行注释：注释里有带引号的散文，不剥会被当成集合条目。"""
    return '\n'.join(
        line.split('//', 1)[0].split('#', 1)[0] for line in text.split('\n')
    )


def _extract_set_literal(src: str, from_index: int) -> list[str]:
    """抽出 ``from_index`` 之后第一个 ``{...}`` / ``[...]`` 字面量里的字符串条目。

    从 ``=`` 之后找括号：python 写法是 ``_RESERVED_SECRET_NAMES: Set[str] = {``，
    类型标注里的 ``[`` 在 ``{`` 之前，直接取「第一个括号」会截到 ``Set[str]``。
    """
    eq = src.index('=', from_index)
    search_from = eq + 1
    brace = src.find('{', search_from)
    bracket = src.find('[', search_from)
    candidates = [pos for pos in (brace, bracket) if pos != -1]
    assert candidates, '集合字面量不见了——源码结构变了就显式修守卫'
    start = min(candidates)
    open_ch, close_ch = ('{', '}') if src[start] == '{' else ('[', ']')
    depth = 0
    end = -1
    for i in range(start, len(src)):
        if src[i] == open_ch:
            depth += 1
        elif src[i] == close_ch:
            depth -= 1
            if depth == 0:
                end = i
                break
    assert end > start, '集合字面量未闭合——源码结构变了就显式修守卫'
    body = _strip_comments(src[start + 1:end])
    return re.findall(r"'([A-Za-z0-9_]+)'", body)


@lru_cache(maxsize=1)
def _node_reserved_literal_names() -> tuple[str, ...]:
    src = _NODE_SECRET_ENV.read_text(encoding='utf-8')
    decl = src.index('const RESERVED_SECRET_NAMES')
    names = _extract_set_literal(src, decl)
    assert len(names) >= 4, 'node 保留名集合解析为空——守卫失效，别静默通过'
    return tuple(names)


@lru_cache(maxsize=1)
def _node_env_whitelist_names() -> tuple[str, ...]:
    src = _NODE_ENV_WHITELIST.read_text(encoding='utf-8')
    decl = src.index('export const ENV_WHITELIST')
    names = _extract_set_literal(src, decl)
    assert len(names) >= 15, 'node ENV_WHITELIST 解析为空——守卫失效，别静默通过'
    return tuple(names)


@lru_cache(maxsize=1)
def _node_effective_reserved_names() -> frozenset[str]:
    """node 侧实际生效的保留名集合（含 ``...ENV_WHITELIST`` 展开，按大写归一）。"""
    src = _NODE_SECRET_ENV.read_text(encoding='utf-8')
    decl = src.index('const RESERVED_SECRET_NAMES')
    assert '...ENV_WHITELIST' in src[decl:decl + 1200], (
        'node 保留名集合不再展开 ENV_WHITELIST——本解析器必须同步，否则会漏掉白名单条目'
    )
    return frozenset(
        n.upper()
        for n in (*_node_reserved_literal_names(), *_node_env_whitelist_names())
    )


# node 的 SAFE_SECRET_NAME_RE 是 `^[A-Za-z_][A-Za-z0-9_]*$`。JS 的 `$`（无 m）
# 只匹配真末尾，等价于 python 的 `fullmatch`——这正是 Round6-P3-3 的教训
# （python 的 `$` 会匹配末尾换行之前，不能照抄）。故重建用 fullmatch。
_JS_SAFE_NAME_RE = re.compile(r'[A-Za-z_][A-Za-z0-9_]*')


@lru_cache(maxsize=1)
def _node_unsafe_object_keys() -> frozenset[str]:
    """R244：node 侧「原型语义键名」闸门（``UNSAFE_OBJECT_KEYS``，大写归一）。

    这一集合不是平台变量，而是对象原型语义闸门：普通对象上
    ``env['__proto__'] = v`` 会被 Object.prototype setter 吞掉（静默丢凭据）。
    python 是普通 dict、本无此问题，但三端必须同判（见 PARITY_CORPUS 的
    ``__proto__``/``constructor``/``prototype`` 三行，期望均为 False）。
    解析失败即说明 node 侧规则结构变了，必须同步本重建器与语料。
    """
    src = _NODE_SECRET_ENV.read_text(encoding='utf-8')
    decl = src.index('const UNSAFE_OBJECT_KEYS')
    names = _extract_set_literal(src, decl)
    assert len(names) == 3, (
        'node UNSAFE_OBJECT_KEYS 解析异常（期望 3 项：__proto__/constructor/prototype）——'
        '结构变了就显式修守卫，别静默通过'
    )
    return frozenset(n.upper() for n in names)


def _node_judgment(name: str) -> bool:
    """按 node 真实规则（src/secret-env.ts 的 isInjectableSecretName）重建的判定。"""
    if not isinstance(name, str):
        # node 的键来自 Object.entries（恒为 string）；非字符串键是契约外形态。
        return False
    if not _JS_SAFE_NAME_RE.fullmatch(name):
        return False
    upper = name.upper()
    if upper in _node_effective_reserved_names():
        return False
    if upper in _node_unsafe_object_keys():
        return False
    if upper.startswith('AUTOFLOW_'):
        return False
    if upper.startswith('PYTHON'):
        return False
    return True


def _short_id(name: str) -> str:
    """参数化用例 id：超长名/控制字符/空串不要污染 pytest 输出。"""
    if name == '':
        return "''"
    if len(name) <= 32 and name.isprintable():
        return name
    return f'{name[:12]!r}…(len={len(name)})'


# ---------------------------------------------------------------------------
# 语料自检：反永真 + 覆盖协议向量
# ---------------------------------------------------------------------------


class TestCorpusIsNotVacuous:
    def test_corpus_is_large_and_covers_both_directions(self):
        assert len(PARITY_CORPUS) >= 60
        assert any(node_expected for _, node_expected, _ in PARITY_CORPUS)
        assert any(not node_expected for _, node_expected, _ in PARITY_CORPUS)

    def test_corpus_has_no_duplicate_names(self):
        assert len(_CORPUS_BY_NAME) == len(PARITY_CORPUS), (
            '语料里出现重名行：后者会静默覆盖前者，导致「漏测」'
        )

    @pytest.mark.parametrize('required', [
        'access_token',          # 任务书点名的正常名
        'PATH',                  # 保留名
        'PYTHONIOENCODING',      # 前缀规则 + I18N-01
        'FOO\n',                 # 历史分叉载荷
        'FOO ',                  # 尾随空白
        '1FOO',                  # 数字开头
        'FOO-BAR',               # 短横线
        '',                      # 空串
        'A' * 10_000,            # 超长名
        'VIRTUAL_ENV',           # 已知不对称
    ], ids=['access_token', 'PATH', 'PYTHONIOENCODING', 'FOO_newline', 'FOO_space',
            '1FOO', 'FOO-BAR', 'empty', 'long_10000', 'VIRTUAL_ENV'])
    def test_required_shapes_are_present(self, required):
        all_names = set(_CORPUS_BY_NAME) | set(_ASYMMETRY_BY_NAME)
        assert required in all_names, f'语料缺少关键形状 {required!r}——回归钉会漏掉这一类'

    def test_corpus_covers_protocol_vectors_and_agrees_with_them(self):
        """协议向量是 node 契约测试断言过的同一份共享 SSOT。

        node 的 executor-protocol-contract.spec.ts 对 node 真实实现逐条断言
        protocol.json 的 secrets.vectors；本文件要求语料覆盖这些键，且
        node_expected 与向量一致——这是 node 期望值的第二个独立来源。
        """
        section = json.loads(_PROTOCOL_PATH.read_text(encoding='utf-8'))['secrets']
        assert section['onInvalidKey'] == 'skip-and-warn'
        assert section['onNullValue'] == 'skip-silently'
        assert section['injection'] == 'original-name'
        assert section['keyPattern'] == '^[A-Za-z_][A-Za-z0-9_]*$'
        # python 实现的正则必须等于协议 keyPattern 去掉锚点（用 fullmatch 判）。
        assert _SAFE_SECRET_NAME_RE.pattern == section['keyPattern'].strip('^$')

        vectors = section['vectors']
        assert len(vectors) >= 8
        for vec in vectors:
            key = vec['key']
            assert key in _CORPUS_BY_NAME, (
                f'协议向量 {vec["name"]!r}（key={key!r}）不在语料里——'
                '共享 SSOT 的向量必须被本文件覆盖'
            )
            assert _CORPUS_BY_NAME[key] is vec['injectable'], (
                f'语料与协议向量 {vec["name"]!r} 结论不一致'
            )


# ---------------------------------------------------------------------------
# node 侧 oracle：源码结构守卫 + 重建判定
# ---------------------------------------------------------------------------


class TestNodeSideOracle:
    def test_node_reserved_set_equals_python_reserved_set_exactly(self):
        """逐项 diff：只在 node 有 / 只在 python 有的保留名都必须为空。"""
        node = _node_effective_reserved_names()
        py = {n.upper() for n in _RESERVED_SECRET_NAMES}
        assert len(node) >= 30
        assert len(py) >= 30
        assert node - py == set(), f'只在 node 有的保留名：{sorted(node - py)}'
        assert py - node == set(), f'只在 python 有的保留名：{sorted(py - node)}'

    def test_python_reserved_entries_are_pre_uppercased(self):
        """python 集合字面量必须逐条预大写（查表用的是 upper()）。

        历史教训（见 secret_env.py:63-67 注释）：小写条目在 upper() 查表下等于
        不存在，大写形态会绕过闸门。node 靠构建时 .map(toUpperCase) 规避。
        """
        src = Path(secret_env_module.__file__).read_text(encoding='utf-8')
        decl = re.search(
            r'^_RESERVED_SECRET_NAMES\s*:\s*Set\[str\]\s*=\s*\{',
            src,
            re.MULTILINE,
        )
        assert decl is not None
        literal = _extract_set_literal(src, decl.start())
        assert len(literal) >= 30
        assert [n for n in literal if n != n.upper()] == []
        assert set(literal) == set(_RESERVED_SECRET_NAMES)

    def test_node_source_structure_markers(self):
        """node 规则形态守卫：一改规则本文件就转红（要求同步语料/重建器）。"""
        src = _NODE_SECRET_ENV.read_text(encoding='utf-8')
        # ① 正则原文逐字（无 m 标志、无其他修饰）
        assert re.search(
            r'const SAFE_SECRET_NAME_RE = /\^\[A-Za-z_\]\[A-Za-z0-9_\]\*\$/;',
            src,
        ), 'node 合法名正则变了——同步 _JS_SAFE_NAME_RE 与语料'
        # ② 保留名集合在构建时统一大写（npm_config_cache 类陷阱）
        assert re.search(r'\.map\(\(n\) => n\.toUpperCase\(\)\)', src)
        # ③ isInjectableSecretName 仍是「形状 → 保留名 → AUTOFLOW_ → PYTHON」四条
        marker = 'export function isInjectableSecretName'
        start = src.index(marker)
        brace = src.index('{', start)
        depth = 0
        body = ''
        for i in range(brace, len(src)):
            if src[i] == '{':
                depth += 1
            elif src[i] == '}':
                depth -= 1
                if depth == 0:
                    body = src[brace:i + 1]
                    break
        assert body, 'node isInjectableSecretName 函数体解析失败'
        assert body.count('return false;') == 4, (
            'node 判定规则条数变了（新增/删除了规则）——必须同步本文件语料与重建器'
        )
        assert 'SAFE_SECRET_NAME_RE.test(name)' in body
        assert 'RESERVED_SECRET_NAMES.has(upper)' in body
        assert "startsWith('AUTOFLOW_')" in body
        assert "startsWith('PYTHON')" in body
        # ④ VIRTUAL_ENV 不得出现在 node 的**判定函数体**里：出现即说明 node 已采纳
        #    该规则，本文件的「已知不对称」登记必须删除。
        #    （R244 起 node 源码的注释会解释「刻意不采纳」，故只能查函数体，不能查全文。）
        assert 'VIRTUAL_ENV' not in body, (
            'node 判定函数体出现 VIRTUAL_ENV——若 node 已补上这条规则，'
            '请删除 KNOWN_ASYMMETRY 里对应登记（届时两侧应完全同判）'
        )
        # ⑤ R244/2026-12-07：node 侧「原型语义键名」闸门（__proto__/constructor/
        #    prototype）——三端现已同判拒绝；标记消失说明规则被回退。
        assert 'UNSAFE_OBJECT_KEYS.has(upper)' in body, (
            'node 判定函数体缺少 UNSAFE_OBJECT_KEYS.has(upper) 闸门——'
            '三端同拒的原型语义键名规则可能回退'
        )

    def test_python_source_structure_markers(self):
        src = Path(secret_env_module.__file__).read_text(encoding='utf-8')
        # ① 正则不带锚点、且判定处用 fullmatch（Round6-P3-3 的修法本身）
        assert _SAFE_SECRET_NAME_RE.pattern == '[A-Za-z_][A-Za-z0-9_]*'
        assert not (_SAFE_SECRET_NAME_RE.flags & (re.MULTILINE | re.DOTALL))
        assert '_SAFE_SECRET_NAME_RE.fullmatch(' in src, (
            'python 判定必须用 fullmatch：match + `$` 会放行 "FOO\\n"（历史缺陷）'
        )
        # ② 单端更严的 VIRTUAL_ENV 规则必须在（否则 KNOWN_ASYMMETRY 与实测不符）
        assert "upper == 'VIRTUAL_ENV'" in src
        # ③ 原型语义键名闸门与 node/admin 同构（三端同拒，单独集合、不得混入保留名）
        assert re.search(
            r'^_UNSAFE_OBJECT_KEYS\s*:\s*Set\[str\]\s*=\s*\{', src, re.MULTILINE
        ), 'python 缺少 _UNSAFE_OBJECT_KEYS 集合声明'
        assert 'upper in _UNSAFE_OBJECT_KEYS' in src, (
            'python 判定未使用 _UNSAFE_OBJECT_KEYS——三端同拒的原型语义键名规则可能回退'
        )

    @pytest.mark.parametrize(
        'name,node_expected,note', PARITY_CORPUS, ids=[_short_id(r[0]) for r in PARITY_CORPUS]
    )
    def test_node_reconstruction_matches_expected(self, name, node_expected, note):
        assert _node_judgment(name) is node_expected, (
            f'node 侧期望值与本文件重建不一致（{note}）——node 规则或语料需要同步'
        )

    def test_node_reconstruction_of_known_asymmetry(self):
        for name, node_expected, _python_expected, _reason in KNOWN_ASYMMETRY:
            assert _node_judgment(name) is node_expected


# ---------------------------------------------------------------------------
# python 侧判定 == node 侧判定（本文件的核心断言）
# ---------------------------------------------------------------------------


class TestPythonMatchesNode:
    @pytest.mark.parametrize(
        'name,node_expected,note', PARITY_CORPUS, ids=[_short_id(r[0]) for r in PARITY_CORPUS]
    )
    def test_python_judgment_equals_node_expectation(self, name, node_expected, note):
        assert is_injectable_secret_name(name) is node_expected, (
            f'{name!r} 两侧判定分叉（{note}）：node={node_expected}，'
            f'python={is_injectable_secret_name(name)}'
        )

    def test_registered_asymmetry_is_the_only_one(self):
        """除 KNOWN_ASYMMETRY 登记项外，语料上不得有任何 node/python 判定分叉。"""
        names = list(_CORPUS_BY_NAME) + list(_ASYMMETRY_BY_NAME)
        observed = {
            name for name in names
            if _node_judgment(name) is not is_injectable_secret_name(name)
        }
        assert observed == set(_ASYMMETRY_BY_NAME), (
            f'出现未登记的两侧判定分叉：{sorted(observed - set(_ASYMMETRY_BY_NAME))}；'
            f'已登记但不再分叉（应删除登记）：{sorted(set(_ASYMMETRY_BY_NAME) - observed)}'
        )

    @pytest.mark.parametrize('name,node_expected,python_expected,reason', KNOWN_ASYMMETRY)
    def test_known_asymmetry_is_pinned_with_reason(
        self, name, node_expected, python_expected, reason
    ):
        assert _node_judgment(name) is node_expected
        assert is_injectable_secret_name(name) is python_expected
        assert reason.strip(), '已知不对称必须写明理由'

    def test_every_reserved_name_is_rejected_on_both_sides(self):
        """保留名集合逐项双向验证（不是只测 PATH 一个代表）。"""
        for name in _RESERVED_SECRET_NAMES:
            assert _node_judgment(name) is False, f'node 侧重建放行了保留名 {name!r}'
            assert is_injectable_secret_name(name) is False, f'python 侧放行了保留名 {name!r}'

    def test_every_node_whitelist_name_is_rejected(self):
        for name in _node_env_whitelist_names():
            assert is_injectable_secret_name(name) is False, (
                f'node 环境白名单变量 {name!r} 在 python 侧未被拒绝——大写归一漏了？'
            )

    def test_trailing_newline_is_the_historical_regression_class(self):
        """Round6-P3-3 的可执行反证：旧判据放行 "FOO\\n"，两端现在都拒绝。"""
        # 旧写法（python match + `$`）：`$` 匹配末尾换行之前 → 放行。
        assert re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', 'FOO\n') is not None
        # 现在：python fullmatch 拒绝；node 的 JS `$`（无 m）同样拒绝。
        assert is_injectable_secret_name('FOO\n') is False
        assert _node_judgment('FOO\n') is False


# ---------------------------------------------------------------------------
# 注入行为（inject_secret_env）对等
# ---------------------------------------------------------------------------


class TestInjectBehaviorParity:
    def test_injects_under_original_name_without_prefix(self):
        env = {}
        skipped = inject_secret_env(env, {
            'FEISHU_APP_ID': 'cli_abc',
            'FEISHU_APP_SECRET': 'sec_xyz',
        })
        assert skipped == []
        assert env == {'FEISHU_APP_ID': 'cli_abc', 'FEISHU_APP_SECRET': 'sec_xyz'}
        # 关键反证：不得出现带前缀的形态（node spec:98-110 同断言）。
        assert 'AUTOFLOW_FEISHU_APP_ID' not in env

    def test_skipped_names_match_node_spec_case(self):
        """与 node spec:127-142 同一载荷：被拒绝的键名进 skipped、不写 env。"""
        env = {}
        skipped = inject_secret_env(env, {
            'GOOD_KEY': 'v',
            'PATH': '/evil',
            'BAD-NAME': 'v',
            'AUTOFLOW_X': 'v',
            'PYTHONIOENCODING': 'latin-1',
        })
        assert sorted(skipped) == sorted(
            ['AUTOFLOW_X', 'BAD-NAME', 'PATH', 'PYTHONIOENCODING']
        )
        assert env == {'GOOD_KEY': 'v'}

    def test_skipped_list_preserves_insertion_order(self):
        """node 的 Object.entries 保持插入序；warn 文案里的键序必须同源。"""
        skipped = inject_secret_env({}, {
            'BAD-ONE': 'x',
            'PATH': 'x',
            'BAD-TWO': 'x',
        })
        assert skipped == ['BAD-ONE', 'PATH', 'BAD-TWO']

    def test_does_not_overwrite_platform_vars_already_set(self):
        """node spec:144-160 同款：保留名绝不能改写调用方已设的平台变量。"""
        env = {
            'PATH': '/usr/bin',
            'PYTHONIOENCODING': 'utf-8',
            'AUTOFLOW_CALLBACK_TOKEN': 'v1.exec-real-token',
        }
        inject_secret_env(env, {
            'PATH': '/evil',
            'PYTHONIOENCODING': 'latin-1',
            'AUTOFLOW_CALLBACK_TOKEN': 'stolen',
        })
        assert env['PATH'] == '/usr/bin'
        assert env['PYTHONIOENCODING'] == 'utf-8'
        assert env['AUTOFLOW_CALLBACK_TOKEN'] == 'v1.exec-real-token'

    def test_none_values_skipped_but_empty_string_written(self):
        env = {}
        skipped = inject_secret_env(env, {'A': None, 'B': '', 'C': 'ok'})
        assert skipped == []
        assert env == {'B': '', 'C': 'ok'}, (
            'None 跳过（不写 "None" 字面量），空串是合法值必须原样写入'
        )

    def test_string_values_are_byte_identical(self):
        """契约内（字符串叶子）的值必须逐字节一致——node 侧就是 String(str) 恒等。"""
        env = {}
        values = {
            'UNICODE': '凭据-🔑',
            'MULTILINE': 'line1\nline2\r\nline3',
            'LEADING_TRAILING_SPACE': '  padded  ',
            'QUOTES': '"\'`$HOME${X}',
            'LONG': 'x' * 100_000,
        }
        inject_secret_env(env, values)
        assert env == values

    @pytest.mark.parametrize('payload', [None, {}, [], 'not-an-object', 0])
    def test_non_object_payload_has_no_side_effect(self, payload):
        env = {'EXISTING': 'x'}
        assert inject_secret_env(env, payload) == []
        assert env == {'EXISTING': 'x'}

    def test_empty_key_name_is_skipped_not_written(self):
        env = {}
        skipped = inject_secret_env(env, {'': 'v', 'OK': 'v'})
        assert skipped == ['']
        assert env == {'OK': 'v'}

    def test_case_fold_duplicate_keys_are_both_injected(self):
        """同一 dict 里仅大小写不同的两个键：POSIX 环境名大小写敏感，两者都合法。

        node 侧同判（Object.entries 逐项、env 对象大小写敏感）。注意它们在
        **params 合并通道**会折叠成同一个 AUTOFLOW_FOO——那由 accept 期的
        EXEC-07 折叠冲突闸统一处理（两端同一实现），不在本函数职责内。
        """
        env = {}
        skipped = inject_secret_env(env, {'foo': 'a', 'FOO': 'b'})
        assert skipped == []
        assert env == {'foo': 'a', 'FOO': 'b'}

    def test_autoflow_namespace_is_disjoint_from_params_channel(self):
        """⑥ 边界：params 恒注入 AUTOFLOW_<KEY>，secret 原名通道拒绝该前缀。"""
        env = {}
        skipped = inject_secret_env(env, {
            'AUTOFLOW_FOO': 'shadow-attempt',
            'FOO': 'credential',
        })
        assert skipped == ['AUTOFLOW_FOO']
        assert env == {'FOO': 'credential'}

    def test_platform_vars_injected_after_secrets_in_both_executors(self):
        """⑧ 优先级：两侧都是 params → secrets → 平台变量，secret 不得覆盖平台变量。"""
        py_src = _PY_EXECUTE.read_text(encoding='utf-8')
        node_src = _NODE_EXECUTE_TS.read_text(encoding='utf-8')
        py_secret = py_src.index('inject_secret_env(env, req.secrets)')
        py_platform = py_src.index("env['AUTOFLOW_CALLBACK_TOKEN'] = callback_token")
        node_secret = node_src.index('injectSecretEnv(env, secrets)')
        node_platform = node_src.index("env['AUTOFLOW_CALLBACK_TOKEN'] = callbackToken")
        assert py_secret < py_platform, 'python：平台变量必须在 secrets 之后注入'
        assert node_secret < node_platform, 'node：平台变量必须在 secrets 之后注入'
        # params 通道先于 secrets（同名 secret 不可能通过 AUTOFLOW_ 前缀抢占）。
        assert py_src.index("env[f'AUTOFLOW_{k.upper()}']") < py_secret
        assert node_src.index('env[paramEnvKey(k)] = serializeParamEnvValue(v)') < node_secret


# ---------------------------------------------------------------------------
# 契约外残差：值序列化（登记，不修——见模块头注）
# ---------------------------------------------------------------------------


class TestOutOfContractValues:
    def test_boolean_value_serialization_is_a_registered_divergence(self):
        """``{"FLAG": true}``：两侧都注入，但 python 写 'True'、node 写 'true'。

        契约里 secrets 叶子是**字符串**（node secret-env.ts:109 注释），布尔只
        可能来自直连 /api/execute 的手工载荷；两侧「判定」一致（都注入），只是
        JS ``String()`` 与 python ``str()`` 的字面不同。单侧改无法收敛到「更严」
        （两侧都是宽容强转），故登记为契约外残差而非本批修复面；根治点是协议
        把 secrets 值收紧为 ``record<string, string>``（out of scope）。
        """
        env = {}
        inject_secret_env(env, {'FLAG': True})
        assert env['FLAG'] == 'True'
        # node 侧期望值不是猜的：node spec:112-117 显式断言 'true'。
        node_spec = _NODE_SECRET_ENV_SPEC.read_text(encoding='utf-8')
        assert "expect(env.FLAG).toBe('true')" in node_spec

    def test_int_value_is_identical(self):
        """整数是两侧唯一能逐字节一致的契约外标量（String(8080) == str(8080)）。"""
        env = {}
        inject_secret_env(env, {'PORT': 8080})
        assert env['PORT'] == '8080'


# ---------------------------------------------------------------------------
# oracle ③：真跑 node 实现（可选；CI 的 executor-python-test 不装 node 依赖）
# ---------------------------------------------------------------------------

_TS_NODE_REGISTER = _NODE_APP / 'node_modules' / 'ts-node' / 'register' / 'index.js'
_NODE_BIN = shutil.which('node')


def _live_skip_reason() -> str | None:
    if _NODE_BIN is None:
        return (
            'node 不在 PATH——CI 的 executor-python-test 只装 python 依赖；'
            '静态重建 + 协议向量仍是硬闸'
        )
    if not _TS_NODE_REGISTER.exists():
        return (
            'executor-node 的 ts-node 未安装（在 apps/executor-node 执行 npm ci 后'
            '本用例会直接 require node 的 src/secret-env.ts 真跑）'
        )
    return None


_LIVE_SKIP_REASON = _live_skip_reason()

_LIVE_PROBE_JS = """
const fs = require('fs');
const impl = require(NODE_IMPL_PATH);
const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
// R244：必须用 null-prototype —— 普通对象上 `judgments['__proto__'] = false` 会被
// Object.prototype setter 吞掉，探针会把「node 拒绝」报成「缺失（None）」，
// 与本文件要验证的残差同类。
const judgments = Object.create(null);
for (const name of input.names) judgments[name] = impl.isInjectableSecretName(name);
const env = {};
const skipped = impl.injectSecretEnv(env, input.secrets);
const envOutOfContract = {};
impl.injectSecretEnv(envOutOfContract, input.outOfContract);
const protoEnv = {};
const protoSkipped = impl.injectSecretEnv(protoEnv, JSON.parse('{"__proto__": "v", "OK": "x"}'));
process.stdout.write(JSON.stringify({
  judgments,
  env,
  skipped,
  envOutOfContract,
  protoKeys: Object.keys(protoEnv),
  protoSkipped,
}));
"""


@pytest.mark.skipif(_LIVE_SKIP_REASON is not None, reason=_LIVE_SKIP_REASON or '')
class TestLiveNodeImplementation:
    def test_live_node_implementation_agrees_with_python_and_static_oracle(self, tmp_path):
        names = list(_CORPUS_BY_NAME) + list(_ASYMMETRY_BY_NAME)
        in_contract = {
            'FEISHU_APP_ID': 'cli_abc',
            'GOOD_KEY': 'v',
            'EMPTY': '',
            'UNICODE': '凭据-🔑',
            'PATH': '/evil',
            'BAD-NAME': 'v',
            'AUTOFLOW_X': 'v',
            'PYTHONIOENCODING': 'latin-1',
            'NULL': None,
        }
        input_path = tmp_path / 'input.json'
        input_path.write_text(
            json.dumps(
                {
                    'names': names,
                    'secrets': in_contract,
                    'outOfContract': {'FLAG': True, 'FLOAT': 1e-7},
                },
                ensure_ascii=False,
            ),
            encoding='utf-8',
        )
        probe_path = tmp_path / 'probe.js'
        probe_path.write_text(
            _LIVE_PROBE_JS.replace(
                'NODE_IMPL_PATH', json.dumps(str(_NODE_SECRET_ENV))
            ),
            encoding='utf-8',
        )
        proc = subprocess.run(
            [str(_NODE_BIN), '--require', str(_TS_NODE_REGISTER), str(probe_path), str(input_path)],
            cwd=str(_NODE_APP),
            capture_output=True,
            text=True,
            timeout=180,
            env={**os.environ, 'TS_NODE_TRANSPILE_ONLY': '1'},
        )
        if proc.returncode != 0:
            # 环境问题（ts-node 与 node 版本不兼容等）≠ 判定失败：静态 oracle 仍
            # 是硬闸，这里显式 skip 而不是把环境噪声算成对等性回归。
            pytest.skip(f'node 探针无法运行（环境问题）：{proc.stderr[-800:]}')
        out = json.loads(proc.stdout)

        # ① 静态重建必须忠实于 node 真实实现（否则重建器本身是假 oracle）。
        live_mismatch = {
            name: (out['judgments'].get(name), _node_judgment(name))
            for name in names
            if out['judgments'].get(name) is not _node_judgment(name)
        }
        assert live_mismatch == {}, (
            f'静态重建与 node 真跑不一致：{live_mismatch}——本文件的重建器已失真'
        )

        # ② python 与 node 真跑：除已登记不对称外必须逐条同判。
        python_mismatch = {
            name: (out['judgments'][name], is_injectable_secret_name(name))
            for name in names
            if name not in _ASYMMETRY_BY_NAME
            and out['judgments'][name] is not is_injectable_secret_name(name)
        }
        assert python_mismatch == {}, f'python 与 node 真跑判定分叉：{python_mismatch}'

        # ③ 契约内写入行为逐字节一致。
        py_env: dict[str, str] = {}
        py_skipped = inject_secret_env(py_env, in_contract)
        assert out['env'] == py_env, '两侧注入的 env 不一致（契约内字符串叶子）'
        assert out['skipped'] == py_skipped, '两侧 skipped 清单/顺序不一致'

        # ④ null 值两侧都跳过（不写 "None"/"null" 字面量）。
        assert 'NULL' not in out['env']

        # ⑤ 契约外值序列化：登记差异（bool 'true' vs 'True'；float 1e-7 vs 1e-07）。
        env_extra: dict[str, str] = {}
        inject_secret_env(env_extra, {'FLAG': True, 'FLOAT': 1e-7})
        assert env_extra == {'FLAG': 'True', 'FLOAT': '1e-07'}
        assert out['envOutOfContract'] == {'FLAG': 'true', 'FLOAT': '1e-7'}, (
            'node 真跑的契约外值序列化与登记的期望不符（JS String() 语义变了？）'
        )

        # ⑥ 极端键名 __proto__：三端同拒（node 普通对象赋值会被 Object.prototype
        #    setter 吞值；python 虽能正常注入，但为三端一致也必须在闸门拒绝）。
        assert out['protoSkipped'] == ['__proto__'], (
            'node 未拒绝 __proto__——「静默丢凭据」残差可能回退'
        )
        assert out['protoKeys'] == ['OK']
        py_proto_env: dict[str, str] = {}
        py_proto_skipped = inject_secret_env(py_proto_env, {'__proto__': 'v', 'OK': 'x'})
        assert py_proto_skipped == ['__proto__'], (
            'python 未拒绝 __proto__——三端同拒的原型语义键名规则出现分叉'
        )
        assert py_proto_env == {'OK': 'x'}
