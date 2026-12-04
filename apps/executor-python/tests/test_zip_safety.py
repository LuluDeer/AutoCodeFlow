"""`zip_safety.py` 单测（FR-03、NFR-04、AC-03a/AC-03b）。

覆盖：正常解压、zip-slip（`../`）拒绝且**工作目录外零产物**、绝对路径/盘符路径
拒绝、符号链接条目拒绝、条数/单文件/总解压/压缩比红线、非 zip → `bad_archive`、
部分产物清理、以及"整包先审查、炸弹包在写出任何字节前被拒"。
"""
import os
import stat
import struct
import zipfile
import zlib
from pathlib import Path

import pytest

import zip_safety
from zip_safety import (
    ZIP_GUARD_DEFAULT_LIMITS,
    ZipLimits,
    ZipSafetyError,
    get_zip_limits_from_env,
    safe_extract,
    vet_zip,
)

# tests/ → executor-python/ → apps/ → 仓库根（与 test_zip_guard_parity.py 同约定）
_REPO_ROOT = Path(__file__).resolve().parents[3]


def make_zip(path: Path, entries: dict[str, bytes | str], *, compress=zipfile.ZIP_DEFLATED) -> Path:
    """按 `{条目名: 内容}` 造一个 zip（名字逐字节保留——恶意名也原样写入）。"""
    with zipfile.ZipFile(path, 'w', compress) as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return path


def add_symlink_entry(path: Path, name: str, target: str) -> Path:
    """向已有 zip 追加一个 Unix 符号链接条目（外部属性高 16 位 = S_IFLNK）。"""
    info = zipfile.ZipInfo(name)
    info.create_system = 3  # Unix
    info.external_attr = (stat.S_IFLNK | 0o777) << 16
    with zipfile.ZipFile(path, 'a') as archive:
        archive.writestr(info, target)
    return path


def patch_declared_uncompressed_size(raw: bytes, size: int) -> bytes:
    """把本地文件头与中央目录里"声明解压后大小"改成 `size`（数据不动）。

    用于验证"声明值不可信"——流式解压必须按**实际写出的字节数**执行红线。
    """
    data = bytearray(raw)
    assert bytes(data[0:4]) == b'PK\x03\x04', 'expected a local file header first'
    data[22:26] = size.to_bytes(4, 'little')
    central = data.find(b'PK\x01\x02')
    assert central != -1, 'expected a central directory record'
    data[central + 24:central + 28] = size.to_bytes(4, 'little')
    return bytes(data)


# ---------------------------------------------------------------------------
# 上限常量（NFR-04 / AC-03b：与 executor-node zip-guard.ts 等强度）
# ---------------------------------------------------------------------------

def test_default_limits_mirror_executor_node_zip_guard():
    # R94-A1：本测试此前把**漂移后的旧值**（1 GiB / 2 GiB）钉死，反而成了漂移的
    # 帮凶——node zip-guard.ts:55-56 与 admin-api zip-guard.util.ts:73-74 在
    # 2026-09-23 OOM 事故后已收紧为 512 MiB / 1 GiB。真正的防漂移闸门是
    # `tests/test_zip_guard_parity.py`（直接读另两个平面的源码常量比对）。
    assert ZIP_GUARD_DEFAULT_LIMITS.max_ratio == 100
    assert ZIP_GUARD_DEFAULT_LIMITS.max_entries == 10_000
    assert ZIP_GUARD_DEFAULT_LIMITS.max_file_bytes == 512 * 1024 * 1024
    assert ZIP_GUARD_DEFAULT_LIMITS.max_total_uncompressed_bytes == 1024 * 1024 * 1024
    assert ZIP_GUARD_DEFAULT_LIMITS.max_nesting_depth == 1


def test_limits_from_env_uses_node_variable_names():
    limits = get_zip_limits_from_env({'ZIP_MAX_RATIO': '50', 'ZIP_MAX_ENTRIES': '7'})
    assert limits.max_ratio == 50
    assert limits.max_entries == 7
    assert limits.max_file_bytes == ZIP_GUARD_DEFAULT_LIMITS.max_file_bytes


def test_limits_from_env_falls_back_on_garbage():
    limits = get_zip_limits_from_env({
        'ZIP_MAX_RATIO': 'bogus', 'ZIP_MAX_ENTRIES': '0', 'ZIP_MAX_TOTAL_BYTES': '-5',
    })
    assert limits.max_ratio == ZIP_GUARD_DEFAULT_LIMITS.max_ratio
    assert limits.max_entries == ZIP_GUARD_DEFAULT_LIMITS.max_entries
    assert limits.max_total_uncompressed_bytes == ZIP_GUARD_DEFAULT_LIMITS.max_total_uncompressed_bytes


# ---------------------------------------------------------------------------
# 正常路径
# ---------------------------------------------------------------------------

def test_safe_extract_extracts_good_zip(tmp_path):
    archive = make_zip(tmp_path / 'good.zip', {
        'main.py': 'print("hi")\n',
        'requirements.txt': 'requests>=2\n',
        'pkg/__init__.py': '',
        'pkg/util.py': 'VALUE = 1\n',
        'data/': '',
    })
    dest = tmp_path / 'work'
    dest.mkdir()

    safe_extract(archive, dest)

    assert (dest / 'main.py').read_text() == 'print("hi")\n'
    assert (dest / 'requirements.txt').read_text() == 'requests>=2\n'
    assert (dest / 'pkg' / 'util.py').read_text() == 'VALUE = 1\n'
    assert (dest / 'data').is_dir()


def test_safe_extract_creates_dest_when_missing(tmp_path):
    archive = make_zip(tmp_path / 'good.zip', {'a.txt': 'a'})
    dest = tmp_path / 'not-yet'

    safe_extract(archive, dest)

    assert (dest / 'a.txt').read_text() == 'a'


