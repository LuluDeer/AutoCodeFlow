/**
 * C14 已保存产物「在本机定位」的局部双语文案 + 展示层归一（与 artifact-texts.ts
 * 同款：zh/en 成对、键集由 ArtifactRevealTextKey 收口，selftest 核对键位一致）。
 *
 * 为什么文案在这里而不在 artifact-actions.ts：那一份是纯桥/归一模块，既有
 * artifact.selftest.mjs 用「按 spec 注入依赖」的加载器逐文件求值，桥模块多一个
 * import 就会红；文案按 code 在 UI 层本地化也更贴近既有 texts-*.ts 口径。
 *
 * 与 artifact-actions.ts 的关系是**纯类型**的（下面 import type，运行时擦除）。
 */
import { resolveRendererLocale } from '../i18n';
import type { ArtifactNotice, ArtifactRevealOutcome } from './artifact-actions';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'artifact.reveal.action': '在本机定位',
  'artifact.reveal.done': '已在文件管理器中定位该文件',
  'artifact.reveal.notSaved':
    '还没有在本机保存过这个产物，请先「保存到本机」再定位（重启客户端后需重新保存一次）',
  'artifact.reveal.bridgeMissing': '当前客户端缺少「在本机定位」能力，请更新后重试',
  'artifact.reveal.badShape': '主进程返回的数据异常，已停止处理',
  'artifact.reveal.failed': '定位失败，请稍后重试',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'artifact.reveal.action': 'Show in folder',
  'artifact.reveal.done': 'Opened the file in your file manager',
  'artifact.reveal.notSaved':
    'This artifact has not been saved on this device yet. Save it first, then reveal it (saving again is required after restarting the client).',
  'artifact.reveal.bridgeMissing': 'This client lacks the reveal-in-folder capability. Please update and retry.',
  'artifact.reveal.badShape': 'The main process returned unexpected data; processing was stopped.',
  'artifact.reveal.failed': 'Could not reveal the file. Please try again later.',
};

export type ArtifactRevealTextKey = keyof typeof ZH;

export const ARTIFACT_REVEAL_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tArtifact 同口径：无 navigator 时按 zh。 */
export function tArtifactReveal(
  key: ArtifactRevealTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = ARTIFACT_REVEAL_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/** 失败 code → 人话（未知 code 回落通用文案，不透原始异常/路径）。 */
const REVEAL_FAILURE_TEXT: Record<string, ArtifactRevealTextKey> = {
  not_saved: 'artifact.reveal.notSaved',
  bridge_missing: 'artifact.reveal.bridgeMissing',
  bad_shape: 'artifact.reveal.badShape',
  ipc_failed: 'artifact.reveal.failed',
  unknown: 'artifact.reveal.failed',
};

export function artifactRevealFailureText(code: string): string {
  const known = typeof code === 'string' && Object.prototype.hasOwnProperty.call(REVEAL_FAILURE_TEXT, code)
    ? code
    : 'unknown';
  return tArtifactReveal(REVEAL_FAILURE_TEXT[known]);
}

/** 定位结果 → 一行提示（成功/失败两态；成功提示不含任何路径）。 */
export function describeRevealOutcome(outcome: ArtifactRevealOutcome): ArtifactNotice {
  if (outcome.ok) return { tone: 'success', message: tArtifactReveal('artifact.reveal.done') };
  return { tone: 'error', message: artifactRevealFailureText(outcome.code) };
}
