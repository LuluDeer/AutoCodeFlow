"""P1 SSRF 修复：IPv4-compatible(::/96) / NAT64(64:ff9b::/96) 折叠判定反证测试。

## 缺陷

`classify_restricted_ipv6()` 此前只折叠 ipv4-mapped / 6to4 / teredo，
**漏掉 IPv4-compatible(::/96) 与 NAT64(64:ff9b::/96)**：

- `::7f00:1`（IPv4-compatible 回环）→ 判 `None`（public）放行；
- `64:ff9b::7f00:1`（NAT64 回环）→ 判 `None`（public）放行；

而 admin/node 都拒 ⇒ python 执行器可用这两形态绕过 SSRF 闸打回环/内网。

## 修复口径

与 node `classifyRestrictedIpv6` 的四种折叠形态对齐：从 16 字节里取低 32 位还原
内嵌 IPv4，复用 `classify_restricted_ipv4` 分类（内嵌公网 ⇒ `None` 放行，
内嵌受限 ⇒ 对应类别拒）。`::`（unspecified）与 `::1`（loopback）由前面的分支先判，
**不**当 compatible 折叠。

## 反证维度

1. 回环内嵌：`::7f00:1` / `64:ff9b::7f00:1` 判 `loopback` 且**任何开关状态都拒**；
2. 公网内嵌：`::0808:0808` / `64:ff9b::0808:0808` 仍判 public 且**放行**（防过度修复）；
3. 其它受限内嵌（私网 / 元数据 / CGNAT / benchmark）按内嵌 IPv4 归类；
4. `::` / `::1` 决策不变；
5. 既有 25 条 SSRF 矩阵决策逐条不变（回归锁）。
"""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import network_policy as np  # noqa: E402


# ---------------------------------------------------------------------------
# 折叠形态矩阵：(地址, 期望类别, 是否受限, 说明)
# ---------------------------------------------------------------------------
# 回环 / 元数据 / 私网 / CGNAT / benchmark ⇒ 受限；公网 ⇒ 放行。
FOLDED_CASES = [
    # --- IPv4-compatible（::/96）---
    ("::7f00:1", "loopback", True, "compatible 回环（本次缺陷）⇒ loopback 拒"),
    ("::127.0.0.1", "loopback", True, "compatible 回环点分同义 ⇒ loopback 拒"),
    ("::a9fe:a9fe", "linkLocal", True, "compatible 云元数据 ⇒ linkLocal 拒"),
    ("::a00:1", "privateIPv4", True, "compatible 私网 ⇒ privateIPv4（开关可解锁）"),
    ("::6440:5", "cgnat", True, "compatible CGNAT ⇒ cgnat 拒"),
    ("::0808:0808", None, False, "compatible **公网** ⇒ 放行（防过度修复）"),
    # --- NAT64（64:ff9b::/96）---
    ("64:ff9b::7f00:1", "loopback", True, "NAT64 回环（本次缺陷）⇒ loopback 拒"),
    ("64:ff9b::a9fe:a9fe", "linkLocal", True, "NAT64 云元数据 ⇒ linkLocal 拒"),
    ("64:ff9b::a00:1", "privateIPv4", True, "NAT64 私网 ⇒ privateIPv4（开关可解锁）"),
    ("64:ff9b::6440:5", "cgnat", True, "NAT64 CGNAT ⇒ cgnat 拒"),
    ("64:ff9b::0808:0808", None, False, "NAT64 **公网** ⇒ 放行（防过度修复）"),
    # --- 排除项：:: 与 ::1 走原分支，不当 compatible 折叠 ---
    ("::", "unspecified", True, ":: unspecified（原分支）"),
    ("::1", "loopback", True, "::1 loopback（原分支）"),
]

FOLDED_IDS = [c[0] for c in FOLDED_CASES]


@pytest.mark.parametrize(
    "host,category,restricted,note",
    FOLDED_CASES,
    ids=FOLDED_IDS,
)
def test_folded_form_classified_by_embedded_ipv4(host, category, restricted, note):
    """折叠形态按内嵌 IPv4 归类（**标签 == 语义**）。

    反证：把 `classify_restricted_ipv6` 的 compatible / NAT64 分支删掉 ⇒
    `::7f00:1` 与 `64:ff9b::7f00:1` 的类别回落成 `None`，本用例转红。
    """
    got = np.classify_restricted_ipv6(host)
    assert got == category, f"{host}（{note}）：类别应为 {category}，实际 {got}"
    # 统一入口也必须给出同一类别（含元数据前置判定，这里无元数据命中）。
    assert np.classify_restricted_address(host) == category, f"{host}: 统一入口类别不一致"