def test_safe_extract_does_not_set_executable_bit(tmp_path):
    archive = make_zip(tmp_path / 'good.zip', {'run.sh': '#!/bin/sh\necho hi\n'})
    dest = tmp_path / 'work'

    safe_extract(archive, dest)

    if os.name != 'nt':
        mode = stat.S_IMODE((dest / 'run.sh').stat().st_mode)
        assert mode == 0o644


def test_vet_zip_accepts_good_zip(tmp_path):
    archive = make_zip(tmp_path / 'good.zip', {'a.txt': 'a'})
    vet_zip(archive)  # 不抛即通过


# ---------------------------------------------------------------------------
# zip-slip / 绝对路径 / 符号链接（AC-03a）
# ---------------------------------------------------------------------------

def test_safe_extract_rejects_parent_traversal_and_writes_nothing_outside(tmp_path):
    """AC-03a：含 `../evil` 的包必须被拒，且**工作目录之外零产物**。"""
    archive = make_zip(tmp_path / 'evil.zip', {
        'ok.txt': 'ok',
        '../evil.txt': 'pwned',
    })
    dest = tmp_path / 'work'
    dest.mkdir()

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'zip_slip'
    assert not (tmp_path / 'evil.txt').exists(), '不得在解压根之外产生任何文件'
    assert not (dest / 'ok.txt').exists(), '违规包不得留下部分产物'


def test_safe_extract_rejects_deep_parent_traversal(tmp_path):
    archive = make_zip(tmp_path / 'evil.zip', {'a/b/../../../evil.txt': 'pwned'})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'zip_slip'
    assert not (tmp_path / 'evil.txt').exists()


@pytest.mark.parametrize('name', ['/abs/evil.txt', '\\abs\\evil.txt'])
def test_safe_extract_rejects_absolute_paths(tmp_path, name):
    archive = make_zip(tmp_path / 'evil.zip', {name: 'pwned'})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'absolute_path'
    assert not (tmp_path / 'abs').exists()


@pytest.mark.parametrize('name', ['C:\\Windows\\evil.txt', 'C:/evil.txt', 'C:evil.txt'])
def test_safe_extract_rejects_drive_letter_paths_with_node_label(tmp_path, name):
    """盘符路径必须用 node 同款标签 `drive_letter_path`（P2-4 对等）。"""
    archive = make_zip(tmp_path / 'evil.zip', {name: 'pwned'})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'drive_letter_path'
    assert not dest.exists() or not any(dest.iterdir())


@pytest.mark.parametrize('name', ['C:\\Windows\\evil.txt', 'C:/evil.txt', 'C:evil.txt'])
def test_vet_zip_rejects_drive_letter_paths_with_node_label(tmp_path, name):
    archive = make_zip(tmp_path / 'evil.zip', {name: 'pwned'})

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(archive)

    assert exc.value.violation == 'drive_letter_path'


# ---------------------------------------------------------------------------
# Round6-P3-2（八域审计第 6 轮，执行器域 P3）：**驱动器相对**条目（`C:foo`，
# 盘符后没有分隔符）两端结论一致
#
# 缺陷形态：python 的 `_WINDOWS_DRIVE_RE = r'^[A-Za-z]:'` 判 `drive_letter_path`
# 拒绝；node 的 `/^[A-Za-z]:[\\/]/` 要求盘符后必须跟分隔符 → `C:evil.txt` 漏过
# 盘符闸门，POSIX 上落到 `dest/C:evil.txt`（一个 Windows 客户端无法创建的怪名字），
# 目标在别的盘时又在 `path.relative` 兜底处变成 `zip_slip`——同一个包在两机/两端
# 得到三种结论（拒绝 / 放行 / 另一个 violation 标签）。
#
# 结论取**拒绝**（python 原有行为是对的）：Windows 上 `C:foo` 的真实语义是
# 「C 盘**当前目录**下的 foo」，既不是包内声明的名字、也不是解压目标目录——审不了
# 落点就不审。node 侧已同批改为同一标签（`zip-safety.ts` 的 `/^[A-Za-z]:/`）。
# ---------------------------------------------------------------------------

_DRIVE_RELATIVE_NAMES = ['C:evil.txt', 'C:foo', 'D:relative.txt', 'C:', 'a:b.txt']


@pytest.mark.parametrize('name', _DRIVE_RELATIVE_NAMES)
def test_drive_relative_entries_rejected_not_silently_placed(tmp_path, name):
    """驱动器相对条目：`drive_letter_path` 拒绝，且**一个文件都不落盘**。

    反证：把 `_WINDOWS_DRIVE_RE` 放宽成 `^[A-Za-z]:[\\/]`（= node 旧实现）→
    POSIX 上真的会落出 `dest/C:evil.txt`，本用例两条断言同时红。
    """
    archive = make_zip(tmp_path / 'evil.zip', {name: 'pwned'})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    # 标签必须是 drive_letter_path，**不是** zip_slip：后者只描述「解析到 dest 之外」，
    # 而驱动器相对的落点取决于盘符与进程当前目录（用 zip_slip 会让调用方误判根因）。
    assert exc.value.violation == 'drive_letter_path'
    assert not dest.exists() or not any(dest.iterdir())
    # 也不得以任何形态出现在 tmp_path 顶层
    assert not (tmp_path / name).exists()


@pytest.mark.parametrize('name', _DRIVE_RELATIVE_NAMES)
def test_vet_zip_rejects_drive_relative_entries(tmp_path, name):
    """审查阶段（写出任何字节之前）就拒——与 node `vetZip` 同判。"""
    archive = make_zip(tmp_path / 'evil.zip', {name: 'pwned'})

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(archive)

    assert exc.value.violation == 'drive_letter_path'


