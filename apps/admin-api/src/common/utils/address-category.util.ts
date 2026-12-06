/**
 * R76：**地址分类的零依赖纯函数**（与 `outbound-posture.util.ts` 同一风格）。
 *
 * ## 为什么要有这个文件
 *
 * `safe-http.util.ts` 里的 `classifyAddressRisk` / `isMetadataAddress` 是「地址 →
 * 决定」链的**前半段**：后半段（`outbound-posture.util.ts` 的姿态判定）已经在
 * R74 抽成纯函数。但前半段仍住在带 Nest 依赖链的文件里（`AppError` / `ErrorCode` /
 * `getEnvVar` …）⇒ 仓外判据要「给一个地址、问它会不会被 webhook 面放行」，就
 * **必须**起 ts-node 子进程把整个 `safe-http.util.ts` 拉进来。
 *
 * 本文件把前半段也抽出来 ⇒ 仓外探针只需 require 这**两个**零依赖模块
 * （分类 + 姿态），就能**端到端**算出「这个地址在 webhook 面会不会被放行」，
 * **不需要 ts-node 子进程**。
 *
 * ## 依赖清点（为什么「零依赖」不是口号）
 *
 * ## 零 import 是**硬约束**（R78）
 *
 * 本模块**不得有任何 import**（`grep -c '^import'` 必须为 0）。原因不是洁癖：
 * 仓外判据用「子进程 + `--experimental-strip-types`」直接 require TS 源码，而那条
 * 路径上**任何**相对导入都可能解析失败（实测：无扩展名的 `../../generated/...`
 * 在 `node:internal/modules/esm/resolve` 崩）。⇒ 段表留在本文件（纯数据），
 * 恒拒表与 `isIP` 一律**由调用方作为入参传入**。
 *
 * 原实现用到的外部东西**只有三样**，且都不是 Nest / env / IO：
 *   · `node:net` 的 `isIP` —— 标准库，无副作用；
 *   · 本文件内的 **段表**（`IPV4_DENY_SEGMENTS` / `IPV6_DENY_SEGMENTS`）—— 纯数据；
 *   · 契约生成物 `METADATA_ADDRESSES` —— 纯数据（常量数组）。
 * ⇒ 段表与生成物**以入参传入**（`AddressCategoryTables`），本模块自身**零 import**
 * —— 连 `node:net` 都不 import（`isIP` 也作为入参传入），因此它在**任何**运行时
 * （Node / 浏览器 / 仓外探针）里都能直接 require。
 *
 * ## 判定语义
 *
 *   ① **恒拒表先于分类**（ADR-029 硬要求 ②）：命中 `metadataAddresses` ⇒ 归
 *      `reserved`（任何 posture × 任何开关都拒）；
 *   ② **段表** —— 按 `ip`/`ipv6` 两张段表逐段匹配，命中即得该段的 `risk`；
 *   ③ **公网兜底** —— 两张表都没命中 ⇒ `public`（= 不受限）。
 *
 * 与 admin 的**粗标签**体系一致（ADR-033 §2.2）：`restricted` 同时装着
 * CGNAT(100.64/10) 与 benchmark(198.18/15)；`reserved` 同时装着
 * unspecified(0/8) + multicast(224/4) + reserved(240/4)。
 */

/**
 * admin 侧的粗标签（与 `safe-http.util.ts` 的 `AddressRisk` 逐字一致）。
 *
 * R89（ADR-034 步骤 1）：段表里的 `risk` 字段现在存的是**契约键**
 * （`privateIPv4` / `linkLocal` / `cgnat` / …），本类型则是**派生出**的粗标签
 * （`private-lan` / `link-local` / `restricted` / …）。两者的对应关系由契约
 * `networkPolicy.categories.endLabels.admin` 给出（**入参注入**，见
 * `AddressCategoryTables.endLabels`），本模块**零 import**。
 */
