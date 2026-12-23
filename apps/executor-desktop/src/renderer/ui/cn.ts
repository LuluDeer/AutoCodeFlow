import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge 不识别本项目自定义的 `text-ui-*` 动态字阶，默认会把它
 * 当成文字颜色组（text-color），随后出现的 `text-fg-*` 就会把字号类删掉。
 * 显式登记字阶组后，字号与颜色各归各的冲突组，互不覆盖。
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['ui-xs', 'ui-sm', 'ui-base', 'ui-lg', 'ui-xl', 'ui-caption'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