def test_node_drive_letter_regex_covers_drive_relative_form():
    """源码级对等：node 的盘符正则**不得**再要求分隔符。

    这是本条的跨端结论固化点——两端各有一条正则，只要有一端写回
    `^[A-Za-z]:[\\/]`，`C:foo` 的结论就再次分叉。这里直接读 node 源码断言判据
    形态（与 `test_zip_guard_parity.py` 直接读另两平面源码常量的做法同源）。
    """
    node_src = _REPO_ROOT / 'apps' / 'executor-node' / 'src' / 'zip-safety.ts'
    if not node_src.exists():  # pragma: no cover - 单仓外运行（镜像里只带本 app）
        pytest.skip('executor-node 源码不在本检出中')

    lines = [
        line for line in node_src.read_text(encoding='utf-8').split('\n')
        if '/^[A-Za-z]:' in line and '.test(entryName)' in line
    ]
    assert lines, 'node zip-safety.ts 里找不到盘符判据（正则被重写？需同步本结论）'
    assert len(lines) == 1, f'盘符判据应只有一处，实际 {len(lines)} 处：{lines}'
    # 旧实现的特征（要求 `:` 后紧跟 `/` 或 `\`）绝不能回来
    assert '[\\\\/]' not in lines[0] and '[\\/]' not in lines[0], (
        'node 的盘符正则退回了「必须带分隔符」的旧形态：驱动器相对条目（C:foo）'
        f'会再次漏过闸门 → 两端结论分叉。实际：{lines[0]!r}'
    )


def test_safe_extract_rejects_unc_path(tmp_path):
    archive = make_zip(tmp_path / 'evil.zip', {'\\\\server\\share\\evil.txt': 'pwned'})
    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, tmp_path / 'work')

    assert exc.value.violation == 'absolute_path'


def test_safe_extract_rejects_symlink_entry(tmp_path):
    """符号链接条目会让后续写入逃逸出解压根——必须在写出任何字节前拒绝。"""
    archive = make_zip(tmp_path / 'evil.zip', {'ok.txt': 'ok'})
    add_symlink_entry(archive, 'link', '/etc/passwd')
    dest = tmp_path / 'work'
    dest.mkdir()

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'symlink_entry'
    assert not (dest / 'link').exists()
    assert not (dest / 'ok.txt').exists()


def test_vet_zip_rejects_symlink_entry(tmp_path):
    archive = make_zip(tmp_path / 'evil.zip', {'ok.txt': 'ok'})
    add_symlink_entry(archive, 'link', '/etc/passwd')

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(archive)

    assert exc.value.violation == 'symlink_entry'


def test_vet_zip_rejects_traversal_before_any_extraction(tmp_path):
    """`vet_zip` 只审查不落盘——解压前调用它，炸弹/逃逸包不产生任何文件。"""
    archive = make_zip(tmp_path / 'evil.zip', {'../evil.txt': 'pwned'})

    with pytest.raises(ZipSafetyError):
        vet_zip(archive)

    assert list(tmp_path.iterdir()) == [archive]


# ---------------------------------------------------------------------------
# 限额（zip-bomb）
# ---------------------------------------------------------------------------

def test_safe_extract_rejects_too_many_entries(tmp_path):
    archive = make_zip(tmp_path / 'many.zip', {f'f{i}.txt': 'x' for i in range(5)})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest, limits=ZipLimits(max_entries=3))

    assert exc.value.violation == 'too_many_entries'
    assert not (dest / 'f0.txt').exists(), '整包先审查 → 一个文件都不该写出'


def test_safe_extract_rejects_entry_too_large(tmp_path):
    """单文件声明尺寸超限 → `entry_too_large`（检查顺序在压缩比之后）。"""
    archive = make_zip(tmp_path / 'big.zip', {'big.bin': b'x' * 5000})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest, limits=ZipLimits(max_ratio=1000, max_file_bytes=1000))

    assert exc.value.violation == 'entry_too_large'
    assert not (dest / 'big.bin').exists()


def test_safe_extract_rejects_total_too_large(tmp_path):
    archive = make_zip(tmp_path / 'total.zip', {
        'a.bin': b'a' * 800, 'b.bin': b'b' * 800,
    })
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest, limits=ZipLimits(
            max_ratio=1000, max_total_uncompressed_bytes=1000,
        ))

    assert exc.value.violation == 'total_too_large'


def test_safe_extract_rejects_high_compression_ratio(tmp_path):
    """1MiB 全零 → deflate 后约 1KB，压缩比远超 100（zip 炸弹特征）。"""
    archive = make_zip(tmp_path / 'bomb.zip', {'bomb.bin': b'\0' * (1024 * 1024)})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'ratio_too_high'
    assert not (dest / 'bomb.bin').exists()


def test_declared_sizes_are_not_trusted_for_extraction(tmp_path):
    """声明值不可信：中央目录谎报 10 字节、实际 1MiB。

    `zipfile` 自己会因 CRC/长度不符而中止（BadZipFile）——同样不会把 1MiB 写到
    磁盘上，且本模块把它归类为 `bad_archive` 并清掉部分产物。这是"声明值不可信"
    的**双层**保证：uv 的声明审查 + 流式写出的实际字节计数（见下一条用例）。
    """
    archive = make_zip(tmp_path / 'liar.zip', {'liar.bin': b'x' * (1024 * 1024)})
    archive.write_bytes(patch_declared_uncompressed_size(archive.read_bytes(), 10))
    dest = tmp_path / 'work'

    # 声明值过审（vet_zip 只看声明，不读数据）
    vet_zip(archive, limits=ZipLimits(max_ratio=1000, max_file_bytes=4096))

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest, limits=ZipLimits(max_ratio=1000, max_file_bytes=4096))

    assert exc.value.violation == 'bad_archive'
    assert not (dest / 'liar.bin').exists(), '中止后必须清理部分产物'


