import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge 不识别本项目自定义的 `text-ui-*` 动态字阶与 `rounded-{card,control,code,pill}`，
 * 默认会把 `text-ui-*` 当成文字颜色组（被随后的 `text-fg-*` 删掉），也不会对自定义圆角做冲突覆盖。
 * 显式登记冲突组后，字号、颜色与圆角各归各的冲突组，互不误删、正确覆盖。
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['ui-xs', 'ui-sm', 'ui-base', 'ui-lg', 'ui-xl', 'ui-caption'] }],
      rounded: [{ rounded: ['card', 'control', 'code', 'pill'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