/**
 * 契约类别 → admin 粗标签的**兜底映射**（R89）。
 *
 * 与契约 `networkPolicy.categories.endLabels.admin` **逐字同值**；它是
 * `tables.endLabels` 未注入时的兜底（仓外探针自己拼 tables、不引生成物）。
 *
 * ⚠ 为什么必须有兜底、且**不能**退化成「标签 = 契约键」：admin 的粗标签与契约键
 * **不同名**（`private-lan` vs `privateIPv4`、`restricted` vs `cgnat`）⇒ 若直接用
 * 契约键，admin 的「私网在开关开启时放行」会静默失效（分类不再等于
 * `private-lan`）⇒ 跨端判据立刻报「三端不一致」。
 *
 * 本表与生成物的一致性由 admin 的 spec 钉住。
 */
const ADMIN_LABEL_FALLBACK: Readonly<Record<string, AddressCategory>> = {
  loopback: "loopback",
  privateIPv4: "private-lan",
  linkLocal: "link-local",
  cgnat: "restricted",
  // R91：拆细（原先 unspecified / multicast 都落到 "reserved"）。
  unspecified: "unspecified",
  multicast: "multicast",
  reserved: "reserved",
};

export type AddressCategory =
  | "public"
  | "private-lan"
  | "loopback"
  | "link-local"
  | "restricted"
  | "reserved"
  // R91（ADR-034 步骤 4）：`unspecified` / `multicast` 从 `reserved` 里**拆出来**。
  // 原先把三者并成 `reserved` ⇒ 与 node/python 的标签粒度不同 ⇒ 三向矩阵 4 条标签差异
  // （0.0.0.0 / :: / 224.0.0.1 / 239.255.255.250）。**放行结论完全不变**：
  // 两个新标签在任何开关状态下都拒（与 reserved 同档）。
  | "unspecified"
  | "multicast";

/** 契约里的类别键（`networkPolicy.categories.order` 的成员）。 */
export type ContractCategory =
  | "loopback"
  | "privateIPv4"
  | "linkLocal"
  | "cgnat"
  | "unspecified"
  | "multicast"
  | "reserved";

/**
 * Every non-public risk class carried by the unified deny table.
 *
 * R89（ADR-034 步骤 1）：段表存的是**契约类别键**（`privateIPv4` / `linkLocal` /
 * `cgnat` / `loopback` / `reserved`），**不是** admin 粗标签 —— 粗标签由契约
 * `categories.endLabels.admin` 反查得到（注入见 `AddressCategoryTables.endLabels`）。
 */
export type SsrfDenyRisk = ContractCategory;

interface SsrfDenySegmentBase {
  /** Stable identifier, e.g. "ipv4-cgnat" — referenced by tests and docs. */
  readonly id: string;
  /** CIDR notation of the covered range (documentation/tests). */
  readonly cidr: string;
  /** Risk class assigned to matching addresses. */
  readonly risk: SsrfDenyRisk;
}

export interface SsrfDenySegmentIpv4 extends SsrfDenySegmentBase {
  /** `octets` = the four dotted-quad numbers of the (normalized) address. */
  readonly matches: (octets: readonly number[]) => boolean;
}

export interface SsrfDenySegmentIpv6 extends SsrfDenySegmentBase {
  /** `groups` = the eight 16-bit groups of the (normalized) address. */
  readonly matches: (groups: readonly number[]) => boolean;
}

/**
 * 一张段（与 `safe-http.util.ts` 的 `SsrfDenySegment*` **同构**，字段名逐字一致）。
 *
 * 字段名刻意保持 `matches`（admin 侧原本就是这个名字，IPv4 表与 IPv6 表各用
 * 自己的入参形状：前者是四个八位组，后者是八个 16 位组）⇒ 装配时**零转换**，
 * 也避免「转换层写错 ⇒ 段表静默不匹配」这种难查的失真。
 */
export interface AddressSegment {
  /** 稳定标识（`ipv4-cgnat` 等）。 */
  readonly id: string;
  /** CIDR 记法（文档/测试读它）。 */
  readonly cidr: string;
  /**
   * 该段命中的地址归成哪个**契约类别**（R89：契约键，非 admin 粗标签）。
   * 粗标签由 `endLabels` 反查得到（见 `AddressCategoryTables.endLabels`）。
   */
  readonly risk: ContractCategory;
  /** 匹配器：IPv4 表传四个八位组，IPv6 表传八个 16 位组。 */
  readonly matches: (parts: readonly number[]) => boolean;
}

