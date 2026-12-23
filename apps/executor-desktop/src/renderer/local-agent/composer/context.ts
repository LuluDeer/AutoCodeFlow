/** S3 Composer：上下文占比展示模型。未知窗口返回 null，不伪造 0。 */
export interface ContextUsage {
  text: string;
  percent: number | null;
  tone: 'normal' | 'warn' | 'danger' | 'unknown';
  title: string;
}

export function contextUsageOf(
  used: number | null | undefined,
  windowSize: number | null | undefined,
  t: (key: string, ...args: (string | number | boolean)[]) => string,
  compact: (value: number) => string = (value) => String(value),
): ContextUsage {
  const validUsed = typeof used === 'number' && Number.isFinite(used) && used >= 0;
  const validWindow = typeof windowSize === 'number' && Number.isFinite(windowSize) && windowSize > 0;
  if (!validUsed || !validWindow) {
    return {
      text: '—',
      percent: null,
      tone: 'unknown',
      title: t('composer.context.unknownTitle'),
    };
  }
  const percent = Math.round((used / windowSize) * 100);
  const tone = percent >= 90 ? 'danger' : percent >= 70 ? 'warn' : 'normal';
  return {
    text: `${percent}%`,
    percent,
    tone,
    title: t('composer.context.title', compact(used), compact(windowSize), percent),
  };
}