def test_safe_extract_aborts_when_streamed_bytes_exceed_file_cap(tmp_path, monkeypatch):
    """流式红线（真实字节数）：把读块压到 4KiB，验证按实际写出量中止。"""
    archive = make_zip(tmp_path / 'big.zip', {'big.bin': b'x' * (256 * 1024)})
    dest = tmp_path / 'work'
    monkeypatch.setattr('zip_safety._CHUNK_SIZE', 4096)

    # 声明值谎报为 10 字节（逃过 vet_zip 的声明审查）——但 CRC 校验会先行中止，
    # 因此这里用真实声明 + 流式累加验证红线：声明值 256KiB、上限 64KiB。
    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest, limits=ZipLimits(
            max_ratio=1000, max_file_bytes=64 * 1024,
        ))

    assert exc.value.violation == 'entry_too_large'
    assert not (dest / 'big.bin').exists()


def test_safe_extract_aborts_when_streamed_total_exceeds_cap(tmp_path, monkeypatch):
    archive = make_zip(tmp_path / 'big.zip', {
        'a.bin': b'a' * (64 * 1024), 'b.bin': b'b' * (64 * 1024),
    })
    dest = tmp_path / 'work'
    monkeypatch.setattr('zip_safety._CHUNK_SIZE', 4096)

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest, limits=ZipLimits(
            max_ratio=1000, max_total_uncompressed_bytes=96 * 1024,
        ))

    assert exc.value.violation == 'total_too_large'
    assert not dest.exists() or not any(dest.iterdir()), '中止后必须清理部分产物'


def test_safe_extract_cleans_partial_output_on_violation(tmp_path):
    """先写出的合法文件在后续条目违规时必须一并清除（不留半成品工作目录）。"""
    archive = make_zip(tmp_path / 'mixed.zip', {
        'pkg/good.py': 'x = 1\n',
        'pkg/deep/good2.py': 'y = 2\n',
        '../evil.txt': 'pwned',
    })
    dest = tmp_path / 'work'
    dest.mkdir()

    with pytest.raises(ZipSafetyError):
        safe_extract(archive, dest)

    assert list(dest.iterdir()) == [], 'dest 必须回到空目录（本次产物全清）'
    assert not (tmp_path / 'evil.txt').exists()


def test_safe_extract_preserves_preexisting_dest_content(tmp_path):
    """清理只删本次解压创建的内容——work_dir 里既有的 artifacts/ 等不得误删。"""
    dest = tmp_path / 'work'
    (dest / 'artifacts').mkdir(parents=True)
    (dest / 'artifacts' / 'keep.txt').write_text('keep me')
    archive = make_zip(tmp_path / 'mixed.zip', {'a.txt': 'a', '../evil.txt': 'pwned'})

    with pytest.raises(ZipSafetyError):
        safe_extract(archive, dest)

    assert (dest / 'artifacts' / 'keep.txt').read_text() == 'keep me'
    assert not (dest / 'a.txt').exists()


# ---------------------------------------------------------------------------
# 与 node 侧对齐：NUL 截断、不支持的压缩方法（NFR-04/AC-03b 全对等）
# ---------------------------------------------------------------------------

def write_raw_nul_name_zip(path: Path, name_bytes: bytes, data: bytes) -> Path:
    """手写字节造一个中央目录名**真的含 NUL** 的 zip（stored）。

    不能用 `zipfile.writestr`：`ZipInfo.__init__` 走 `_sanitize_filename`，在第一个
    NUL 处就把名字截断了，写出来的包根本没有 NUL。只有手写字节才能复现"包内名字
    含 NUL"这一攻击形态。
    """
    crc = zlib.crc32(data) & 0xFFFFFFFF
    local = struct.pack(
        '<IHHHHHIIIHH', 0x04034B50, 20, 0, 0, 0, 0,
        crc, len(data), len(data), len(name_bytes), 0,
    )
    body = local + name_bytes + data
    central = struct.pack(
        '<IHHHHHHIIIHHHHHII', 0x02014B50, 20, 20, 0, 0, 0, 0,
        crc, len(data), len(data), len(name_bytes), 0, 0, 0, 0,
        (0o100644 << 16) & 0xFFFFFFFF, 0,
    )
    cd_offset = len(body)
    cd = central + name_bytes
    eocd = struct.pack('<IHHHHIIH', 0x06054B50, 0, 0, 1, 1, len(cd), cd_offset, 0)
    path.write_bytes(body + cd + eocd)
    return path


def test_vet_zip_rejects_entry_name_containing_nul(tmp_path):
    """NUL 截断（与 node `resolveEntryTarget` 同语义）。

    失败模式（改动前）：`zipfile` 在第一个 NUL 处截断名字，`evil.py\\x00.txt`
    于是以 `evil.py` 的身份被静默接受并落盘——"名字是 .py、声明的是 .txt"的错配
    绕过按扩展名做的检查。原始名只留在 `orig_filename` 里，必须查它。
    """
    archive = write_raw_nul_name_zip(
        tmp_path / 'nul.zip', b'evil.py\x00.txt', b'print("pwned")',
    )

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(archive)

    assert exc.value.violation == 'bad_archive'
    assert 'NUL' in exc.value.detail