/** 分类所需的**全部数据**（由调用方传入 ⇒ 本模块零 import）。 */
export interface AddressCategoryTables {
  /** IPv4 段表（顺序即匹配顺序 —— **先命中先归类**）。 */
  readonly ipv4: readonly AddressSegment[];
  /** IPv6 段表（顺序同上）。 */
  readonly ipv6: readonly AddressSegment[];
  /** 契约恒拒表（`networkPolicy.metadataAddresses.addresses` 的成员，形如 `1.2.3.4/32`）。 */
  readonly metadataAddresses: readonly string[];
  /** `node:net` 的 `isIP`（注入以保持本模块零 import）。 */
  readonly isIP: (addr: string) => number;
  /**
   * R89（ADR-034 步骤 1）：**契约类别 → admin 粗标签**的映射
   * （= 契约 `networkPolicy.categories.endLabels.admin`，由调用方从生成物注入）。
   *
   * 段表里的 `risk` 现在是**契约键**；对外暴露的 `category` 是**反查**出来的粗标签。
   * 注入而非本模块 import，是为保持「零 import」（仓外探针用
   * `--experimental-strip-types` 直接 require 本模块，任何相对导入都可能解析失败）。
   */
  readonly endLabels?: Readonly<Record<string, AddressCategory>>;
}

/** 分类结果。 */
export interface AddressClassification {
  /** 归类（`public` = 不受限）；`null` = 不是 IP 字面量。 */
  readonly category: AddressCategory | null;
  /** 是否命中契约恒拒表（**恒拒先于分类**，ADR-029）。 */
  readonly metadata: boolean;
  /** 命中恒拒表时仍返回分类（admin 侧把元数据归 `reserved`）。 */
  readonly segmentId: string | null;
}

/**
 * 判定一个地址是否命中契约恒拒表。
 *
 * 纯函数：只读入参里的地址表；不做 DNS、不读 env、不抛异常。
 */
export function classifyMetadataAddress(
  hostOrAddr: string,
  tables: Pick<AddressCategoryTables, "metadataAddresses" | "isIP">,
): boolean {
  const raw = String(hostOrAddr ?? "")
    .trim()
    .replace(/^\[|\]$/g, "");
  if (!raw || !tables.isIP(raw)) return false;
  const target = normalizeIpLiteral(raw, tables);
  return tables.metadataAddresses.some((entry) => {
    // 契约目前只登记单主机（/32）；非 /32 网段**不支持**（按 ADR-029 §2 的扩展
    // 规则再加，绝不静默放过）。
    const base = String(entry).split("/")[0].trim();
    if (!base || !tables.isIP(base)) return false;
    return normalizeIpLiteral(base, tables) === target;
  });
}

/**
 * 把 IPv4 内嵌形态的字面量折回内嵌 IPv4（admin 侧 `normalizeIpForClassification`
 * 的**纯逻辑副本**，与 node `classifyRestrictedIpv6` 的四种形态口径对齐）。
 *
 * 为什么需要：`::ffff:169.254.169.254` 若不折回内嵌 IPv4，IPv4 规则全部落空 ⇒
 * 该地址会被归成 `public`（可放行）——那是一条绕过整张地址表的门。
 *
 * 四种内嵌形态（与 node `address-category.ts::classifyRestrictedIpv6` 逐条对齐）：
 *   ① IPv4-mapped       `::ffff:0:0/96`  → 内嵌 IPv4 在 groups[6]/groups[7]；
 *   ② IPv4-compatible   `::/96`          → 内嵌 IPv4 在 groups[6]/groups[7]；
 *   ③ NAT64             `64:ff9b::/96`   → 内嵌 IPv4 在 groups[6]/groups[7]；
 *   ④ 6to4              `2002::/16`      → 内嵌 IPv4 在 groups[1]/groups[2]
 *      （⚠ 位置与 mapped 不同：按 node 口径取 `2002:xx:xx::` 的 xx:xx）。
 *
 * 安全语义：折叠后交给 IPv4 段表判定 —— 内嵌受限（含 loopback）⇒ 拒；
 * 内嵌公网仍 `public` 放行（不新增放行路径，只是把原本漏网的受限形态纳入判定）。
 */
