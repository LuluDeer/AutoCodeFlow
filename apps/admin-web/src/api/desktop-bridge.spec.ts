import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as bridgeModule from './desktop-bridge';
import {
  DESKTOP_BRIDGE_METHODS,
  getDesktopBridge,
  getDesktopBridgeCapabilities,
  type DesktopBridge,
} from './desktop-bridge';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

type WorkbenchApi = Record<string, unknown>;
type WorkbenchWindow = Window & { workbenchApi?: unknown };

const CAPABILITIES = DESKTOP_BRIDGE_METHODS;

/** 已从桌面桥退役、admin-web 不得重新依赖的三条通道。 */
const RETIRED = ['getUrl', 'navigate', 'close'] as const;

function makeCompleteBridge(): WorkbenchApi {
  return {
    getDesktopContext: async () => ({}),
    cancelAgentAssignment: async () => ({ ok: true }),
    pickLocalFiles: async () => [],
    getRecentAgentEvents: async () => [],
    onAgentEvent: () => () => {},
  };
}

function setWorkbenchApi(api: WorkbenchApi | undefined): void {
  const w = window as WorkbenchWindow;
  if (api === undefined) delete w.workbenchApi;
  else w.workbenchApi = api;
}

afterEach(() => {
  setWorkbenchApi(undefined);
});

describe('getDesktopBridge: capability-level degradation', () => {
  it('returns non-null when all five methods are present and every key is a function', () => {
    setWorkbenchApi(makeCompleteBridge());
    const bridge = getDesktopBridge();
    expect(bridge).not.toBeNull();
    for (const key of CAPABILITIES) {
      expect(typeof bridge?.[key]).toBe('function');
    }
    expect(getDesktopBridgeCapabilities(bridge)).toEqual({
      pickLocalFiles: true,
      getDesktopContext: true,
      getRecentAgentEvents: true,
      onAgentEvent: true,
      cancelAgentAssignment: true,
    });
  });

  for (const missing of CAPABILITIES) {
    it(`keeps the other capabilities after removing ${missing}`, () => {
      const api = makeCompleteBridge();
      delete api[missing];
      setWorkbenchApi(api);
      const bridge = getDesktopBridge();
      expect(bridge).not.toBeNull();
      expect(bridge?.[missing]).toBeUndefined();
      expect(getDesktopBridgeCapabilities(bridge)[missing]).toBe(false);
      for (const key of CAPABILITIES) {
        if (key !== missing) expect(typeof bridge?.[key]).toBe('function');
      }
    });
  }

  it('returns null when no bridge is injected, a non-object is injected, or no method is usable', () => {
    setWorkbenchApi(undefined);
    expect(getDesktopBridge()).toBeNull();

    (window as WorkbenchWindow).workbenchApi = 'not-a-bridge';
    expect(getDesktopBridge()).toBeNull();

    setWorkbenchApi({ pickLocalFiles: 'not-a-function', unrelated: () => {} });
    expect(getDesktopBridge()).toBeNull();
  });
});

describe('retired channels counter-evidence', () => {
  it('type level: DesktopBridge keys exactly equal the five capability methods', () => {
    const exact: Equal<keyof DesktopBridge, (typeof CAPABILITIES)[number]> = true;
    expect(exact).toBe(true);
  });

  it('runtime module export surface excludes retired methods', () => {
    for (const name of RETIRED) {
      expect(name in bridgeModule).toBe(false);
    }
  });

  it('retired names occur zero times in source text', () => {
    const candidates = [
      resolve(process.cwd(), 'src/api/desktop-bridge.ts'),
      resolve(process.cwd(), 'apps/admin-web/src/api/desktop-bridge.ts'),
    ];
    const sourcePath = candidates.find((candidate) => existsSync(candidate));
    expect(sourcePath).toBeDefined();
    const source = readFileSync(sourcePath!, 'utf8');
    for (const name of RETIRED) {
      expect(source).not.toContain(name);
    }
  });
});
