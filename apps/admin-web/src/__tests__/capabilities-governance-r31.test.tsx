/**
 * R31 · Capability 治理字段（owner / backer / versionPin / attestation）单测。
 *
 * 覆盖：
 *   · 类型：Capability 四字段精确可空（对齐 capability.entity.ts）；Update 允许 null 清空
 *   · 列：≥1440 全量列展示治理值、缺值显示 —；compact/narrow 列集合与 scroll.x 不回归
 *   · 表单：新建/编辑渲染并回填，payload 带上四字段（新建空值省略 / 编辑 null 清空）
 *   · 校验：versionPin 形态、attestation JSON/封闭键、长度上限；zh/en 成对错误提示
 *   · 手机卡片：治理字段可读
 *   · 纯函数：parseAttestationText / isValidVersionPin / formatAttestation
 *
 * 仅单测 / 内存替身（不触网）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesPage from '../pages/CapabilitiesPage';
import {
  capabilitiesApi,
  type Capability,
  type CapabilityAttestation,
  type CreateCapabilityPayload,
  type UpdateCapabilityPayload,
} from '../api/capabilities';
import {
  buildGovernanceFields,
  formatAttestation,
  governanceCreateFields,
  governanceText,
  governanceUpdateFields,
  isValidVersionPin,
  parseAttestationText,
} from '../pages/capabilities-page/governance-r31';
import { useAuthStore, type AuthUser } from '../store/auth';
import { message } from '../utils/toast';
import i18n from '../i18n';

const authState = vi.hoisted(() => ({
  user: { id: 7, username: 'tester', role: 'admin' } as AuthUser | null,
}));

vi.mock('../api/capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/capabilities')>();
  return {
    ...actual,
    capabilitiesApi: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      resolve: vi.fn(),
      dump: vi.fn(),
      transfer: vi.fn(),
    },
  };
});

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../store/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/auth')>();
  const fakeHook = ((
    selector?: (s: ReturnType<typeof actual.useAuthStore.getState>) => unknown,
  ) =>
    selector
      ? selector({ ...actual.useAuthStore.getState(), user: authState.user })
      : (undefined as never)) as typeof actual.useAuthStore;
  return { ...actual, useAuthStore: Object.assign(fakeHook, actual.useAuthStore) };
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/** 复刻 useListTableCompact / useListTableNarrow / useIsMobile 的媒体查询契约。 */
function setViewportWidth(width: number) {
  window.matchMedia = ((query: string) => ({
    matches:
      query === '(max-width: 1439px)'
        ? width <= 1439
        : query === '(max-width: 1023px)'
          ? width <= 1023
          : query === '(max-width: 768px)'
            ? width <= 768
            : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// ── 编译期类型断言：四字段形状/可空性与后端 entity 精确对齐 ──────────────
type Assert<T extends true> = T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export type R31CapabilityOwnerIsNullable = Assert<Equal<Capability['owner'], string | null>>;
export type R31CapabilityBackerIsNullable = Assert<Equal<Capability['backer'], string | null>>;
export type R31CapabilityVersionPinIsNullable = Assert<
  Equal<Capability['versionPin'], string | null>
>;
export type R31CapabilityAttestationIsNullable = Assert<
  Equal<Capability['attestation'], CapabilityAttestation | null>
>;
export type R31AttestationShape = Assert<
  Equal<CapabilityAttestation, { signer: string; at?: string; scope?: string }>
>;
export type R31UpdateAllowsNullOwner = Assert<
  Equal<UpdateCapabilityPayload['owner'], string | null | undefined>
>;
export type R31UpdateAllowsNullAttestation = Assert<
  Equal<UpdateCapabilityPayload['attestation'], CapabilityAttestation | null | undefined>
>;

const ATTESTATION: CapabilityAttestation = {
  signer: 'user:42|alice',
  at: '2026-11-26T00:00:00Z',
  scope: 'global',
};

const GOVERNED: Capability = {
  id: '11111111-2222-4333-8444-555555555555',
  key: 'browser',
  kind: 'mcp',
  label: '浏览器能力',
  description: '浏览器自动化',
  version: '1.2.0',
  source: { type: 'builtin' },
  visibility: 'global',
  scope: { mode: 'managed', guidance: 'L2' },
  manifest: { timeout: 60 },
  enabled: true,
  createdBy: null,
  owner: 'user:42|alice',
  backer: 'role:platform-eng',
  versionPin: '1.2.3',
  attestation: ATTESTATION,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

const UNGOVERNED: Capability = {
  id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  key: 'filesystem',
  kind: 'skill',
  label: '文件能力',
  description: null,
  version: '2.0.0',
  source: { type: 'registry', ref: 'local' },
  visibility: 'private',
  scope: { mode: 'self_service', guidance: 'L3' },
  manifest: {},
  enabled: false,
  createdBy: null,
  owner: null,
  backer: null,
  versionPin: null,
  attestation: null,
  createdAt: '2026-01-03T00:00:00.000Z',
  updatedAt: '2026-01-03T00:00:00.000Z',
};

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesPage />
    </QueryClientProvider>,
  );
}

async function openCreateModal() {
  fireEvent.click(screen.getByRole('button', { name: /新建能力/ }));
  return screen.findByRole('dialog');
}

async function openFirstEditModal() {
  fireEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]);
  return screen.findByRole('dialog');
}

const headerTexts = (): string[] =>
  Array.from(document.querySelectorAll('.ant-table thead th'))
    .map((th) => (th.textContent ?? '').trim())
    .filter((text) => text.length > 0);

const tableScrollWidth = (): number => {
  const table = document.querySelector('.ant-table-content table') as HTMLElement | null;
  expect(table).not.toBeNull();
  return Number.parseFloat(table!.style.width);
};

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  authState.user = { id: 7, username: 'tester', role: 'admin' };
  setViewportWidth(1440);
  vi.mocked(capabilitiesApi.list).mockReset().mockResolvedValue([GOVERNED, UNGOVERNED]);
  vi.mocked(capabilitiesApi.create).mockReset().mockResolvedValue(GOVERNED);
  vi.mocked(capabilitiesApi.update).mockReset().mockResolvedValue(GOVERNED);
  vi.mocked(capabilitiesApi.remove).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(capabilitiesApi.resolve).mockReset().mockResolvedValue({
    key: 'browser',
    effective: {},
    decision: 'allow',
  });
  vi.mocked(capabilitiesApi.dump).mockReset().mockResolvedValue({ key: 'browser', dump: [] });
  vi.mocked(capabilitiesApi.transfer).mockReset().mockResolvedValue(GOVERNED);
  vi.mocked(message.success).mockClear();
  vi.mocked(message.error).mockClear();
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe('R31 治理字段：类型与纯函数', () => {
  it('Capability 值可同时携带四字段 / 全 null（编译期断言 + 运行期形状）', () => {
    expect(GOVERNED.owner).toBe('user:42|alice');
    expect(GOVERNED.attestation).toEqual(ATTESTATION);
    expect(UNGOVERNED.attestation).toBeNull();
    const update: UpdateCapabilityPayload = {
      owner: null,
      backer: null,
      versionPin: null,
      attestation: null,
    };
    expect(update.owner).toBeNull();
    const create: CreateCapabilityPayload = {
      key: 'x',
      kind: 'skill',
      label: 'X',
      visibility: 'private',
      manifest: {},
      owner: 'user:1|a',
      backer: 'role:b',
      versionPin: '1.2.3',
      attestation: { signer: 'user:1|a' },
    };
    expect(create.versionPin).toBe('1.2.3');
    expect(useAuthStore).toBeTruthy();
  });

  it('parseAttestationText：空 = null；封闭键 + signer 非空才通过', () => {
    expect(parseAttestationText('')).toEqual({ ok: true, value: null });
    expect(parseAttestationText('  ')).toEqual({ ok: true, value: null });
    expect(parseAttestationText(JSON.stringify({ signer: 'user:1|a' }))).toEqual({
      ok: true,
      value: { signer: 'user:1|a' },
    });
    expect(
      parseAttestationText(JSON.stringify({ signer: ' user:1|a ', scope: 'project', at: '2026-01-01' })),
    ).toEqual({ ok: true, value: { signer: 'user:1|a', scope: 'project', at: '2026-01-01' } });
    expect(parseAttestationText('not json')).toEqual({ ok: false, reason: 'invalidJson' });
    expect(parseAttestationText('[]')).toEqual({ ok: false, reason: 'invalidShape' });
    expect(parseAttestationText('{}')).toEqual({ ok: false, reason: 'invalidShape' });
    expect(parseAttestationText('{"signer":""}')).toEqual({ ok: false, reason: 'invalidShape' });
    expect(parseAttestationText('{"signer":"x","extra":1}')).toEqual({
      ok: false,
      reason: 'invalidShape',
    });
    expect(parseAttestationText('{"signer":"x","at":1}')).toEqual({
      ok: false,
      reason: 'invalidShape',
    });
  });

  it('isValidVersionPin：semver / 40·64 hex 合法；空不钉版本；其余拒绝', () => {
    expect(isValidVersionPin('')).toBe(true);
    expect(isValidVersionPin(undefined)).toBe(true);
    expect(isValidVersionPin('1.2.3')).toBe(true);
    expect(isValidVersionPin('1.2.3-rc.1+build.7')).toBe(true);
    expect(isValidVersionPin('a'.repeat(40))).toBe(true);
    expect(isValidVersionPin('A'.repeat(64))).toBe(true);
    expect(isValidVersionPin('latest')).toBe(false);
    expect(isValidVersionPin('v1.2.3')).toBe(false);
    expect(isValidVersionPin('1.2')).toBe(false);
    expect(isValidVersionPin('a'.repeat(39))).toBe(false);
    expect(isValidVersionPin('a'.repeat(65))).toBe(false);
  });

  it('formatAttestation / governanceText：缺值一律 —，不伪造', () => {
    expect(governanceText(null)).toBe('—');
    expect(governanceText('')).toBe('—');
    expect(governanceText('  ')).toBe('—');
    expect(governanceText('user:1|a')).toBe('user:1|a');
    expect(formatAttestation(null)).toBe('—');
    expect(formatAttestation({ signer: '  ' })).toBe('—');
    expect(formatAttestation({ signer: 'user:1|a' })).toBe('user:1|a');
    expect(formatAttestation(ATTESTATION)).toBe('user:42|alice · global · 2026-11-26T00:00:00Z');
  });

  it('buildGovernanceFields：trim 归一、空串 → null；非法返回对应词条 key', () => {
    const ok = buildGovernanceFields({
      owner: ' user:1|a ',
      backer: '',
      versionPin: '1.2.3',
      attestationText: '{"signer":"user:1|a"}',
    });
    expect(ok).toEqual({
      ok: true,
      fields: {
        owner: 'user:1|a',
        backer: null,
        versionPin: '1.2.3',
        attestation: { signer: 'user:1|a' },
      },
    });
    expect(buildGovernanceFields({ owner: 'x'.repeat(129) })).toEqual({
      ok: false,
      messageKey: 'capabilities.field.owner.max',
    });
    expect(buildGovernanceFields({ backer: 'x'.repeat(129) })).toEqual({
      ok: false,
      messageKey: 'capabilities.field.backer.max',
    });
    expect(buildGovernanceFields({ versionPin: 'latest' })).toEqual({
      ok: false,
      messageKey: 'capabilities.field.versionPin.invalid',
    });
    expect(buildGovernanceFields({ attestationText: '{' })).toEqual({
      ok: false,
      messageKey: 'capabilities.field.attestation.invalidJson',
    });
    expect(buildGovernanceFields({ attestationText: '{"signer":""}' })).toEqual({
      ok: false,
      messageKey: 'capabilities.field.attestation.invalidShape',
    });

    const fields = ok.ok ? ok.fields : null;
    expect(fields).not.toBeNull();
    expect(governanceCreateFields(fields!)).toEqual({
      owner: 'user:1|a',
      versionPin: '1.2.3',
      attestation: { signer: 'user:1|a' },
    });
    expect(governanceUpdateFields(fields!)).toEqual({
      owner: 'user:1|a',
      backer: null,
      versionPin: '1.2.3',
      attestation: { signer: 'user:1|a' },
    });
  });
});

describe('R31 列表列：全量展示 + 缺值占位 + compact/narrow 不回归', () => {
  it('≥1440 全量列含治理四列，值如实展示，null 显示 —', async () => {
    renderPage();
    await screen.findByText('browser');

    expect(headerTexts()).toContain('发布者');
    expect(headerTexts()).toContain('背书方');
    expect(headerTexts()).toContain('钉死版本');
    expect(headerTexts()).toContain('背书声明');

    expect(screen.getByTestId('cap-owner-browser').textContent).toBe('user:42|alice');
    expect(screen.getByTestId('cap-backer-browser').textContent).toBe('role:platform-eng');
    expect(screen.getByTestId('cap-version-pin-browser').textContent).toBe('1.2.3');
    expect(screen.getByTestId('cap-attestation-browser').textContent).toBe(
      'user:42|alice · global · 2026-11-26T00:00:00Z',
    );

    expect(screen.getByTestId('cap-owner-filesystem').textContent).toBe('—');
    expect(screen.getByTestId('cap-backer-filesystem').textContent).toBe('—');
    expect(screen.getByTestId('cap-version-pin-filesystem').textContent).toBe('—');
    expect(screen.getByTestId('cap-attestation-filesystem').textContent).toBe('—');
  });

  it('1024 紧凑列集合不变（不含治理列），scroll.x 仍 720', async () => {
    setViewportWidth(1024);
    renderPage();
    await screen.findByText('browser');

    expect(headerTexts()).toEqual(['标识', '类型', '名称', '启用', '操作']);
    expect(tableScrollWidth()).toBe(720);
    expect(document.querySelector('.ant-table-wrapper.cx-table-scroll')).not.toBeNull();
    expect(screen.queryByTestId('cap-owner-browser')).toBeNull();
  });

  it('820 窄屏列集合不变，scroll.x 仍 580', async () => {
    setViewportWidth(820);
    renderPage();
    await screen.findByText('browser');

    expect(headerTexts()).toEqual(['标识', '名称', '启用', '操作']);
    expect(tableScrollWidth()).toBe(580);
    expect(screen.queryByTestId('cap-owner-browser')).toBeNull();
  });

  it('≤768 手机卡片展示治理字段与缺值占位', async () => {
    setViewportWidth(390);
    renderPage();
    await screen.findByTestId('capabilities-mobile-list');

    const owner = await screen.findByTestId('cap-mobile-owner-browser');
    expect(owner.textContent).toContain('user:42|alice');
    expect(screen.getByTestId('cap-mobile-backer-browser').textContent).toContain('role:platform-eng');
    expect(screen.getByTestId('cap-mobile-version-pin-browser').textContent).toContain('1.2.3');
    expect(screen.getByTestId('cap-mobile-attestation-browser').textContent).toContain('user:42|alice');
    expect(screen.getByTestId('cap-mobile-owner-filesystem').textContent).toContain('—');
    expect(screen.getByTestId('cap-mobile-attestation-filesystem').textContent).toContain('—');
  });
});

describe('R31 表单：渲染 / 回填 / payload', () => {
  it('新建：四个治理字段可见，提交 payload 带治理字段并刷新列表', async () => {
    renderPage();
    await screen.findByText('browser');
    expect(capabilitiesApi.list).toHaveBeenCalledTimes(1);
    const dialog = await openCreateModal();

    expect(within(dialog).getByTestId('cap-owner')).toBeTruthy();
    expect(within(dialog).getByTestId('cap-backer')).toBeTruthy();
    expect(within(dialog).getByTestId('cap-version-pin')).toBeTruthy();
    expect(within(dialog).getByTestId('cap-attestation')).toBeTruthy();
    expect(within(dialog).getByText('发布者（owner）')).toBeTruthy();
    expect(within(dialog).getByText('背书方（backer）')).toBeTruthy();
    expect(within(dialog).getByText('钉死版本（versionPin）')).toBeTruthy();
    expect(within(dialog).getByText('背书声明（attestation，JSON）')).toBeTruthy();

    fireEvent.change(within(dialog).getByTestId('cap-key'), { target: { value: 'new_cap' } });
    fireEvent.change(within(dialog).getByTestId('cap-label'), { target: { value: '治理能力' } });
    fireEvent.change(within(dialog).getByTestId('cap-owner'), {
      target: { value: 'user:42|alice' },
    });
    fireEvent.change(within(dialog).getByTestId('cap-backer'), {
      target: { value: 'role:platform-eng' },
    });
    fireEvent.change(within(dialog).getByTestId('cap-version-pin'), {
      target: { value: '1.2.3-rc.1+build.7' },
    });
    fireEvent.change(within(dialog).getByTestId('cap-attestation'), {
      target: { value: JSON.stringify(ATTESTATION) },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));
    await waitFor(() => expect(capabilitiesApi.create).toHaveBeenCalledTimes(1));
    expect(capabilitiesApi.create).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'new_cap',
        label: '治理能力',
        owner: 'user:42|alice',
        backer: 'role:platform-eng',
        versionPin: '1.2.3-rc.1+build.7',
        attestation: ATTESTATION,
      }),
    );
    await waitFor(() => expect(capabilitiesApi.list).toHaveBeenCalledTimes(2));
  });

  it('新建：治理字段留空时不发送伪值（payload 不含四字段）', async () => {
    renderPage();
    await screen.findByText('browser');
    const dialog = await openCreateModal();

    fireEvent.change(within(dialog).getByTestId('cap-key'), { target: { value: 'bare_cap' } });
    fireEvent.change(within(dialog).getByTestId('cap-label'), { target: { value: '无背书能力' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));

    await waitFor(() => expect(capabilitiesApi.create).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(capabilitiesApi.create).mock.calls[0][0];
    expect(payload).not.toHaveProperty('owner');
    expect(payload).not.toHaveProperty('backer');
    expect(payload).not.toHaveProperty('versionPin');
    expect(payload).not.toHaveProperty('attestation');
  });

  it('编辑：回填当前治理值，提交 update 带四字段；清空提交 null', async () => {
    renderPage();
    await screen.findByText('browser');
    const dialog = await openFirstEditModal();

    expect((within(dialog).getByTestId('cap-owner') as HTMLInputElement).value).toBe(
      'user:42|alice',
    );
    expect((within(dialog).getByTestId('cap-backer') as HTMLInputElement).value).toBe(
      'role:platform-eng',
    );
    expect((within(dialog).getByTestId('cap-version-pin') as HTMLInputElement).value).toBe('1.2.3');
    expect((within(dialog).getByTestId('cap-attestation') as HTMLTextAreaElement).value).toBe(
      JSON.stringify(ATTESTATION, null, 2),
    );

    fireEvent.change(within(dialog).getByTestId('cap-owner'), {
      target: { value: 'user:43|bob' },
    });
    fireEvent.change(within(dialog).getByTestId('cap-backer'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByTestId('cap-version-pin'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByTestId('cap-attestation'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));

    await waitFor(() => expect(capabilitiesApi.update).toHaveBeenCalledTimes(1));
    expect(capabilitiesApi.update).toHaveBeenCalledWith(
      GOVERNED.id,
      expect.objectContaining({
        owner: 'user:43|bob',
        backer: null,
        versionPin: null,
        attestation: null,
      }),
    );
    const [, changes] = vi.mocked(capabilitiesApi.update).mock.calls[0];
    expect(changes).not.toHaveProperty('key');
    await waitFor(() => expect(capabilitiesApi.list).toHaveBeenCalledTimes(2));
  });
});

describe('R31 表单校验：非法输入不发请求，zh/en 错误提示成对', () => {
  it.each([
    ['versionPin 非法', 'cap-version-pin', 'v1.2.3', /钉死版本必须为语义化版本/],
    ['attestation 非 JSON', 'cap-attestation', '{not-json', /背书声明不是合法 JSON 对象/],
    ['attestation 未知键', 'cap-attestation', '{"signer":"x","extra":1}', /只允许 signer \/ at \/ scope/],
    ['attestation signer 为空', 'cap-attestation', '{"signer":""}', /signer.*非空/],
  ])('%s 时前端拦截并展示错误', async (_name, testId, value, pattern) => {
    renderPage();
    await screen.findByText('browser');
    const dialog = await openCreateModal();
    fireEvent.change(within(dialog).getByTestId('cap-key'), { target: { value: 'bad_cap' } });
    fireEvent.change(within(dialog).getByTestId('cap-label'), { target: { value: '非法治理' } });
    fireEvent.change(within(dialog).getByTestId(testId), { target: { value } });
    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));

    expect(await screen.findByText(pattern)).toBeTruthy();
    expect(capabilitiesApi.create).not.toHaveBeenCalled();
  });

  it('owner / backer 超过 128 字符被拦截', async () => {
    renderPage();
    await screen.findByText('browser');
    const dialog = await openCreateModal();
    fireEvent.change(within(dialog).getByTestId('cap-owner'), {
      target: { value: 'x'.repeat(129) },
    });
    fireEvent.change(within(dialog).getByTestId('cap-backer'), {
      target: { value: 'y'.repeat(129) },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /提\s*交/ }));

    expect(await screen.findByText('发布者最长 128 个字符。')).toBeTruthy();
    expect(await screen.findByText('背书方最长 128 个字符。')).toBeTruthy();
    expect(capabilitiesApi.create).not.toHaveBeenCalled();
  });

  it('英文界面校验错误提示走 en 词条（非中文回退）', async () => {
    await i18n.changeLanguage('en');
    renderPage();
    await screen.findByText('browser');
    fireEvent.click(screen.getByRole('button', { name: /New capability/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByTestId('cap-version-pin'), {
      target: { value: 'latest' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Submit/ }));

    expect(
      await screen.findByText(/Version pin must be a semantic version/),
    ).toBeTruthy();
    expect(screen.queryByText(/钉死版本必须为语义化版本/)).toBeNull();
    expect(capabilitiesApi.create).not.toHaveBeenCalled();
  });

  it('zh / en 两侧字节级键集一致（治理新增词条成对）', async () => {
    const [zhMod, enMod] = await Promise.all([
      import('../locales/groups/capabilities.zh'),
      import('../locales/groups/capabilities.en'),
    ]);
    const zhKeys = Object.keys(zhMod.default).sort();
    const enKeys = Object.keys(enMod.default).sort();
    expect(enKeys).toEqual(zhKeys);
    const governanceKeys = zhKeys.filter(
      (k) => /\.(owner|backer|versionPin|attestation)/.test(k) && !k.endsWith('.aria'),
    );
    expect(governanceKeys.length).toBeGreaterThanOrEqual(14);
  });
});