export function normalizeIpLiteral(
  addr: string,
  tables: Pick<AddressCategoryTables, "isIP">,
): string {
  if (tables.isIP(addr) !== 6) return addr;
  const groups = parseIpv6Groups(addr);
  if (!groups) return addr;
  const [a, b, c, d, e, f] = groups;
  const highZeros = a === 0 && b === 0 && c === 0 && d === 0 && e === 0;
  const isMapped = highZeros && f === 0xffff; // ::ffff:0:0/96
  // ::/96 IPv4-compatible：只在真的内嵌了 IPv4 时才改写
  // （groups[6] 非零（形如 ::7f00:1） 或文本里有点分四段（::127.0.0.1））。
  // `::` 与 `::1` 保持 IPv6 语义（环回/未指定的处理依赖它）。
  const isCompat =
    highZeros && f === 0 && (groups[6] !== 0 || addr.includes("."));
  // NAT64 `64:ff9b::/96`：前缀六组固定，内嵌 IPv4 在末两组（与 mapped 同位置）。
  const isNat64 =
    a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0;
  // 6to4 `2002::/16`：内嵌 IPv4 在 groups[1]/groups[2]（⚠ 与 mapped 位置不同）。
  const is6to4 = a === 0x2002;
  if (!isMapped && !isCompat && !isNat64 && !is6to4) return addr;
  // 6to4 的内嵌 IPv4 取 groups[1]/groups[2]；其余三种取 groups[6]/groups[7]。
  const hi = is6to4 ? b : groups[6];
  const lo = is6to4 ? c : groups[7];
  const v4 = ((hi << 16) | lo) >>> 0;
  return [
    (v4 >>> 24) & 255,
    (v4 >>> 16) & 255,
    (v4 >>> 8) & 255,
    v4 & 255,
  ].join(".");
}

/**
 * 把 IPv6 字面量解析成八个 16 位组（处理 `::` 压缩与末尾内嵌点分四段）。
 * 非法输入返回 `null`（调用方按 fail-closed 处理）。
 */
export function parseIpv6Groups(addr: string): number[] | null {
  const lower = addr.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(lower)) return null;
  const dc = lower.indexOf("::");
  if (dc !== -1 && lower.indexOf("::", dc + 1) !== -1) return null;
  const headPart = dc === -1 ? lower : lower.slice(0, dc);
  const tailPart = dc === -1 ? null : lower.slice(dc + 2);
  const headSegs = headPart === "" ? [] : headPart.split(":");
  const tailSegs =
    tailPart === null || tailPart === "" ? [] : tailPart.split(":");

  const head: number[] = [];
  const tail: number[] = [];
  const pushSeg = (
    seg: string,
    out: number[],
    isFinalSegment: boolean,
  ): boolean => {
    if (seg.includes(".")) {
      // 内嵌 IPv4 四段只允许出现在最后两个组的位置。
      if (!isFinalSegment || !/^\d{1,3}(\.\d{1,3}){3}$/.test(seg)) return false;
      const octets = seg.split(".").map(Number);
      if (octets.some((n) => n > 255)) return false;
      out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      return true;
    }
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return false;
    out.push(parseInt(seg, 16));
    return true;
  };
  for (let i = 0; i < headSegs.length; i++) {
    const isFinal = tailSegs.length === 0 && i === headSegs.length - 1;
    if (!pushSeg(headSegs[i], head, isFinal)) return null;
  }
  for (let i = 0; i < tailSegs.length; i++) {
    if (!pushSeg(tailSegs[i], tail, i === tailSegs.length - 1)) return null;
  }
  if (dc === -1) {
    return head.length === 8 ? head : null;
  }
  if (head.length + tail.length > 7) return null;
  return [
    ...head,
    ...new Array(8 - head.length - tail.length).fill(0),
    ...tail,
  ];
}

/**
 * 命中地址的**段 id**（`ipv4-cgnat` 等），或 `null`（公网 / 非 IP 字面量）。
 *
 * 与 `classifyAddress` 的区别只在于「返回什么」：这里返回**唯一标识**，
 * 供 git 面等按段做特判的实现 keying 用（它们**不该**再自己嗅探地址文本）。
 * 判定顺序与 `classifyAddress` **完全同源**（同一张段表、同一个归一化），
 * 因此两者不可能给出互相矛盾的结论。
 */
