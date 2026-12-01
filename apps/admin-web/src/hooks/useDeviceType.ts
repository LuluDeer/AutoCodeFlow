import { useState, useEffect } from 'react';

/**
 * useDeviceType — 设备类型检测 Hook（P1-4：移动端优化）
 *
 * 返回当前设备类型（mobile/tablet/desktop）和相关信息。
 * 基于 responsive-enhancement.css 中定义的断点。
 *
 * 断点：
 * - mobile: ≤768px
 * - tablet: 769px - 1024px
 * - desktop: >1024px
 */

export type DeviceType = 'mobile' | 'tablet' | 'desktop';

export interface DeviceInfo {
  /** 设备类型 */
  type: DeviceType;
  /** 是否为移动端（mobile 或 tablet） */
  isMobile: boolean;
  /** 是否为触控设备 */
  isTouch: boolean;
  /** 屏幕宽度 */
  width: number;
  /** 屏幕高度 */
  height: number;
  /** 是否为横屏 */
  isLandscape: boolean;
  /** 是否支持 hover（非触控） */
  supportsHover: boolean;
}

/**
 * 获取设备类型
 */
function getDeviceType(width: number): DeviceType {
  if (width <= 768) return 'mobile';
  if (width <= 1024) return 'tablet';
  return 'desktop';
}

/**
 * 检测是否为触控设备
 */
function isTouchDevice(): boolean {
  return (
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0 ||
    ((navigator as Navigator & { msMaxTouchPoints?: number }).msMaxTouchPoints ?? 0) > 0
  );
}

/**
 * 检测是否支持 hover
 */
function supportsHover(): boolean {
  if (typeof window === 'undefined') return true;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export default function useDeviceType(): DeviceInfo {
  const [deviceInfo, setDeviceInfo] = useState<DeviceInfo>(() => {
    if (typeof window === 'undefined') {
      return {
        type: 'desktop',
        isMobile: false,
        isTouch: false,
        width: 1280,
        height: 800,
        isLandscape: true,
        supportsHover: true,
      };
    }

    const width = window.innerWidth;
    const height = window.innerHeight;
    const type = getDeviceType(width);

    return {
      type,
      isMobile: type === 'mobile' || type === 'tablet',
      isTouch: isTouchDevice(),
      width,
      height,
      isLandscape: width > height,
      supportsHover: supportsHover(),
    };
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleResize = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const type = getDeviceType(width);

      setDeviceInfo({
        type,
        isMobile: type === 'mobile' || type === 'tablet',
        isTouch: isTouchDevice(),
        width,
        height,
        isLandscape: width > height,
        supportsHover: supportsHover(),
      });
    };

    // 防抖：避免 resize 事件触发过于频繁
    let timeoutId: number;
    const debouncedResize = () => {
      clearTimeout(timeoutId);
      timeoutId = window.setTimeout(handleResize, 150);
    };

    window.addEventListener('resize', debouncedResize);
    window.addEventListener('orientationchange', handleResize);

    return () => {
      window.removeEventListener('resize', debouncedResize);
      window.removeEventListener('orientationchange', handleResize);
      clearTimeout(timeoutId);
    };
  }, []);

  return deviceInfo;
}

/**
 * useBreakpoint — 响应式断点检测 Hook
 *
 * 返回当前匹配的断点，基于 CSS 媒体查询。
 * 比 useDeviceType 更轻量，适合只需要判断断点的场景。
 */

export interface BreakpointState {
  xs: boolean; // <576px
  sm: boolean; // ≥576px
  md: boolean; // ≥768px
  lg: boolean; // ≥1024px
  xl: boolean; // ≥1280px
  xxl: boolean; // ≥1600px
}

export function useBreakpoint(): BreakpointState {
  const [breakpoints, setBreakpoints] = useState<BreakpointState>(() => {
    if (typeof window === 'undefined') {
      return { xs: false, sm: false, md: true, lg: true, xl: true, xxl: false };
    }

    const width = window.innerWidth;
    return {
      xs: width < 576,
      sm: width >= 576,
      md: width >= 768,
      lg: width >= 1024,
      xl: width >= 1280,
      xxl: width >= 1600,
    };
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const queries = {
      xs: window.matchMedia('(max-width: 575px)'),
      sm: window.matchMedia('(min-width: 576px)'),
      md: window.matchMedia('(min-width: 768px)'),
      lg: window.matchMedia('(min-width: 1024px)'),
      xl: window.matchMedia('(min-width: 1280px)'),
      xxl: window.matchMedia('(min-width: 1600px)'),
    };

    const updateBreakpoints = () => {
      setBreakpoints({
        xs: queries.xs.matches,
        sm: queries.sm.matches,
        md: queries.md.matches,
        lg: queries.lg.matches,
        xl: queries.xl.matches,
        xxl: queries.xxl.matches,
      });
    };

    // 监听所有媒体查询变化
    Object.values(queries).forEach((query) => {
      // 兼容旧浏览器的 addListener
      if (query.addEventListener) {
        query.addEventListener('change', updateBreakpoints);
      } else {
        (query as MediaQueryList & { addListener: (cb: () => void) => void }).addListener(updateBreakpoints);
      }
    });

    return () => {
      Object.values(queries).forEach((query) => {
        if (query.removeEventListener) {
          query.removeEventListener('change', updateBreakpoints);
        } else {
          (query as MediaQueryList & { removeListener: (cb: () => void) => void }).removeListener(updateBreakpoints);
        }
      });
    };
  }, []);

  return breakpoints;
}

/**
 * 移动端专用工具函数
 */

/** 判断是否应该使用移动端布局 */
export function shouldUseMobileLayout(width: number = window.innerWidth): boolean {
  return width <= 768;
}

/** 判断是否应该使用平板布局 */
export function shouldUseTabletLayout(width: number = window.innerWidth): boolean {
  return width > 768 && width <= 1024;
}

/** 获取安全区域 inset（iOS 刘海屏） */
export function getSafeAreaInset(): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  if (typeof window === 'undefined' || !CSS.supports('padding', 'env(safe-area-inset-top)')) {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }

  // 读取 CSS 环境变量
  const getInset = (position: string): number => {
    const el = document.createElement('div');
    el.style.padding = `env(safe-area-inset-${position})`;
    document.body.appendChild(el);
    const value = parseInt(window.getComputedStyle(el).paddingTop, 10) || 0;
    document.body.removeChild(el);
    return value;
  };

  return {
    top: getInset('top'),
    right: getInset('right'),
    bottom: getInset('bottom'),
    left: getInset('left'),
  };
}