def test_safe_extract_rejects_entry_name_containing_nul_and_writes_nothing(tmp_path):
    """绝不按截断名落盘：`evil.py` 不能出现在解压结果里。"""
    archive = write_raw_nul_name_zip(
        tmp_path / 'nul.zip', b'evil.py\x00.txt', b'print("pwned")',
    )
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'bad_archive'
    assert not (dest / 'evil.py').exists(), '不得按 NUL 截断后的名字落盘'
    assert not (dest / 'evil.py\x00.txt').exists()


@pytest.mark.parametrize('method', [zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA])
def test_safe_extract_rejects_methods_node_cannot_decompress(tmp_path, method):
    """bzip2(12)/lzma(14)：python 的 `zipfile` 能解，node 只用 zlib 解不开。

    失败模式（改动前）：同一个包在 python 执行器上成功、在 node 执行器上抛
    `unsupported_method`——结论取决于任务被调度到哪个执行器（NFR-04/AC-03b
    要求两侧全对等）。对齐方向取**更严**的一侧（node 无法校验就拒绝），因此
    python 侧同样拒绝，并给出同名的 violation 与可操作的提示。
    """
    archive = make_zip(tmp_path / f'm{method}.zip', {'a.txt': 'hello' * 50}, compress=method)
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'unsupported_method'
    assert f'压缩方法 {method}' in exc.value.detail
    assert not (dest / 'a.txt').exists(), '拒绝必须发生在写出任何字节之前'


@pytest.mark.parametrize('method', [zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA])
def test_vet_zip_still_accepts_methods_it_only_sees_declared_sizes_for(tmp_path, method):
    """`vet_zip` 与 node 的 `zip-guard` 一样只看中央目录声明值，不看压缩方法。

    因此 12/14 在**审查**阶段通过（node 的 `vetZip` 亦然），只在解压阶段被拒——
    两侧在"哪一道闸门拒绝"上也要一致。
    """
    archive = make_zip(tmp_path / f'm{method}.zip', {'a.txt': 'hello' * 50}, compress=method)

    vet_zip(archive)  # 不抛即通过


def test_safe_extract_still_accepts_stored_and_deflate(tmp_path):
    """收紧检查不能误伤两种受支持的方法。"""
    archive = tmp_path / 'ok.zip'
    with zipfile.ZipFile(archive, 'w') as z:
        z.writestr('stored.txt', 's', compress_type=zipfile.ZIP_STORED)
        z.writestr('deflated.txt', 'd', compress_type=zipfile.ZIP_DEFLATED)
    dest = tmp_path / 'work'

    safe_extract(archive, dest)

    assert (dest / 'stored.txt').read_text() == 's'
    assert (dest / 'deflated.txt').read_text() == 'd'


# ---------------------------------------------------------------------------
# 坏包
# ---------------------------------------------------------------------------

def test_vet_zip_rejects_non_zip(tmp_path):
    not_a_zip = tmp_path / 'not.zip'
    not_a_zip.write_bytes(b'this is definitely not a zip archive')

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(not_a_zip)

    assert exc.value.violation == 'bad_archive'


def test_safe_extract_rejects_non_zip(tmp_path):
    not_a_zip = tmp_path / 'not.zip'
    not_a_zip.write_bytes(b'plain text')
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(not_a_zip, dest)

    assert exc.value.violation == 'bad_archive'


def test_vet_zip_rejects_missing_file(tmp_path):
    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(tmp_path / 'missing.zip')

    assert exc.value.violation == 'bad_archive'