export function addressSegmentId(
  addr: string,
  tables: Pick<AddressCategoryTables, "ipv4" | "ipv6" | "isIP">,
): string | null {
  if (!tables.isIP(addr)) return null;
  const normalized = normalizeIpLiteral(addr, tables);
  if (tables.isIP(normalized) === 4) {
    const v = normalized.split(".").map(Number);
    for (const segment of tables.ipv4) {
      if (segment.matches(v)) return segment.id;
    }
    return null;
  }
  const groups = parseIpv6Groups(normalized);
  if (!groups) return null;
  for (const segment of tables.ipv6) {
    if (segment.matches(groups)) return segment.id;
  }
  return null;
}

/**
 * 非标准 IPv4 写法检测（八进制首段 / `0x` 十六进制 / 整数 / 短式）。
 *
 * 与 python `network_policy.py::_is_nonstandard_ipv4`、node
 * `address-category.ts::isNonStandardIpv4` **逐字同判**（三端对齐）。
 *
 * 为什么必须有：`node:net.isIP` 对这些形态返回 0 ⇒ 本分类器原本归 `null`
 * （公网），但 OS 解析器可能把它们解析到回环（本机实测 `0x7f000001` /
 * `2130706433` / `127.1` → 127.0.0.1）。虽然既有 guard 调用点都在分类前经
 * `new URL()` 归一或 DNS 复核兜住，但**分类器本身说 public 与 SSRF 拦截行为
 * 不一致** ⇒ 对齐 python 的 fail-closed，一律归 `reserved`（恒拒）。
 */
function isNonStandardIpv4(addr: string): boolean {
  const name = String(addr ?? "")
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!name) return false;
  const parts = name.split(".");
  if (parts.length < 1 || parts.length > 4) return false;
  const isDec = (s: string): boolean => /^[0-9]+$/.test(s);
  const isHex = (s: string): boolean => /^0[xX][0-9a-fA-F]+$/.test(s);
  if (!parts.every((p) => isDec(p) || isHex(p))) return false;
  // 标准点分四段：4 段、十进制、无前导 0（"0" 本身合法）、每段 <= 255。
  if (
    parts.length === 4 &&
    parts.every(
      (p) => isDec(p) && (p === "0" || !p.startsWith("0")) && Number(p) <= 255,
    )
  ) {
    return false;
  }
  return true;
}

/**
 * 地址分类（admin 侧 `classifyAddressRisk` 的纯逻辑副本，逐字等价）。
 *
 * @param addr 地址字面量（IPv4 / IPv6 / IPv4-mapped / IPv4-compatible）
 * @param tables 分类所需的全部数据（段表 + 恒拒表 + `isIP`）
 */
export function classifyAddress(
  addr: string,
  tables: AddressCategoryTables,
): AddressClassification {
  // 非标准 IPv4 写法 fail-closed（先于 isIP：isIP 对这些形态返回 0）。
  // 与 python `_is_nonstandard_ipv4` / node `isNonStandardIpv4` 同判。
  if (isNonStandardIpv4(addr)) {
    return { category: "reserved", metadata: false, segmentId: null };
  }
  if (!tables.isIP(addr)) {
    return { category: null, metadata: false, segmentId: null };
  }
  const normalized = normalizeIpLiteral(addr, tables);
  // ① 恒拒表先于分类（ADR-029 硬要求 ②）：命中 ⇒ 归 `reserved`。
  const metadata = classifyMetadataAddress(normalized, tables);
  if (metadata) {
    return { category: "reserved", metadata: true, segmentId: null };
  }
  // 标签反查：`endLabels` 是 R89 起 admin 标签的来源（由契约生成物注入）。
  // **缺省兜底**：仓外探针（如 scripts/check-cross-end-consistency.mjs 的 admin
  // 探针）自己拼 tables、不引生成物 ⇒ 用**内置兜底映射** ADMIN_LABEL_FALLBACK
  // （与契约 endLabels.admin 逐字同值）。
  // ⚠ 不能退化成「标签 = 契约键」：admin 粗标签与契约键**不同名**
  // （private-lan vs privateIPv4）⇒ 那样 admin 的「私网开关开启即放行」会静默失效。
  const toCategory = (key: string): AddressCategory =>
    tables.endLabels?.[key] ??
    ADMIN_LABEL_FALLBACK[key] ??
    (key as AddressCategory);
  if (tables.isIP(normalized) === 4) {
    const v = normalized.split(".").map(Number);
    for (const segment of tables.ipv4) {
      if (segment.matches(v)) {
        return {
          category: toCategory(segment.risk),
          metadata: false,
          segmentId: segment.id,
        };
      }
    }
    return { category: "public", metadata: false, segmentId: null };
  }
  const groups = parseIpv6Groups(normalized);
  if (!groups) {
    // isIP===6 却解析不出组 ⇒ 理论上不可达；此处 fail-closed（不归 public）。
    return { category: null, metadata: false, segmentId: null };
  }
  for (const segment of tables.ipv6) {
    if (segment.matches(groups)) {
      return {
        category: toCategory(segment.risk),
        metadata: false,
        segmentId: segment.id,
      };
    }
  }
  return { category: "public", metadata: false, segmentId: null };
}

