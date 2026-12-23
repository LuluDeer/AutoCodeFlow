/**
 * 设置页配置分区共享的只读状态类型（从已删除的旧 ConfigPage 分区组件迁出）。
 * 仅类型，无运行时代码。
 */

export type PythonEnvStatus = {
  uvPath: string | null;
  uvSource: 'config' | 'bundled' | 'env' | 'path';
  uvFromSystemEnv: boolean;
  uvConfiguredButMissing?: boolean;
  uvStaticallyConfirmed?: boolean;
  interpretersDir: string;
  poolEntries: string[];
  poolReadable: boolean;
  mirrorConfigured: boolean;
  pypiConfigured: boolean;
};

export type AgentStatus = {
  enabled: boolean;
  working: boolean;
  processed: number;
  lastOutcome: string | null;
  lastEffectiveProfile: string | null;
};