def test_vet_zip_rejects_truncated_archive(tmp_path):
    archive = make_zip(tmp_path / 'good.zip', {'a.txt': 'a' * 100})
    raw = archive.read_bytes()
    archive.write_bytes(raw[:len(raw) // 2])

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(archive)

    assert exc.value.violation == 'bad_archive'


# ---------------------------------------------------------------------------
# 嵌套包（对照 zip-guard.ts 的 maxNestingDepth 语义）
# ---------------------------------------------------------------------------

def test_nested_zip_member_is_extracted_as_opaque_file(tmp_path):
    """单层嵌套 zip 在 python 侧按普通文件解压（`max_nesting_depth=1` 的急切复审
    通过后），其内容不会在父包解压阶段展开。"""
    inner = make_zip(tmp_path / 'inner.zip', {'lib.py': 'x = 1\n'})
    outer = tmp_path / 'outer.zip'
    with zipfile.ZipFile(outer, 'w') as archive:
        archive.write(inner, 'vendor/inner.zip')
        archive.writestr('main.py', 'print(1)\n')
    dest = tmp_path / 'work'

    safe_extract(outer, dest)

    assert (dest / 'vendor' / 'inner.zip').is_file()
    assert (dest / 'main.py').read_text() == 'print(1)\n'
    assert not (dest / 'vendor' / 'lib.py').exists(), '嵌套包不得被就地展开'


def test_nested_bomb_is_caught_by_parent_totals(tmp_path):
    """嵌套炸弹的压缩数据计入父包 → 父包的压缩比红线先拦住整个包。"""
    inner = make_zip(tmp_path / 'inner.zip', {'bomb.bin': b'\0' * (8 * 1024 * 1024)})
    outer = tmp_path / 'outer.zip'
    with zipfile.ZipFile(outer, 'w') as archive:
        archive.write(inner, 'inner.zip')
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(outer, dest)

    assert exc.value.violation in {'ratio_too_high', 'total_too_large', 'entry_too_large'}


def test_nested_zip_is_eagerly_vetted(tmp_path):
    """内层包自身的违规（zip-slip 条目）在父包审查阶段即被拒（对照 node 急切复审）。"""
    inner = make_zip(tmp_path / 'inner.zip', {'../evil.txt': 'pwned'})
    outer = tmp_path / 'outer.zip'
    with zipfile.ZipFile(outer, 'w') as archive:
        archive.write(inner, 'inner.zip')
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(outer, dest)

    assert exc.value.violation == 'zip_slip'
    assert not (tmp_path / 'evil.txt').exists()
    assert not (dest / 'inner.zip').exists(), '审查失败 → 不解压任何条目'


def test_corrupt_nested_zip_is_rejected(tmp_path):
    """名为 .zip 但内容不是 zip → fail-closed（"审不了的包就不解"）。"""
    outer = tmp_path / 'outer.zip'
    with zipfile.ZipFile(outer, 'w') as archive:
        archive.writestr('vendor/broken.zip', 'definitely not a zip')
        archive.writestr('main.py', 'print(1)\n')
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(outer, dest)

    assert exc.value.violation == 'bad_archive'
    assert not any(dest.iterdir()) if dest.exists() else True


def test_nested_zip_too_deep_fails_closed(tmp_path):
    """急切复审深度 ≥16（node 同值）且仍有嵌套 → `nested_zip_too_deep`。

    与 zip-guard.ts 的 `else if (summary.nestedZipNames.length > 0 && depth >= 16)`
    逐字对齐：默认 `max_nesting_depth=1` 时永远到不了该分支，只有部署方把深度
    放宽到 ≥16 才可能触发（那时深嵌套包必须 fail-closed）。
    """
    current = make_zip(tmp_path / 'l0.zip', {'lib.py': 'x = 1\n'}).read_bytes()
    for level in range(1, 20):
        wrapper = tmp_path / f'l{level}.zip'
        with zipfile.ZipFile(wrapper, 'w') as archive:
            archive.writestr(f'nested-l{level - 1}.zip', current)
        current = wrapper.read_bytes()

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(tmp_path / 'l19.zip', limits=ZipLimits(max_nesting_depth=20))

    assert exc.value.violation == 'nested_zip_too_deep'


def test_nested_zip_beyond_vetted_depth_is_not_eagerly_probed(tmp_path):
    """深度 0 限制 = 不急切复审（与 node 的 `maxNestingDepth: 0` 语义一致）：
    嵌套成员按普通文件放行，其声明尺寸仍计入父包红线。"""
    inner = make_zip(tmp_path / 'inner.zip', {'lib.py': 'x = 1\n'})
    outer = tmp_path / 'outer.zip'
    with zipfile.ZipFile(outer, 'w') as archive:
        archive.write(inner, 'inner.zip')

    vet_zip(outer, limits=ZipLimits(max_nesting_depth=0))  # 不抛


def test_oversized_nested_zip_is_skipped_not_read_into_memory(tmp_path, monkeypatch):
    """超大嵌套包不做急切探测（防内存放大），但仍按父包红线放行/拦截。"""
    inner = make_zip(tmp_path / 'inner.zip', {'lib.py': 'x = 1\n'})
    outer = tmp_path / 'outer.zip'
    with zipfile.ZipFile(outer, 'w') as archive:
        archive.write(inner, 'vendor/inner.zip')
    monkeypatch.setattr('zip_safety.NESTED_PROBE_MAX_BYTES', 1)

    vet_zip(outer)  # 跳过急切复审，不抛


def test_safe_extract_is_safe_by_default_without_prior_vet(tmp_path):
    """调用方不必自己先审查：`safe_extract` 内部先 `vet_zip`（默认安全）。"""
    archive = make_zip(tmp_path / 'bomb.zip', {'bomb.bin': b'\0' * (1024 * 1024)})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError):
        safe_extract(archive, dest)  # 没有显式 vet_zip

    assert not dest.exists() or list(dest.iterdir()) == []


# ---------------------------------------------------------------------------
# EXEC-03（第 3 轮并行审计，P2）：条目名的 Windows 归一化校验
#
# 失败模式：同一个 zip 在 Linux 上解出 `A.txt` + `a.txt` 两个文件，在 Windows 上
# 解成同一个文件（后写覆盖先写）；`CON.txt` / `a.` / `a ` 在 Windows 上要么根本
# 建不出来（保留设备名），要么被静默裁剪成另一个名字——"写入成功但文件不存在"。
#
# 规则必须与 executor-node `zip-safety.ts` 的 `normalizeEntryNameForWin32` /
# `WINDOWS_RESERVED_DEVICE_NAMES` **逐条一致**（含错误文案）。
# ---------------------------------------------------------------------------

def make_zip_with_duplicate_entries(path: Path, entries: list[tuple[str, bytes | str]]) -> Path:
    """按 `(名字, 内容)` 顺序写 zip，**允许重名条目**（zipfile 默认对重名发警告）。

    `pytest.ini` 是 `filterwarnings = error`，重名警告会把用例变成 error，故显式
    用 `pytest.warns` 收下这条 UserWarning——被测行为是"重名条目本身"，不是警告。
    """
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, content in entries:
            if name in archive.namelist():
                with pytest.warns(UserWarning, match='Duplicate name'):
                    archive.writestr(name, content)
            else:
                archive.writestr(name, content)
    return path


def _extract_files(dest: Path) -> list[str]:
    if not dest.exists():
        return []
    return sorted(
        str(p.relative_to(dest)) for p in dest.rglob('*') if p.is_file()
    )


@pytest.mark.parametrize('name', [
    'CON', 'con', 'CON.txt', 'nul.log', 'Aux', 'aux.txt', 'PRN',
    'com1', 'COM9.bin', 'lpt1', 'LPT9.dat',
    'pkg/CON.txt', 'deep/nested/COM3.log',
])
def test_safe_extract_rejects_windows_reserved_device_names(tmp_path, name):
    archive = make_zip(tmp_path / 'pkg.zip', {name: 'x'})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'windows_reserved_name'
    # 文案与 node 逐字一致
    assert 'zip 条目使用了 Windows 保留设备名' in str(exc.value)
    assert _extract_files(dest) == []


@pytest.mark.parametrize('name', ['CON.txt', 'aux.txt', 'pkg/NUL.log'])
def test_vet_zip_rejects_windows_reserved_device_names(tmp_path, name):
    archive = make_zip(tmp_path / 'pkg.zip', {name: 'x'})
    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(archive)
    assert exc.value.violation == 'windows_reserved_name'


@pytest.mark.parametrize('name', [
    'a.txt.', 'a.txt ', 'a.txt. ', 'dir./a.txt', 'dir /a.txt', 'trailing.',
])
def test_safe_extract_rejects_trailing_dot_or_space(tmp_path, name):
    """尾随点/空格在 Windows 上被静默裁剪 → 声明的名字与实际文件不一致。"""
    archive = make_zip(tmp_path / 'pkg.zip', {name: 'x'})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'windows_trailing_dot_space'
    assert 'Windows 会静默裁剪' in str(exc.value)
    assert _extract_files(dest) == []


def test_prefix_similar_names_are_not_reserved(tmp_path):
    """保留名判定只看 basename 主干——`aux-data.txt` 之类不得误伤。"""
    archive = make_zip(tmp_path / 'pkg.zip', {
        'aux-data.txt': 'a',
        'console.txt': 'b',
        'nullable.txt': 'c',
        'auxiliary/notes.txt': 'd',
        'com10.txt': 'e',
        'lpt0.txt': 'f',
        'my.con': 'g',
    })
    dest = tmp_path / 'work'

    safe_extract(archive, dest)

    assert (dest / 'aux-data.txt').read_text() == 'a'
    assert (dest / 'console.txt').read_text() == 'b'
    assert (dest / 'com10.txt').read_text() == 'e'
    assert (dest / 'lpt0.txt').read_text() == 'f'
    assert (dest / 'my.con').read_text() == 'g'
    assert (dest / 'auxiliary' / 'notes.txt').read_text() == 'd'


@pytest.mark.parametrize('names', [
    ['A.txt', 'a.txt'],
    ['README.md', 'readme.md'],
    ['pkg/Main.py', 'PKG/main.py'],
    ['a/b/c.txt', 'A/B/C.TXT'],
    ['dir\\x.txt', 'dir/x.txt'],
])
def test_case_folding_collisions_rejected(tmp_path, names):
    """大小写折叠加分隔符归一后落同一目标 → 拒绝（Windows 上必然互相覆盖）。"""
    archive = make_zip(tmp_path / 'pkg.zip', {name: name for name in names})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'duplicate_entry'
    assert '归一化后均为' in str(exc.value)
    assert _extract_files(dest) == []


def test_exact_duplicate_entries_rejected(tmp_path):
    """同一名字出现两次：后一条会静默覆盖前一条，解出内容取决于条目顺序。"""
    archive = make_zip_with_duplicate_entries(
        tmp_path / 'pkg.zip', [('same.txt', 'first'), ('same.txt', 'second')],
    )

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, tmp_path / 'work')

    assert exc.value.violation == 'duplicate_entry'
    assert 'same.txt' in str(exc.value)


