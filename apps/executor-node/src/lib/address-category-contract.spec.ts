/**
 * R90（ADR-034 步骤 2 收口）：**兜底值与契约生成物逐字相等**。
 *
 * `address-category.ts` 必须保持 **0 import**（仓外判据用 `--experimental-strip-types`
 * 直接 import 它；无扩展名的相对导入在那条路径上解析不稳，R78 已实证）。
 * ⇒ 契约的 `allowedUnderPrivateNetwork` 由调用方注入（生产路径已注入）。
 *
 * 但仓外探针按**三参**调用 `verdictForAddress(addr, allow, metadata)` ⇒ 取默认值。
 * 默认值必须是契约的**真实值**（`['privateIPv4']`），不能是 `[]`：
 * 空数组 = fail-closed ⇒ 开关开启时 privateIPv4 被误拒 ⇒ 跨端判据 5 格假红（实测）。
 *
 * 本文件把「兜底 == 生成物」钉死：契约改了而兜底没跟 ⇒ 这里红。
 */
import { ALLOWED_UNDER_PRIVATE } from '../generated/protocol-categories';
import {
  DEFAULT_UNLOCKED_UNDER_SWITCH,
  classifyRestrictedIpv6,
  isRestrictedAddressForPolicy,
  isRestrictedIpv6Address,
} from './address-category';

describe('R90 · 契约生成物 ↔ 兜底值', () => {
  it('DEFAULT_UNLOCKED_UNDER_SWITCH 与生成物的 ALLOWED_UNDER_PRIVATE 逐字相等', () => {
    expect([...DEFAULT_UNLOCKED_UNDER_SWITCH].sort()).toEqual(
      [...ALLOWED_UNDER_PRIVATE].sort(),
    );
  });

  it('生成物非空（空表 = 判据被关灯）', () => {
    expect(ALLOWED_UNDER_PRIVATE.length).toBeGreaterThan(0);
  });

  it('三参调用（探针形态）在开关开启时放行 privateIPv4', () => {
    // 探针就是这么调的：不传第四参
    const v = require('./address-category').verdictForAddress('10.0.0.1', true, []);
    expect(v.allowed).toBe(true);
    expect(v.category).toBe('privateIPv4');
  });

  it('三参调用在开关关闭时仍拒 privateIPv4（兜底不能放宽）', () => {
    const v = require('./address-category').verdictForAddress('10.0.0.1', false, []);
    expect(v.allowed).toBe(false);
  });
});

/**
 * owner-ssrf-public-align 反证：四种形态解析规则（mapped/compatible/nat64/6to4）
 * 在类别分类器里必须**完全同口径**——与 R2-1 为 mapped 确立的口径一致：
 *   · 内嵌公网 ⇒ 类别 null（放行）；
 *   · 内嵌受限 ⇒ 归入内嵌 IPv4 所属的那一类（loopback / privateIPv4 / linkLocal …）。
 *
 * 改前 compatible/nat64/6to4 用 `embedded() ?? "reserved"` 兜底，把内嵌公网误归
 * reserved（与 admin/python 相左）；下面的公网用例就是那次漂移的反证。
 */
describe('R2-1 同口径 · 形态解析规则的内嵌 IPv4 分类', () => {
  /** 四形态逐行同构：公网 / 回环 / 私网 / 元数据（linkLocal）四组内嵌样本。 */
  const FORMS: ReadonlyArray<{
    form: string;
    publicAddr: string;
    loopbackAddr: string;
    privateAddr: string;
    metadataAddr: string;
  }> = [
    {
      form: 'ipv4Mapped',
      publicAddr: '::ffff:8.8.8.8',
      loopbackAddr: '::ffff:7f00:1',
      privateAddr: '::ffff:0a00:1',
      metadataAddr: '::ffff:a9fe:a9fe',
    },
    {
      form: 'ipv4Compatible',
      publicAddr: '::0808:0808',
      loopbackAddr: '::7f00:1',
      privateAddr: '::0a00:1',
      metadataAddr: '::a9fe:a9fe',
    },
    {
      form: 'nat64',
      publicAddr: '64:ff9b::0808:0808',
      loopbackAddr: '64:ff9b::7f00:1',
      privateAddr: '64:ff9b::0a00:1',
      metadataAddr: '64:ff9b::a9fe:a9fe',
    },
    {
      form: 'sixtofour',
      publicAddr: '2002:0808:808::',
      loopbackAddr: '2002:7f00:1::',
      privateAddr: '2002:0a00:1::',
      metadataAddr: '2002:a9fe:a9fe::',
    },
  ];
  const METADATA = ['100.100.100.200', '192.0.0.192']; // 与契约 metadataAddresses 同集（去 /32）

  it.each(FORMS)('$form：内嵌公网 ⇒ 类别 null（放行），布尔闸也放行', ({ publicAddr }) => {
    expect(classifyRestrictedIpv6(publicAddr, METADATA)).toBeNull();
    expect(isRestrictedIpv6Address(publicAddr, METADATA)).toBe(false);
    expect(isRestrictedAddressForPolicy(publicAddr, METADATA)).toBeNull();
  });

  it.each(FORMS)('$form：内嵌回环 ⇒ loopback（受限向量恒拒）', ({ loopbackAddr }) => {
    expect(classifyRestrictedIpv6(loopbackAddr, METADATA)).toBe('loopback');
    expect(isRestrictedIpv6Address(loopbackAddr, METADATA)).toBe(true);
    expect(isRestrictedAddressForPolicy(loopbackAddr, METADATA)).toBe('loopback');
  });

  it.each(FORMS)('$form：内嵌私网 ⇒ privateIPv4（不是 reserved 兜底）', ({ privateAddr }) => {
    expect(classifyRestrictedIpv6(privateAddr, METADATA)).toBe('privateIPv4');
    expect(isRestrictedIpv6Address(privateAddr, METADATA)).toBe(true);
  });

  it.each(FORMS)('$form：内嵌元数据 ⇒ linkLocal（开关不可解锁）', ({ metadataAddr }) => {
    // 169.254.169.254 = a9fe:a9fe；按内嵌 IPv4 归一到契约的 linkLocal。
    expect(classifyRestrictedIpv6(metadataAddr, METADATA)).toBe('linkLocal');
    expect(isRestrictedIpv6Address(metadataAddr, METADATA)).toBe(true);
  });

  it('兜底分支未被误伤：:: / ::1 / 非法形态仍按原类别拒绝', () => {
    expect(classifyRestrictedIpv6('::', METADATA)).toBe('unspecified');
    expect(classifyRestrictedIpv6('::1', METADATA)).toBe('loopback');
    expect(classifyRestrictedIpv6('not-an-ip', METADATA)).toBe('reserved');
    expect(classifyRestrictedIpv6('::ffff:8.8.8.8:9', METADATA)).toBe('reserved');
  });
});
