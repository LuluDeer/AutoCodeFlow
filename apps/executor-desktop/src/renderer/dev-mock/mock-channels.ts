/**
 * mock channel 装配：平台级 / 本地 Agent / 控制台三组 builder 聚合。
 * 实现在 system-channels、local-agent-channels、console-channels。
 */

import type { MockChannelDeps } from './channel-deps';
import { createSystemChannels } from './system-channels';
import { createLocalAgentChannels } from './local-agent-channels';
import { createConsoleChannels } from './console-channels';
import { createRefsChannels } from './refs-channels';

export function createMockChannels(deps: MockChannelDeps): Record<string, unknown> {
  return {
    ...createSystemChannels(deps),
    ...createLocalAgentChannels(deps),
    ...createConsoleChannels(deps),
    ...createRefsChannels(deps),
  };
}