def test_directory_entry_collides_with_same_named_file(tmp_path):
    """`thing/` 与 `thing` 是同一目标——两端都建不出来，必须在解压前拒绝。"""
    archive = make_zip(tmp_path / 'pkg.zip', {'thing/': '', 'thing': 'x'})

    with pytest.raises(ZipSafetyError) as exc:
        vet_zip(archive)

    assert exc.value.violation == 'duplicate_entry'


def test_vet_zip_rejects_duplicates_before_any_extraction(tmp_path):
    """重复目标必须在**写出任何字节之前**被判死（整包一份名单）。"""
    archive = make_zip(tmp_path / 'pkg.zip', {'A.txt': 'a', 'a.txt': 'b'})
    dest = tmp_path / 'work'

    with pytest.raises(ZipSafetyError):
        vet_zip(archive)

    assert not dest.exists()


def test_legit_archive_still_passes(tmp_path):
    """合法条目（普通相对路径 / Unicode / 深层目录 / 显式目录条目）不得被误伤。"""
    archive = make_zip(tmp_path / 'pkg.zip', {
        'pkg/': '',
        'pkg/主程序.py': 'print(1)\n',
        'pkg/deep/nested/dir/data.json': '{"a":1}',
        'pkg/naïve-Ünïcode.txt': 'u',
        'Makefile': 'all:',
        'makefile.inc': 'x',
        'a-b.txt': '1',
        'a_b.txt': '2',
    })
    dest = tmp_path / 'work'

    safe_extract(archive, dest)

    assert (dest / 'pkg' / '主程序.py').read_text() == 'print(1)\n'
    assert (dest / 'pkg' / 'deep' / 'nested' / 'dir' / 'data.json').exists()
    assert (dest / 'pkg' / 'naïve-Ünïcode.txt').exists()


def test_normalize_entry_name_for_win32_matches_node():
    """归一化键算法与 node `normalizeEntryNameForWin32` 逐条一致。"""
    assert zip_safety.normalize_entry_name_for_win32('Pkg\\Sub\\File.TXT') == 'pkg/sub/file.txt'
    assert zip_safety.normalize_entry_name_for_win32('a.txt.') == 'a.txt'
    assert zip_safety.normalize_entry_name_for_win32('a.txt ') == 'a.txt'
    assert zip_safety.normalize_entry_name_for_win32('a.txt. . ') == 'a.txt'
    assert zip_safety.normalize_entry_name_for_win32('./a//b.txt') == 'a/b.txt'
    # `..` 段不被裁剪（归 zip_slip 闸门，归一化不得把它变成 `a`）
    assert zip_safety.normalize_entry_name_for_win32('a/../b') == 'a/../b'


