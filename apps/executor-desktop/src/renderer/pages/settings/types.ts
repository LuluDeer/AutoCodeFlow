import type { LucideIcon } from 'lucide-react';

export type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

export type ViewId =
  | 'general'
  | 'appearance'
  | 'shortcuts'
  | 'models'
  | 'agent'
  | 'mcp'
  | 'plugins'
  | 'skills'
  | 'commands'
  | 'hooks'
  | 'connection'
  | 'system';

export type LegacySectionId =
  | 'connection'
  | 'network'
  | 'python'
  | 'agent'
  | 'localModel'
  | 'about'
  | 'appearance'
  | 'model'
  | 'data'
  | 'extensions';

export type ConfigRecord = Record<string, unknown>;

export interface SettingsView {
  id: ViewId;
  labelKey: string;
  descKey: string;
  icon: LucideIcon;
  /** 模型供应商双栏等宽视图使用更宽的阅读列。 */
  wide?: boolean;
}

export interface BridgeEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}