// ── 段表（R76 从 safe-http.util.ts 整段搬来：单一事实源，纯数据）──

const IPV4_DENY_SEGMENTS: readonly SsrfDenySegmentIpv4[] = [
  {
    id: "ipv4-unspecified",
    cidr: "0.0.0.0/8",
    // R91：契约键是 `unspecified`（原先误写成 reserved，导致标签无法拆细）。
    risk: "unspecified",
    matches: (v) => v[0] === 0,
  },
  {
    id: "ipv4-rfc1918-10",
    cidr: "10.0.0.0/8",
    risk: "privateIPv4",
    matches: (v) => v[0] === 10,
  },
  {
    id: "ipv4-cgnat",
    cidr: "100.64.0.0/10",
    risk: "cgnat",
    matches: (v) => v[0] === 100 && v[1] >= 64 && v[1] <= 127,
  },
  {
    id: "ipv4-loopback",
    cidr: "127.0.0.0/8",
    risk: "loopback",
    matches: (v) => v[0] === 127,
  },
  {
    id: "ipv4-link-local-metadata",
    cidr: "169.254.0.0/16",
    risk: "linkLocal",
    matches: (v) => v[0] === 169 && v[1] === 254,
  },
  {
    id: "ipv4-rfc1918-172",
    cidr: "172.16.0.0/12",
    risk: "privateIPv4",
    matches: (v) => v[0] === 172 && v[1] >= 16 && v[1] <= 31,
  },
  {
    id: "ipv4-rfc1918-192",
    cidr: "192.168.0.0/16",
    risk: "privateIPv4",
    matches: (v) => v[0] === 192 && v[1] === 168,
  },
  {
    id: "ipv4-benchmark",
    cidr: "198.18.0.0/15",
    risk: "cgnat",
    matches: (v) => v[0] === 198 && (v[1] === 18 || v[1] === 19),
  },
  {
    id: "ipv4-multicast",
    cidr: "224.0.0.0/4",
    // R91：契约键是 `multicast`。
    risk: "multicast",
    matches: (v) => v[0] >= 224 && v[0] <= 239,
  },
  {
    id: "ipv4-reserved",
    cidr: "240.0.0.0/4",
    risk: "reserved",
    matches: (v) => v[0] >= 240,
  },
];

