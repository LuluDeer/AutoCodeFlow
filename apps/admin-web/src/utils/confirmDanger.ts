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
 */
import type { ReactNode } from 'react';
import { Modal } from './modal';

export interface ConfirmDangerOptions {
  title: ReactNode;
  content?: ReactNode;
  confirmText?: ReactNode;
  cancelText?: ReactNode;
  /** 是否按「破坏性操作」语义呈现确认按钮；默认 true。 */
  danger?: boolean;
}

export function confirmDanger(opts: ConfirmDangerOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    Modal.confirm({
      title: opts.title,
      content: opts.content,
      okText: opts.confirmText,
      cancelText: opts.cancelText,
      okButtonProps: opts.danger === false ? undefined : { danger: true },
      onOk: () => {
        settle(true);
      },
      onCancel: () => {
        settle(false);
      },
    });
  });
}