@pytest.mark.parametrize(
    "host,category,restricted,note",
    FOLDED_CASES,
    ids=FOLDED_IDS,
)
def test_folded_form_runtime_semantics_match_category(host, category, restricted, note):
    """运行时受限判定与类别标签一致，且 `privateIPv4` 仍受开关控制。

    反证：把折叠分支删掉 ⇒ 回环两条在两态下都变成放行 ⇒ 本用例转红。
    """
    got_restricted, got_category = np.host_is_restricted_with_category(host)
    assert got_restricted == restricted, f"{host}（{note}）"
    assert got_category == category, f"{host}（{note}）"
    assert got_restricted == (got_category is not None), (
        f"{host}: 标签({got_category}) 与语义({got_restricted}) 不一致 —— 必须恒等"
    )
    for allow_private in (False, True):
        allowed = np.category_allowed(got_category, allow_private=allow_private)
        if category == "privateIPv4":
            assert allowed is allow_private, f"{host}: privateIPv4 应随开关，实际 {allowed}"
        else:
            assert allowed is (not restricted), (
                f"{host}: allow_private={allow_private} 下放行应为 {not restricted}，实际 {allowed}"
            )


def test_loopback_folded_forms_denied_in_both_switch_states():
    """本次 P1 缺陷的两条探针：回环折叠形态在**任何**开关状态都拒。"""
    for host in ("::7f00:1", "64:ff9b::7f00:1"):
        assert np.classify_restricted_address(host) == "loopback", host
        assert np.host_is_restricted(host) is True, host
        for allow_private in (False, True):
            assert np.category_allowed("loopback", allow_private=allow_private) is False, (
                f"{host}: loopback 不得随 private-network 开关放行"
            )


def test_public_folded_forms_allowed_in_both_switch_states():
    """公网内嵌仍放行：证明修复不是「一律拒绝」的假绿，也没有引入新拒绝路径。"""
    for host in ("::0808:0808", "64:ff9b::0808:0808"):
        assert np.classify_restricted_address(host) is None, host
        assert np.host_is_restricted(host) is False, host
        for allow_private in (False, True):
            assert np.category_allowed(None, allow_private=allow_private) is True, host


# ---------------------------------------------------------------------------
# 回归锁：既有 25 条 SSRF 矩阵决策逐条不变
# ---------------------------------------------------------------------------
# 与 tests/test_ssrf_guard.py 的 DANGER_ADDRESSES(27) + 公网对照(3) +
# 方括号/zone 归一化(1) = 31 条决策一一对应（含 R79 原始 25 条全集）。
EXISTING_MATRIX = [
    # 27 条危险地址（R79 原始 25 条 + R172/R08 后续 2 条）
    ("127.0.0.1", True),
    ("10.1.2.3", True),
    ("172.16.0.1", True),
    ("100.64.0.1", True),
    ("0.0.0.0", True),
    ("224.0.0.1", True),
    ("240.0.0.1", True),
    ("255.255.255.255", True),
    ("::1", True),
    ("::", True),
    ("fd00::1234", True),
    ("fc00::1", True),
    ("fe80::a1", True),
    ("febf::ffff", True),
    ("ff02::1", True),
    ("192.168.1.1", True),
    ("169.254.169.254", True),
    ("100.127.255.254", True),
    ("198.18.0.1", True),
    ("198.19.255.255", True),
    ("0:0:0:0:0:0:0:1", True),
    ("::ffff:127.0.0.1", True),
    ("::ffff:169.254.169.254", True),
    ("::ffff:a9fe:a9fe", True),
    ("::ffff:10.0.0.1", True),
    ("::ffff:198.18.0.1", True),
    ("::ffff:6440:5", True),
    # 3 条公网对照
    ("8.8.8.8", False),
    ("1.1.1.1", False),
    ("::ffff:808:808", False),
]


@pytest.mark.parametrize("host,restricted", EXISTING_MATRIX, ids=[c[0] for c in EXISTING_MATRIX])
def test_existing_ssrf_matrix_decisions_unchanged(host, restricted):
    """既有矩阵决策不得因本次折叠分支而变更（回归锁）。

    反证：把 `classify_restricted_ipv6` 改成「一律拒绝」⇒ 三条公网对照转红。
    """
    assert np.host_is_restricted(host) is restricted, f"{host}: 既有 SSRF 决策变了"


def test_existing_bracketed_and_zone_normalization_unchanged():
    """方括号 / zone id 归一化的既有决策不变。"""
    for host, restricted in [("[::1]", True), ("fe80::1%eth0", True), ("localhost", True)]:
        assert np.host_is_restricted(host) is restricted, host