const IPV6_DENY_SEGMENTS: readonly SsrfDenySegmentIpv6[] = [
  {
    id: "ipv6-unspecified",
    cidr: "::/128",
    // R91：契约键是 `unspecified`。
    risk: "unspecified",
    matches: (g) => g.every((group) => group === 0),
  },
  {
    id: "ipv6-loopback",
    cidr: "::1/128",
    risk: "loopback",
    matches: (g) => g.slice(0, 7).every((group) => group === 0) && g[7] === 1,
  },
  {
    // ⚠️ **契约归类修正（2026-11-05，安全）**：本段原标 `private-lan`。
    // `protocol.json` 的 `networkPolicy.addresses.linkLocal` 明确写
    // 「fc00::/7（ULA，**含 AWS IPv6 元数据 `fd00:ec2::254`**）」且
    // `allowedUnderPrivateNetwork: **false**` ⇒ **恒拒**。
    // 原分类的后果（实测）：`http://[fd00:ec2::254]/latest/` 在**两种开关状态下都被放行**
    // ⇒ **IPv6 云元数据可达**（dispatch / broadcast / package push / gitRepo 全走这条出站闸）。
    // 为什么不是"再给各姿态加一条 ULA 特判"：`assertSafeGitRepoUrl` 早就加过
    // （见其 `isUla` 分支），而**执行器姿态忘了** ⇒ 这正是"每个姿态各自特判"必然产生的漏洞。
    // ⇒ 改**分类本身**：ULA 归 `linkLocal`（契约如此）⇒ 所有姿态自动恒拒，一处修彻底。
    id: "ipv6-unique-local",
    cidr: "fc00::/7",
    risk: "linkLocal",
    // /7 = top 7 bits of the group: 1111 110x → mask 0xfe00 (fc00 or fd00).
    matches: (g) => (g[0] & 0xfe00) === 0xfc00,
  },
  {
    id: "ipv6-link-local",
    cidr: "fe80::/10",
    risk: "linkLocal",
    matches: (g) => (g[0] & 0xffc0) === 0xfe80,
  },
  {
    id: "ipv6-multicast",
    cidr: "ff00::/8",
    // R91：契约键是 `multicast`。
    risk: "multicast",
    matches: (g) => (g[0] & 0xff00) === 0xff00,
  },
];

/**
 * SEC-04: the exported single-facts-source deny table (see the doc above).
 * Frozen so consumers (tests, docs tooling) can iterate the authoritative
 * list but not mutate it.
 */

export const SSRF_DENY_HOST_PATTERNS = Object.freeze({
  ipv4: Object.freeze(IPV4_DENY_SEGMENTS),
  ipv6: Object.freeze(IPV6_DENY_SEGMENTS),
});

/**
 * R89（ADR-034 步骤 1）：**对外暴露的段表**（粗标签形态，保持既有 API 面）。
 *
 * ## 为什么要有这个「两套形态」
 *
 * 内部 `IPV4/IPV6_DENY_SEGMENTS` 的 `risk` 现在存**契约键**（`privateIPv4` /
 * `linkLocal` / `cgnat` / …）—— 那是**单一事实源**；而
 * `SSRF_DENY_HOST_PATTERNS` 是**对外的既有 API 面**（既有 spec 与文档工具按
 * **admin 粗标签**读它）⇒ 导出时用 `endLabels` **反查**回粗标签。
 *
 * ⇒ 对外形态**逐字不变**（`10.0.0.0/8 => private-lan` 等），内部形态收敛到契约键。
 * 粗标签由**调用方注入**（`buildAddressCategoryTables` 的第三参）—— 本模块零 import。
 */
/** 对外暴露的段表形态：`risk` 是**admin 粗标签**（与内部契约键形态不同）。 */
export interface AdminLabelSegment extends Omit<AddressSegment, "risk"> {
  readonly risk: AddressCategory;
}

export function withAdminLabels(
  segments: readonly AddressSegment[],
  endLabels: Readonly<Record<string, AddressCategory>>,
): readonly AdminLabelSegment[] {
  return segments.map((seg) => ({
    ...seg,
    risk: endLabels[seg.risk] ?? (seg.risk as AddressCategory),
  }));
}

/**
 * R78：**装配函数** —— 段表来自本模块（唯一事实源），恒拒表与 `isIP` **由调用方传入**。
 *
 * ## 为什么恒拒表改成入参（而不是在本模块 import 生成物）
 *
 * 契约恒拒表是生成物 `…/generated/protocol-metadata-addresses`。若在这里 import
 * 它，本模块就**带了一条 import**——而仓外探针（子进程 + `--experimental-strip-types`）
 * 对**无扩展名的相对导入**解析不稳（实测 `node:internal/modules/esm/resolve` 报错）。
 * ⇒ 本模块的目标是**零 import**：段表是纯数据（就在本文件里），恒拒表由调用方装。
 *
 * ## 调用方怎么写（两行）
 *
 * ```ts
 * import { METADATA_ADDRESSES } from "../../generated/protocol-metadata-addresses";
 * const tables = buildAddressCategoryTables(isIP, METADATA_ADDRESSES);
 * ```
 *
 * 装配责任在调用方，但**段表只有一份**（crown jewel 仍在本模块，不会被复制）。
 */