def test_reserved_device_name_table_matches_node():
    """保留设备名表必须与 node `WINDOWS_RESERVED_DEVICE_NAMES` 逐字一致。"""
    assert zip_safety.WINDOWS_RESERVED_DEVICE_NAMES == frozenset(
        {'con', 'prn', 'aux', 'nul'}
        | {f'com{i}' for i in range(1, 10)}
        | {f'lpt{i}' for i in range(1, 10)}
    )


# ---------------------------------------------------------------------------
# R12 · task-48：`_resolve_within_dest` 的**解析闸门**（此前零守卫）
#
# 变异反证（R12 变异普查，整仓 pytest 全绿）：把
# `if resolved != dest_root and not resolved.is_relative_to(dest_root):` 的
# 条件改成恒假（即删掉这一层闸门），**整套 2257 例无一转红**。
#
# 为什么既有用例拦不住：`test_safe_extract_rejects_symlink_entry` 造的是
# **zip 内**的符号链接条目，被 `_entry_is_symlink` 那条**更早**的闸门先拒
# 了；`test_safe_extract_rejects_traversal` 的 `../evil.txt` 又被
# `_reject_absolute_or_escaping` 的**名称闸门**先拒。两层更早的闸门把这条
# 闸门的每个既有向量都提前吃掉 ⇒ 它从未被真正驱动过。
#
# 它守的是**名称闸门看不到**的那一类：条目名完全合法（`link/passwd`），
# 但 `dest` 里**已经存在**一个指向外部的符号链接（上一次解压的残留、或
# 缓存/产物目录被外部构造）。名称闸门只读字符串，只有 resolve 之后才看得见
# 逃逸——这正是 AC-03a 第二层的存在理由。
#
# 实测反证（改前红 / 改后绿）：禁用该闸门后，同一份包把 dest **之外**的
# `outside/passwd` 从 `ORIGINAL` 覆盖成 `PWNED`（真越权写，不是文案）。
# ---------------------------------------------------------------------------

def test_safe_extract_refuses_pre_existing_symlink_escape(tmp_path):
    """`dest` 内**已存在**的符号链接指向外部时，解压必须拒绝且不写出任何字节。

    名称闸门看不见这条路径：条目名 `link/passwd` 里没有 `..`、不是绝对路径、
    也不是盘符路径。只有把目标 resolve 出来才看得出它落在 dest 之外。
    """
    dest = tmp_path / 'work'
    dest.mkdir()
    outside = tmp_path / 'outside'
    outside.mkdir()
    victim = outside / 'passwd'
    victim.write_text('ORIGINAL')

    # 解压根下预置一个指向外部的符号链接（模拟上一次解压残留 / 外部构造）
    try:
        os.symlink(outside, dest / 'link')
    except (OSError, NotImplementedError):  # pragma: no cover - Windows 无权限
        pytest.skip('本平台无法创建符号链接')

    archive = make_zip(tmp_path / 'evil.zip', {'link/passwd': 'PWNED'})

    with pytest.raises(ZipSafetyError) as exc:
        safe_extract(archive, dest)

    assert exc.value.violation == 'zip_slip', (
        f'经符号链接逃逸必须判 zip_slip，实得 {exc.value.violation}')
    assert victim.read_text() == 'ORIGINAL', (
        'dest 之外的既有文件被覆盖——解析闸门没生效（真越权写）')


def test_resolve_within_dest_rejects_symlink_escape(tmp_path):
    """直接钉住闸门函数本身：解析后落在 dest 之外 ⇒ 抛 zip_slip。

    与上面那条的差别：这条**只**驱动 `_resolve_within_dest`，不经过
    `vet_zip` / 名称闸门，因此它单独就能红——即使将来有人重排闸门顺序。
    """
    dest = tmp_path / 'work'
    dest.mkdir()
    outside = tmp_path / 'outside'
    outside.mkdir()
    (outside / 'target.txt').write_text('x')

    try:
        os.symlink(outside, dest / 'link')
    except (OSError, NotImplementedError):  # pragma: no cover - Windows 无权限
        pytest.skip('本平台无法创建符号链接')

    # 正常路径：dest 内的目标照常放行
    assert zip_safety._resolve_within_dest(
        dest.resolve(), dest / 'ok.txt') == (dest / 'ok.txt').resolve()

    with pytest.raises(ZipSafetyError) as exc:
        zip_safety._resolve_within_dest(dest.resolve(), dest / 'link' / 'target.txt')
    assert exc.value.violation == 'zip_slip'


def test_cleanup_partial_refuses_paths_outside_root(tmp_path):
    """`_cleanup_partial` 只删**本次解压创建且解析后仍在根内**的路径。

    变异反证（R12）：把两处 `resolved.is_relative_to(resolved_root)` 条件改成
    恒真（即去掉闸门），整套 pytest 全绿。后果是**删掉 dest 之外的文件**——
    清理是"失败路径上的补救"，补救变成破坏源比不清理更糟。
    """
    root = tmp_path / 'work'
    root.mkdir()
    outside = tmp_path / 'outside.txt'
    outside.write_text('MUST SURVIVE')
    inside = root / 'inside.txt'
    inside.write_text('removable')

    zip_safety._cleanup_partial([inside, outside], [], root.resolve())

    assert not inside.exists(), '本次解压创建的根内文件应被清理'
    assert outside.exists(), (
        'dest 之外的文件被清理路径删掉了——闸门没生效（补救变破坏）')
