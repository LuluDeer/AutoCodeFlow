import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n';
import McpHubProfilesPanelDefault, {
  McpHubProfilesPanel,
} from './McpHubProfilesPanel';
import {
  MCP_HUB_TOKEN_PLACEHOLDER,
  buildCreateMcpHubProfilePayload,
  buildSafeStreamableHttpSnippet,
  extractSchemaParamSummary,
  isValidMcpHubSlug,
  parseGlobLines,
  slugifyMcpHubInput,
  splitNamespacedToolName,
  type McpHubProfileView,
  type McpHubToolsPreviewResponse,
} from './mcpHubTypes';
import {
  createMcpHubProfile,
  deleteMcpHubProfile,
  getMcpHubToolsPreview,
  listMcpHubProfiles,
  updateMcpHubProfile,
} from '../../api/mcpHub';
import { mcpServersApi } from './api';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';

vi.mock('../../api/mcpHub', () => ({
  listMcpHubProfiles: vi.fn(),
  createMcpHubProfile: vi.fn(),
  updateMcpHubProfile: vi.fn(),
  deleteMcpHubProfile: vi.fn(),
  getMcpHubToolsPreview: vi.fn(),
}));

vi.mock('./api', () => ({
  mcpServersApi: {
    list: vi.fn(),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const api = vi.mocked({
  listMcpHubProfiles,
  createMcpHubProfile,
  updateMcpHubProfile,
  deleteMcpHubProfile,
  getMcpHubToolsPreview,
});
const mockServersList = vi.mocked(mcpServersApi.list);
const mockCopyText = vi.mocked(copyText);
const mockMessage = vi.mocked(message);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
window.matchMedia = vi.fn().mockImplementation((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const SERVER_A_ID = '11111111-1111-4111-8111-111111111111';
const SERVER_B_ID = '22222222-2222-4222-8222-222222222222';

const SAMPLE_PROGRESSIVE_PROFILE: McpHubProfileView = {
  id: 'aaaa1111-1111-4111-8111-111111111111',
  slug: 'eng-readonly-hub',
  name: 'Engineering Read-Only Hub',
  description: 'Aggregated read-only repository and issue trackers for coding agents',
  enabled: true,
  allowedServerIds: [SERVER_A_ID, SERVER_B_ID],
  toolAllowGlobs: ['github__*', 'jira__get_*'],
  toolDenyGlobs: ['*delete*', '*drop*'],
  readOnlyOnly: true,
  progressiveDiscoveryThreshold: 40,
  rpmLimit: 120,
  projectId: null,
  createdBy: 1,
  createdAt: '2026-12-26T08:00:00.000Z',
  updatedAt: '2026-12-27T04:00:00.000Z',
  projectedToolCount: 52,
  exposedToolCount: 2,
  matchedServerCount: 2,
  progressiveMode: true,
  endpointUrl: 'https://acf.example.com/api/mcp-hub/rpc/eng-readonly-hub',
};

const SAMPLE_DIRECT_PROFILE: McpHubProfileView = {
  id: 'bbbb2222-2222-4222-8222-222222222222',
  slug: 'ops-write-hub',
  name: 'Ops Controlled Write Hub',
  description: 'Narrow ops tools for oncall runbooks',
  enabled: false,
  allowedServerIds: [SERVER_A_ID],
  toolAllowGlobs: ['*'],
  toolDenyGlobs: [],
  readOnlyOnly: false,
  progressiveDiscoveryThreshold: 40,
  rpmLimit: 30,
  projectId: null,
  createdBy: 1,
  createdAt: '2026-12-25T08:00:00.000Z',
  updatedAt: '2026-12-26T10:00:00.000Z',
  projectedToolCount: 8,
  exposedToolCount: 8,
  matchedServerCount: 1,
  progressiveMode: false,
  endpointUrl: 'https://acf.example.com/api/mcp-hub/rpc/ops-write-hub',
};

const SAMPLE_PREVIEW_PROGRESSIVE: McpHubToolsPreviewResponse = {
  profile: SAMPLE_PROGRESSIVE_PROFILE,
  progressiveMode: true,
  progressiveDiscoveryThreshold: 40,
  totalCandidateServers: 2,
  matchedEnabledServers: 2,
  totalUpstreamTools: 70,
  filteredByDenyGlob: 5,
  filteredByAllowGlob: 3,
  filteredByReadOnly: 10,
  projectedToolCount: 52,
  exposedToolCount: 2,
  metaToolNames: ['search_hub_tools', 'call_hub_tool'],
  tools: [
    {
      namespacedName: 'github__list_pull_requests',
      toolName: 'list_pull_requests',
      serverId: SERVER_A_ID,
      serverName: 'GitHub Enterprise',
      serverSlug: 'github',
      description: 'List open pull requests in a repository',
      inputSchema: {
        type: 'object',
        properties: {
          owner: { type: 'string' },
          repo: { type: 'string' },
          state: { type: 'string' },
        },
        required: ['owner', 'repo'],
      },
      readOnly: true,
      readOnlyHint: true,
      readOnlySource: 'hint',
    },
    {
      namespacedName: 'jira__get_issue',
      toolName: 'get_issue',
      serverId: SERVER_B_ID,
      serverName: 'Jira Cloud',
      serverSlug: 'jira',
      description: 'Fetch issue metadata by key',
      inputSchema: {
        type: 'object',
        properties: {
          issueKey: { type: 'string' },
        },
        required: ['issueKey'],
      },
      readOnly: true,
      readOnlyHint: null,
      readOnlySource: 'verb',
    },
  ],
  exposedTools: [
    {
      name: 'search_hub_tools',
      description: 'Search projected tools via BM25',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'call_hub_tool',
      description: 'Invoke a discovered hub tool by namespaced name',
      inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
    },
  ],
  endpointUrl: 'https://acf.example.com/api/mcp-hub/rpc/eng-readonly-hub',
  clientConfigSnippet: JSON.stringify(
    {
      mcpServers: {
        'acf-eng-readonly-hub': {
          transport: 'streamable-http',
          url: 'https://acf.example.com/api/mcp-hub/rpc/eng-readonly-hub',
          headers: {
            Authorization: `Bearer ${MCP_HUB_TOKEN_PLACEHOLDER}`,
          },
        },
      },
    },
    null,
    2,
  ),
  clientConfig: {
    mcpServers: {
      'acf-eng-readonly-hub': {
        transport: 'streamable-http',
        url: 'https://acf.example.com/api/mcp-hub/rpc/eng-readonly-hub',
        headers: {
          Authorization: `Bearer ${MCP_HUB_TOKEN_PLACEHOLDER}`,
        },
      },
    },
  },
};

function renderPanel(props?: { canManage?: boolean; projectId?: string }) {
  return render(
    <I18nextProvider i18n={i18n}>
      <McpHubProfilesPanel {...props} />
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('en');
  api.listMcpHubProfiles.mockResolvedValue({
    items: [SAMPLE_PROGRESSIVE_PROFILE, SAMPLE_DIRECT_PROFILE],
    total: 2,
  });
  api.getMcpHubToolsPreview.mockResolvedValue(SAMPLE_PREVIEW_PROGRESSIVE);
  mockServersList.mockResolvedValue({
    items: [
      {
        id: SERVER_A_ID,
        name: 'GitHub Enterprise',
        url: 'https://mcp.github.local',
        enabled: true,
        allowPrivateNetwork: false,
        status: 'connected',
        lastError: null,
        lastConnectedAt: '2026-12-27T03:00:00.000Z',
        toolCount: 40,
        toolsHash: 'abc',
        hasToken: true,
        toolsCache: [],
        createdBy: 1,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-27T03:00:00.000Z',
      },
    ],
    list: [],
    total: 1,
    page: 1,
    pageSize: 100,
    totalPages: 1,
  });
  mockCopyText.mockResolvedValue(true);
});

describe('mcpHubTypes pure helpers', () => {
  it('validates and derives lowercase kebab-case slugs', () => {
    expect(isValidMcpHubSlug('eng-readonly-hub')).toBe(true);
    expect(isValidMcpHubSlug('a')).toBe(true);
    expect(isValidMcpHubSlug('-bad-slug')).toBe(false);
    expect(isValidMcpHubSlug('Bad_Slug')).toBe(false);
    expect(isValidMcpHubSlug('')).toBe(false);
    expect(slugifyMcpHubInput('  Engineering Read-Only Hub!  ')).toBe(
      'engineering-read-only-hub',
    );
  });

  it('parses glob lists and splits namespaced tool identifiers', () => {
    expect(parseGlobLines('github__*, jira__get_*\ngithub__*')).toEqual([
      'github__*',
      'jira__get_*',
    ]);
    expect(splitNamespacedToolName('github__list_pull_requests')).toEqual({
      serverSlug: 'github',
      toolName: 'list_pull_requests',
    });
    expect(splitNamespacedToolName('plain_tool')).toEqual({
      serverSlug: null,
      toolName: 'plain_tool',
    });
    expect(
      extractSchemaParamSummary({
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'number' } },
        required: ['a'],
      }),
    ).toEqual({ total: 2, required: 1, keys: ['a', 'b'] });
  });

  it('sanitizes Streamable-HTTP client snippets so raw secrets never leak', () => {
    const leakyRaw = JSON.stringify({
      mcpServers: {
        'acf-eng-readonly-hub': {
          transport: 'streamable-http',
          url: 'https://acf.example.com/api/mcp-hub/rpc/eng-readonly-hub',
          headers: {
            authorization: 'Bearer acf_live_secret_do_not_leak_999',
          },
        },
      },
    });
    const safe = buildSafeStreamableHttpSnippet({
      slug: 'eng-readonly-hub',
      endpointUrl: 'https://acf.example.com/api/mcp-hub/rpc/eng-readonly-hub',
      rawSnippet: leakyRaw,
    });
    expect(safe).not.toContain('acf_live_secret_do_not_leak_999');
    expect(safe).toContain(`Bearer ${MCP_HUB_TOKEN_PLACEHOLDER}`);
    const parsed = JSON.parse(safe);
    expect(
      parsed.mcpServers['acf-eng-readonly-hub'].headers.Authorization,
    ).toBe(`Bearer ${MCP_HUB_TOKEN_PLACEHOLDER}`);
  });

  it('builds strictly whitelisted CreateMcpHubProfilePayload', () => {
    const payload = buildCreateMcpHubProfilePayload({
      slug: ' Eng-Hub ',
      name: '  Eng Hub  ',
      description: '   ',
      enabled: true,
      allowedServerIds: [SERVER_A_ID, SERVER_A_ID],
      toolAllowGlobs: [],
      toolDenyGlobs: ['*delete*'],
      readOnlyOnly: true,
      progressiveDiscoveryThreshold: 99999,
      rpmLimit: 0,
      projectId: '',
    });
    expect(payload).toEqual({
      slug: 'eng-hub',
      name: 'Eng Hub',
      description: null,
      enabled: true,
      allowedServerIds: [SERVER_A_ID],
      toolAllowGlobs: ['*'],
      toolDenyGlobs: ['*delete*'],
      readOnlyOnly: true,
      progressiveDiscoveryThreshold: 5000,
      rpmLimit: 1,
      projectId: null,
    });
  });
});

describe('McpHubProfilesPanel', () => {
  it('exports default component identical to named export for React.lazy', () => {
    expect(McpHubProfilesPanelDefault).toBe(McpHubProfilesPanel);
  });

  it('renders profile directory cards with slug, lock, BM25 threshold, RPM cap, and projected tools', async () => {
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('mcp-hub-card-eng-readonly-hub')).toBeTruthy();
    });

    const card = screen.getByTestId('mcp-hub-card-eng-readonly-hub');
    expect(within(card).getByTestId('mcp-hub-slug-eng-readonly-hub').textContent).toBe(
      'eng-readonly-hub',
    );
    expect(within(card).getByTestId('mcp-hub-status-eng-readonly-hub').textContent).toContain(
      'Enabled',
    );
    expect(within(card).getByTestId('mcp-hub-lock-eng-readonly-hub').textContent).toContain(
      'Read-Only Locked',
    );
    expect(within(card).getByTestId('mcp-hub-bm25-eng-readonly-hub').textContent).toContain(
      '40',
    );
    expect(within(card).getByTestId('mcp-hub-rpm-eng-readonly-hub').textContent).toContain(
      '120 RPM',
    );
    expect(within(card).getByTestId('mcp-hub-projected-eng-readonly-hub').textContent).toBe(
      '52',
    );
    expect(screen.getByTestId('mcp-hub-kpi-total').textContent).toContain('2');
    expect(screen.getByTestId('mcp-hub-kpi-readonly').textContent).toContain('1');
  });

  it('strictly disables Create, Toggle, Edit, and Delete when canManage is false while keeping Preview enabled', async () => {
    renderPanel({ canManage: false });

    await waitFor(() => {
      expect(screen.getByTestId('mcp-hub-card-eng-readonly-hub')).toBeTruthy();
    });

    expect(screen.getByTestId('mcp-hub-readonly-banner')).toBeTruthy();
    expect(
      (screen.getByTestId('mcp-hub-create-btn') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('mcp-hub-toggle-eng-readonly-hub') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('mcp-hub-edit-btn-eng-readonly-hub') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('mcp-hub-delete-btn-eng-readonly-hub') as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Preview remains enabled for read-only viewers
    const previewBtn = screen.getByTestId(
      'mcp-hub-preview-btn-eng-readonly-hub',
    ) as HTMLButtonElement;
    expect(previewBtn.disabled).toBe(false);
    expect(mockServersList).not.toHaveBeenCalled();
  });

  it('supports ADMIN toggle, create, and delete mutations against /mcp-hub/profiles', async () => {
    const toggled: McpHubProfileView = {
      ...SAMPLE_PROGRESSIVE_PROFILE,
      enabled: false,
    };
    api.updateMcpHubProfile.mockResolvedValue(toggled);

    const created: McpHubProfileView = {
      ...SAMPLE_DIRECT_PROFILE,
      id: 'cccc3333-3333-4333-8333-333333333333',
      slug: 'qa-readonly-hub',
      name: 'QA Readonly Hub',
      enabled: true,
      readOnlyOnly: true,
      rpmLimit: 60,
    };
    api.createMcpHubProfile.mockResolvedValue(created);
    api.deleteMcpHubProfile.mockResolvedValue({
      deleted: true,
      id: SAMPLE_DIRECT_PROFILE.id,
      slug: SAMPLE_DIRECT_PROFILE.slug,
    });

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('mcp-hub-toggle-eng-readonly-hub')).toBeTruthy();
    });

    // Toggle profile enabled state
    fireEvent.click(screen.getByTestId('mcp-hub-toggle-eng-readonly-hub'));
    await waitFor(() => {
      expect(api.updateMcpHubProfile).toHaveBeenCalledWith(
        SAMPLE_PROGRESSIVE_PROFILE.id,
        { enabled: false },
      );
    });

    // Create new profile via Drawer
    fireEvent.click(screen.getByTestId('mcp-hub-create-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('mcp-hub-editor-form')).toBeTruthy();
    });
    expect(mockServersList).toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('mcp-hub-input-name'), {
      target: { value: 'QA Readonly Hub' },
    });
    expect(
      (screen.getByTestId('mcp-hub-input-slug') as HTMLInputElement).value,
    ).toBe('qa-readonly-hub');

    fireEvent.click(screen.getByTestId('mcp-hub-editor-submit'));
    await waitFor(() => {
      expect(api.createMcpHubProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'qa-readonly-hub',
          name: 'QA Readonly Hub',
          enabled: true,
          readOnlyOnly: true,
          progressiveDiscoveryThreshold: 40,
          rpmLimit: 60,
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('mcp-hub-card-qa-readonly-hub')).toBeTruthy();
    });

    // Delete profile with Popconfirm
    fireEvent.click(screen.getByTestId('mcp-hub-delete-btn-ops-write-hub'));
    const confirmBtn = await screen.findByRole('button', { name: 'Delete' });
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(api.deleteMcpHubProfile).toHaveBeenCalledWith(
        SAMPLE_DIRECT_PROFILE.id,
      );
    });
  });

  it('opens Tools Projection Preview drawer, renders namespaced tools, progressive meta-tools, BM25 search, and copies sanitized Streamable-HTTP JSON', async () => {
    renderPanel({ canManage: false });

    await waitFor(() => {
      expect(
        screen.getByTestId('mcp-hub-preview-btn-eng-readonly-hub'),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('mcp-hub-preview-btn-eng-readonly-hub'));

    await waitFor(() => {
      expect(api.getMcpHubToolsPreview).toHaveBeenCalledWith(
        'eng-readonly-hub',
        undefined,
        expect.any(AbortSignal),
      );
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('mcp-hub-progressive-indicator'),
      ).toBeTruthy();
    });

    // Progressive mode meta-tools visible
    expect(
      screen.getByTestId('mcp-hub-meta-tool-search_hub_tools').textContent,
    ).toBe('search_hub_tools');
    expect(
      screen.getByTestId('mcp-hub-meta-tool-call_hub_tool').textContent,
    ).toBe('call_hub_tool');

    // Namespaced tools rendered
    expect(screen.getByText('list_pull_requests')).toBeTruthy();
    expect(screen.getByText('get_issue')).toBeTruthy();

    // 1-click Copy Streamable-HTTP client config JSON via copyText
    const snippetPre = screen.getByTestId('mcp-hub-client-config-pre');
    expect(snippetPre.textContent).toContain('streamable-http');
    expect(snippetPre.textContent).toContain(MCP_HUB_TOKEN_PLACEHOLDER);

    fireEvent.click(screen.getByTestId('mcp-hub-copy-config-btn'));
    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledTimes(1);
    });
    expect(mockMessage.success).toHaveBeenCalled();
    const copiedJson = mockCopyText.mock.calls[0][0];
    expect(copiedJson).toContain(
      'https://acf.example.com/api/mcp-hub/rpc/eng-readonly-hub',
    );
    expect(copiedJson).toContain(`Bearer ${MCP_HUB_TOKEN_PLACEHOLDER}`);

    // Live BM25 search preview (?q=...)
    api.getMcpHubToolsPreview.mockResolvedValueOnce({
      ...SAMPLE_PREVIEW_PROGRESSIVE,
      searchPreview: {
        query: 'pull request',
        totalIndexed: 52,
        matches: [
          {
            name: 'github__list_pull_requests',
            serverId: SERVER_A_ID,
            score: 4.82,
            matchedTokens: ['pull', 'request'],
            description: 'List open pull requests in a repository',
          },
        ],
        nearestSuggestion: null,
      },
    });
    fireEvent.change(screen.getByTestId('mcp-hub-bm25-input'), {
      target: { value: 'pull request' },
    });
    fireEvent.click(screen.getByTestId('mcp-hub-bm25-run-btn'));

    await waitFor(() => {
      expect(api.getMcpHubToolsPreview).toHaveBeenCalledWith(
        'eng-readonly-hub',
        { q: 'pull request' },
        expect.any(AbortSignal),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('mcp-hub-bm25-results')).toBeTruthy();
    });
    expect(screen.getByTestId('mcp-hub-bm25-results').textContent).toContain(
      'github__list_pull_requests',
    );
  });

  it('renders StateError on load failure and retries cleanly', async () => {
    api.listMcpHubProfiles.mockRejectedValueOnce(new Error('Network down'));

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(
        screen.getByText('Failed to load virtual MCP Hub profiles'),
      ).toBeTruthy();
    });

    api.listMcpHubProfiles.mockResolvedValueOnce({
      items: [SAMPLE_PROGRESSIVE_PROFILE],
      total: 1,
    });
    const retryBtn = screen.getByRole('button', { name: /retry|重试/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId('mcp-hub-card-eng-readonly-hub')).toBeTruthy();
    });
  });
});
