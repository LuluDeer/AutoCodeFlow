/**
 * 跨表单校验无障碍契约（R107-U4 差距）：
 * - 把 antd 的 `.ant-form-item-explain-error` 与对应控件的 `aria-invalid` /
 *   `aria-describedby` 绑定（保留控件已有的 describedby token，如 RuntimeVersionField）；
 * - 错误消失时撤销 `aria-invalid` 与仅撤销本契约写入的错误 id，不误删其它描述；
 * - 校验失败时把焦点落到首个错误控件（若未已聚焦），配合已有的 aria-live 播报。
 *
 * 不改任何字段校验判据/阈值，只同步 DOM 语义。
 */
import { useEffect, useRef, type RefObject } from 'react';

export const FORM_ERROR_ID_PREFIX = 'acf-form-error';

function safeToken(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
}

export function formItemErrorId(formName: string, fieldKey: string | number): string {
  return `${FORM_ERROR_ID_PREFIX}-${safeToken(formName)}-${safeToken(String(fieldKey))}`;
}

/** 合并 aria-describedby：保留原有 token，去重，空结果返回 undefined。 */
export function mergeDescribedBy(existing: string | null, errorId: string | null): string | undefined {
  const tokens = (existing ?? '').split(/\s+/).filter(Boolean).filter((t) => !t.startsWith(FORM_ERROR_ID_PREFIX));
  if (errorId && !tokens.includes(errorId)) tokens.push(errorId);
  return tokens.length > 0 ? tokens.join(' ') : undefined;
}

const CONTROL_SELECTOR = [
  'input:not([type="hidden"])',
  'textarea',
  'select',
  '[role="combobox"]',
  '[contenteditable="true"]',
].join(', ');

function fieldControls(item: HTMLElement): HTMLElement[] {
  const controlBox = item.querySelector<HTMLElement>('.ant-form-item-control-input') ?? item;
  const found = Array.from(controlBox.querySelectorAll<HTMLElement>(CONTROL_SELECTOR));
  // Radio.Group / Checkbox.Group：保留组内的原生控件；若没有原生控件则退到可聚焦包装。
  if (found.length > 0) return found;
  const focusable = Array.from(controlBox.querySelectorAll<HTMLElement>('[tabindex]:not([tabindex="-1"])'));
  return focusable;
}

function fieldKeyFor(item: HTMLElement, index: number): string {
  const control = fieldControls(item)[0];
  const label = item.querySelector<HTMLLabelElement>('label[for]');
  const raw = control?.getAttribute('id') || label?.getAttribute('for') || item.getAttribute('data-field') || String(index);
  return raw;
}

/** 同步容器内所有 Form.Item 的错误 DOM 语义；返回本次有错的字段数。 */
export function syncFormValidationA11y(container: HTMLElement | null, formName: string): number {
  if (!container) return 0;
  let invalidCount = 0;
  const items = Array.from(container.querySelectorAll<HTMLElement>('.ant-form-item'));
  items.forEach((item, index) => {
    const errorNode = item.querySelector<HTMLElement>('.ant-form-item-explain-error');
    // antd 在错误清除的动画期可能仍留下空文案节点；以 has-error 类 + 非空文案为准。
    const activeError = item.classList.contains('ant-form-item-has-error') && !!errorNode?.textContent?.trim()
      ? errorNode
      : null;
    const errorId = formItemErrorId(formName, fieldKeyFor(item, index));
    if (activeError) {
      invalidCount += 1;
      if (!activeError.id || activeError.id.startsWith(FORM_ERROR_ID_PREFIX)) activeError.id = errorId;
    }
    const effectiveErrorId = activeError ? (activeError.id || errorId) : null;
    for (const control of fieldControls(item)) {
      if (effectiveErrorId) {
        if (control.getAttribute('aria-invalid') !== 'true') control.setAttribute('aria-invalid', 'true');
      } else if (control.hasAttribute('aria-invalid')) {
        control.removeAttribute('aria-invalid');
      }
      const next = mergeDescribedBy(control.getAttribute('aria-describedby'), effectiveErrorId);
      const current = control.getAttribute('aria-describedby');
      if (next && next !== current) control.setAttribute('aria-describedby', next);
      else if (!next && current !== null) control.removeAttribute('aria-describedby');
    }
  });
  return invalidCount;
}

/** 把焦点落到首个错误控件；已聚焦则幂等不抢焦点。 */
export function focusFirstInvalidField(
  container: HTMLElement | null,
  options: { reducedMotion?: boolean } = {},
): boolean {
  if (!container) return false;
  const items = Array.from(container.querySelectorAll<HTMLElement>('.ant-form-item'));
  const firstInvalid = items.find((item) =>
    item.classList.contains('ant-form-item-has-error') && !!item.querySelector('.ant-form-item-explain-error')?.textContent?.trim(),
  );
  if (!firstInvalid) return false;
  const control = fieldControls(firstInvalid)[0];
  if (!control || typeof control.focus !== 'function') return false;
  if (document.activeElement !== control) {
    control.focus({ preventScroll: true });
  }
  control.scrollIntoView?.({
    block: 'center',
    inline: 'nearest',
    behavior: options.reducedMotion ? 'auto' : 'smooth',
  });
  return true;
}

/** 挂在表单容器上：错误节点变化时同步 aria 语义；播报变化时补首错聚焦。 */
export function useFormValidationA11y(
  containerRef: RefObject<HTMLElement | null>,
  formName: string,
  announcement?: string,
  reducedMotion?: boolean,
  /** Modal 等懒挂载容器需在可见性变化时重新挂载 observer，不影响既有调用方。 */
  lifecycleKey?: string | number | boolean,
): void {
  const focusedAnnouncementRef = useRef<string>('');
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    syncFormValidationA11y(container, formName);
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      const invalidCount = syncFormValidationA11y(container, formName);
      // 异步校验的错误 DOM 可能晚于 announcement 变化：错误出现后补一次聚焦，每次失败至多一次。
      if (invalidCount > 0 && announcement && focusedAnnouncementRef.current !== announcement) {
        focusedAnnouncementRef.current = announcement;
        focusFirstInvalidField(container, { reducedMotion });
      }
    });
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [containerRef, formName, lifecycleKey, announcement, reducedMotion]);

  useEffect(() => {
    if (!announcement) return;
    if (focusFirstInvalidField(containerRef.current, { reducedMotion })) {
      focusedAnnouncementRef.current = announcement;
    }
  }, [announcement, containerRef, reducedMotion]);
}