export function buildAddressCategoryTables(
  isIP: (addr: string) => number,
  metadataAddresses: readonly string[],
  endLabels: Readonly<Record<string, AddressCategory>>,
): AddressCategoryTables {
  return {
    ipv4: SSRF_DENY_HOST_PATTERNS.ipv4,
    ipv6: SSRF_DENY_HOST_PATTERNS.ipv6,
    metadataAddresses,
    isIP,
    endLabels,
  };
}

// ── 主机名形态：loopback 同义（R79）────────────────────────────────────────
//
// ## 为什么 IP 分类器管不到它们
//
// `classifyAddress` 的第一句就是 `if (!tables.isIP(addr)) return {category: null}` ——
// **主机名不是 IP 字面量**，分类器按设计返回 `null`（"不知道，交给 DNS"）。
// admin 侧此前对 `localhost` / `foo.localhost` 的拒绝，完全依赖 `lookup()` 的结果
// （`localhost` → 127.0.0.1 → loopback；`foo.localhost` → 解析失败 → fail-closed）。
// ⇒ 仓外探针**不做 DNS**，就永远覆盖不到这 2 条契约示例。
//
// ## 语义来源（不是猜的）
//
// 契约 `networkPolicy.addresses.loopback.description` 逐字：
// 「回环地址：IPv4 127.0.0.0/8、IPv6 ::1，**以及主机名 localhost / *.localhost /
// localhost.localdomain**」；`examples` 里就列了 `localhost` 与 `foo.localhost`。
// RFC 6761 §6.3 亦规定 `*.localhost` 为回环专用名。
//
// ⇒ 本函数把这三个形态钉成**纯数据 + 纯判定**，不读 env、不做 DNS、不依 Nest。

/**
 * loopback 专用主机名（契约 `loopback.description` 的三个形态）。
 *
 * 纯数据常量：`localhost`、`localhost.localdomain`（精确匹配）与 `*.localhost`
 * （后缀匹配，由 `isLoopbackHostname` 处理）。
 */
const LOOPBACK_HOSTNAMES: readonly string[] = [
  "localhost",
  "localhost.localdomain",
];

/** 后缀形态（`*.<suffix>`）；同样来自契约 description 的 `*.localhost`。 */
const LOOPBACK_HOSTNAME_SUFFIX = ".localhost";

/**
 * 归一化主机名（小写、去尾点、去 IPv6 方括号）。
 *
 * 为什么要去尾点：`localhost.` 是 DNS 的**绝对名**写法，语义与 `localhost` 相同。
 * 为什么要小写：DNS 名大小写不敏感（`LOCALHOST` 与 `localhost` 同义）。
 */
export function normalizeHostname(host: string): string {
  return (
    String(host ?? "")
      .trim()
      .replace(/^\[|\]$/g, "")
      // R86b：折**所有**连续尾点（不是只折一个）。
      // 为什么：`localhost..` 折一个后剩 `localhost.`，不等于 `localhost` ⇒ 会被判
      // 「非回环」⇒ 放行，而 node/python 都拒 ⇒ 跨端差异（W1 判据实测）。
      // 契约 `loopback.description` 对连续尾点**未表态**（沉默区）⇒ 按 Lead 裁决走
      // **fail-closed**：收紧到「拒绝」，而不是把沉默区解释成放行。
      .replace(/\.+$/, "")
      .toLowerCase()
  );
}

/**
 * 主机名是否 loopback 专用名（`localhost` / `*.localhost` / `localhost.localdomain`）。
 *
 * **只判主机名形态**：IP 字面量一律 `false`（那交给 `classifyAddress`）。
 * 纯函数：零 import、不读 env、不做 DNS。
 */
export function isLoopbackHostname(host: string): boolean {
  const h = normalizeHostname(host);
  if (!h) return false;
  // IP 字面量不归本函数（方括号已剥，`::1` 里的冒号是判据）
  if (LOOPBACK_HOSTNAMES.includes(h)) return true;
  return h.endsWith(LOOPBACK_HOSTNAME_SUFFIX);
}
