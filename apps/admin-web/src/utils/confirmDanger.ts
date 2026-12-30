/**
 * R92-F1：统一破坏性确认入口（R16 `confirmDanger` 范式 + R12 主按钮规范）。
 *
 * 约定：
 * - 返回 Promise<boolean>：确认 true / 取消 false（settle 一次，重复回调不再改结果）；
 * - 走仓库主题化 Modal 出口（utils/modal，吃暗色主题与 i18n locale），**不用** window.confirm；
 * - 确认按钮是主按钮（antd confirm 默认 okType=primary，取消在左），风险语义由
 *   okButtonProps.danger（默认 true）+ 标题/描述/按钮文案表达；调用方可用 danger:false
 *   关闭破坏性样式（非破坏操作）；
 * - 文案由调用方经 i18n 的 t() 传入，本模块不引入任何硬编码界面串。
 *
 * R93-G3 · 「不再询问」偏好（R16 interface-confirm-preference 范式）：
 * - 传了 `preferenceKey` 才启用：偏好里已记「不再询问」→ 直接 resolve(true)（不弹框）；
 * - 偏好未知 / 不完整 → 照常询问（shouldAskConfirm 未知按问）；
 * - 只有**完整设置快照**（canOfferDontAskAgain）且传了 `dontAskAgainLabel` 才渲染
 *   「不再询问」勾选；勾选 + 确认 → 写偏好；写失败 → toast（`preferenceWriteFailedLabel`），
 *   不静默。
 */
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { Modal } from './modal';
import { message } from './toast';
import {
  canOfferDontAskAgain,
  defaultConfirmPreferenceStorage,
  readConfirmPreference,
  rememberDontAskAgain,
  shouldAskConfirm,
  type ConfirmPreferenceStorage,
} from './confirmPreference';

export interface ConfirmDangerOptions {
  title: ReactNode;
  content?: ReactNode;
  confirmText?: ReactNode;
  cancelText?: ReactNode;
  /** 是否按「破坏性操作」语义呈现确认按钮；默认 true。 */
  danger?: boolean;
  /** R93-G3：传了该 key 即启用「不再询问」偏好（未知按问）。 */
  preferenceKey?: string;
  /** 「不再询问」勾选文案（由调用方 t() 传入；不传则不渲染勾选）。 */
  dontAskAgainLabel?: string;
  /** 写偏好失败时的 toast 文案。 */
  preferenceWriteFailedLabel?: string;
  /** 测试注入：偏好存储（缺省 window.localStorage）。 */
  preferenceStorage?: ConfirmPreferenceStorage | null;
  /** R108-V1：opt-in 永久删除防误触——确认按钮无默认焦点，Enter 不触发确认，须显式点击。 */
  noDefaultButton?: boolean;
  /** R117-E2：opt-in 透传 antd Modal.confirm 展示属性（不恢复双 settle）。 */
  width?: number;
  afterClose?: () => void;
  /** opt-in 透传 ok 按钮属性；与 danger 默认值合并（显式 danger 优先）。 */
  okButtonProps?: { danger?: boolean; id?: string };
  /** opt-in：取消/关闭时的同步清理回调（在 settle(false) 之前调用）。 */
  onCancel?: () => void;
  /** opt-in：在弹窗内执行确认动作；配合 keepOpenOnRejection 保留失败重试弹窗。 */
  onOk?: () => void | Promise<void>;
  /** opt-in：onOk 抛错时不 settle（弹窗保持打开供重试/取消），单次 settle 语义不变。 */
  keepOpenOnRejection?: boolean;
}

export function confirmDanger(opts: ConfirmDangerOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let detachEnterGuard: (() => void) | null = null;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      detachEnterGuard?.();
      detachEnterGuard = null;
      resolve(value);
    };
    if (opts.noDefaultButton && typeof document !== 'undefined') {
      const blockDefaultEnter = (event: KeyboardEvent) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
      };
      document.addEventListener('keydown', blockDefaultEnter, true);
      detachEnterGuard = () => document.removeEventListener('keydown', blockDefaultEnter, true);
    }
    const prefKey =
      typeof opts.preferenceKey === 'string' && opts.preferenceKey.trim()
        ? opts.preferenceKey
        : null;
    const storage = prefKey
      ? opts.preferenceStorage === undefined
        ? defaultConfirmPreferenceStorage()
        : opts.preferenceStorage
      : null;
    const snapshot = prefKey ? readConfirmPreference(storage) : null;
    // 已知「不再询问」→ 直接放行，不弹框。
    if (prefKey && !shouldAskConfirm(snapshot, prefKey)) {
      settle(true);
      return;
    }
    const offerDontAsk =
      prefKey !== null &&
      typeof opts.dontAskAgainLabel === 'string' &&
      opts.dontAskAgainLabel.length > 0 &&
      canOfferDontAskAgain(snapshot);
    let dontAsk = false;
    const checkbox = createElement(
      'label',
      { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 } },
      createElement('input', {
        type: 'checkbox',
        'data-testid': 'confirm-dont-ask-again',
        onChange: (e: { target: { checked: boolean } }) => {
          dontAsk = e.target.checked;
        },
      }),
      opts.dontAskAgainLabel,
    );
    const body = offerDontAsk
      ? createElement('div', null, opts.content, checkbox)
      : opts.content;
    Modal.confirm({
      title: opts.title,
      content: body,
      okText: opts.confirmText,
      cancelText: opts.cancelText,
      width: opts.width,
      afterClose: opts.afterClose,
      okButtonProps: {
        ...(opts.danger === false ? {} : { danger: true }),
        ...opts.okButtonProps,
      },
      // antd 6：focusable.autoFocusButton=null 使 OK/Cancel 均不自动获焦；上面的捕获态 Enter 守卫兜底。
      focusable: opts.noDefaultButton ? { autoFocusButton: null } : undefined,
      onOk: async () => {
        try {
          if (opts.onOk) await opts.onOk();
        } catch (err) {
          if (opts.keepOpenOnRejection) throw err;
          settle(false);
          return;
        }
        if (offerDontAsk && dontAsk && prefKey) {
          const result = rememberDontAskAgain(storage, prefKey);
          if (!result.ok) {
            message.error(
              opts.preferenceWriteFailedLabel ?? 'Failed to save the preference',
            );
          }
        }
        settle(true);
      },
      onCancel: () => {
        opts.onCancel?.();
        settle(false);
      },
    });
  });
}
