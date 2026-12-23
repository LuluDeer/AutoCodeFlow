/**
 * R11 Full View：浮动 composer 的滚动 inset。
 *
 * 只做一件小事：floating 模式下用 ResizeObserver 量 composer footer 的真实高度，
 * 把滚动容器的 paddingBottom 设为 `height + 16px`（钳制 96~360），让最后一条消息
 * 不被覆盖；切回 docked / 卸载时清掉 inline padding，不把尺寸写死进 CSS。
 */
import React from 'react';

export type ElevatedComposerMode = 'docked' | 'floating';

export const COMPOSER_INSET_GAP = 16;
export const COMPOSER_INSET_MIN = 96;
export const COMPOSER_INSET_MAX = 360;

/** 纯计算：高度非法时退回最小 inset，避免 NaN/Infinity 写进 style。 */
export function elevatedComposerInsetOf(composerHeight: number): number {
  if (!Number.isFinite(composerHeight)) return COMPOSER_INSET_MIN;
  return Math.min(
    COMPOSER_INSET_MAX,
    Math.max(COMPOSER_INSET_MIN, composerHeight + COMPOSER_INSET_GAP),
  );
}

export function clearElevatedComposerInset(scroller: HTMLElement | null): void {
  if (!scroller?.style) return;
  scroller.style.removeProperty('padding-bottom');
}

function footerHeightOf(footer: HTMLElement): number {
  const rect = typeof footer.getBoundingClientRect === 'function'
    ? footer.getBoundingClientRect()
    : null;
  if (rect && Number.isFinite(rect.height)) return rect.height;
  return Number.isFinite(footer.offsetHeight) ? footer.offsetHeight : 0;
}

/**
 * React.useEffect 替身：SSR / 纯函数 selftest 的 React 桩没有 effect 时保持 inert，
 * 不让模块加载或组件求值崩掉。
 */
const reactHooks = React as unknown as { useEffect?: typeof React.useEffect };
const useSafeEffect: typeof React.useEffect = reactHooks.useEffect ?? (() => undefined);

export function useElevatedComposerInset(
  mode: ElevatedComposerMode | undefined,
  scrollRef: React.RefObject<HTMLElement | null>,
  footerRef: React.RefObject<HTMLElement | null>,
): void {
  useSafeEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller?.style) return undefined;

    if (mode !== 'floating') {
      clearElevatedComposerInset(scroller);
      return undefined;
    }

    const footer = footerRef.current;
    if (!footer || typeof ResizeObserver === 'undefined') {
      clearElevatedComposerInset(scroller);
      return undefined;
    }

    const apply = (): void => {
      scroller.style.paddingBottom = `${elevatedComposerInsetOf(footerHeightOf(footer))}px`;
    };
    apply();

    const observer = new ResizeObserver(() => apply());
    observer.observe(footer);
    return () => {
      observer.disconnect();
      clearElevatedComposerInset(scroller);
    };
  }, [mode, scrollRef, footerRef]);
}
