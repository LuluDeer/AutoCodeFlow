import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { RocketOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { setLanguage } from '../i18n';
import SmartEmptyState, {
  type SmartEmptyScene,
  type SmartEmptySuggestion,
} from '../components/ux/SmartEmptyState';
import AnimatedNumber from '../components/ux/AnimatedNumber';
import TactileCopyButton from '../components/ux/TactileCopyButton';

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
const originalRaf = Object.getOwnPropertyDescriptor(window, 'requestAnimationFrame');
const originalCaf = Object.getOwnPropertyDescriptor(window, 'cancelAnimationFrame');
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function setReducedMotion(reduce: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion') ? reduce : false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

function restoreWindowProperty(
  target: object,
  key: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    Reflect.deleteProperty(target, key);
  }
}

beforeEach(async () => {
  await setLanguage('zh');
  setReducedMotion(false);
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreWindowProperty(window, 'matchMedia', originalMatchMedia);
  restoreWindowProperty(window, 'requestAnimationFrame', originalRaf);
  restoreWindowProperty(window, 'cancelAnimationFrame', originalCaf);
  restoreWindowProperty(navigator, 'clipboard', originalClipboard);
  await setLanguage('zh');
});

describe('SmartEmptyState', () => {
  const ALL_SCENES: readonly SmartEmptyScene[] = [
    'sessions',
    'workflows',
    'artifacts',
    'triggers',
    'evidence',
    'search',
  ];

  it('渲染全部 6 套内联 SVG 场景插画且遵守亮/暗双主题 token 动态着色', () => {
    for (const scene of ALL_SCENES) {
      const { unmount } = render(<SmartEmptyState scene={scene} />);
      const svg = screen.getByTestId(`smart-empty-illustration-${scene}`);
      expect(svg.tagName.toLowerCase()).toBe('svg');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('data-scene')).toBe(scene);
      unmount();
    }

    const { unmount: unmountLight } = render(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <SmartEmptyState scene="workflows" testId="empty-light" />
      </ConfigProvider>,
    );
    const lightSvgMarkup = screen.getByTestId('smart-empty-illustration-workflows').innerHTML;
    unmountLight();

    render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <SmartEmptyState scene="workflows" testId="empty-dark" />
      </ConfigProvider>,
    );
    const darkSvgMarkup = screen.getByTestId('smart-empty-illustration-workflows').innerHTML;

    // 亮/暗两套主题的 SVG 节点填充与描边颜色必须随 AntD token 动态变化
    expect(darkSvgMarkup).not.toBe(lightSvgMarkup);
  });

  it('自动适配中英双语默认文案，并支持主操作按钮与最多 3 张可点击快速上手建议卡', async () => {
    const onPrimary = vi.fn();
    const onCardClick = vi.fn();

    const fiveSuggestions: SmartEmptySuggestion[] = [
      {
        key: 's1',
        title: '建议一',
        description: '从模板快速新建',
        icon: <RocketOutlined />,
        badge: '推荐',
        onClick: () => onCardClick('s1'),
      },
      {
        key: 's2',
        title: '建议二',
        description: '绑定定时触发',
        icon: <ThunderboltOutlined />,
        onClick: () => onCardClick('s2'),
      },
      {
        key: 's3',
        title: '建议三',
        description: '查看示例配置',
        onClick: () => onCardClick('s3'),
      },
      {
        key: 's4',
        title: '超出上限的第四张卡',
        onClick: () => onCardClick('s4'),
      },
      {
        key: 's5',
        title: '超出上限的第五张卡',
        onClick: () => onCardClick('s5'),
      },
    ];

    render(
      <SmartEmptyState
        scene="triggers"
        primaryAction={{ label: '创建触发器', onClick: onPrimary, testId: 'primary-cta' }}
        suggestions={fiveSuggestions}
      />,
    );

    expect(screen.getByText('尚未配置触发器')).toBeTruthy();
    expect(screen.getByText('快速上手建议')).toBeTruthy();

    fireEvent.click(screen.getByTestId('primary-cta'));
    expect(onPrimary).toHaveBeenCalledTimes(1);

    // 严格截断为最多 3 张建议卡
    expect(screen.getByText('建议一')).toBeTruthy();
    expect(screen.getByText('建议二')).toBeTruthy();
    expect(screen.getByText('建议三')).toBeTruthy();
    expect(screen.queryByText('超出上限的第四张卡')).toBeNull();
    expect(screen.queryByText('超出上限的第五张卡')).toBeNull();

    fireEvent.click(screen.getByTestId('smart-empty-state-suggestion-1'));
    expect(onCardClick).toHaveBeenCalledWith('s2');

    // 切至英文：默认标题与建议区标题同步切换
    await act(async () => {
      await setLanguage('en');
    });
    expect(screen.getByText('No triggers configured')).toBeTruthy();
    expect(screen.getByText('Quick-start suggestions')).toBeTruthy();
  });

  it('尊重 prefers-reduced-motion 并注入显式 transition-property（零 transition: all）', () => {
    setReducedMotion(true);
    render(<SmartEmptyState scene="evidence" />);
    const root = screen.getByTestId('smart-empty-state');
    expect(root.getAttribute('data-reduced-motion')).toBe('true');

    const styleEl = document.getElementById('acf-ux-smart-empty-state-style');
    expect(styleEl).not.toBeNull();
    const cssText = styleEl?.textContent ?? '';
    expect(cssText).toContain('transition-property:');
    expect(cssText).toContain('prefers-reduced-motion: reduce');
    expect(cssText).not.toMatch(/transition\s*:\s*all\b/i);
    expect(cssText).not.toMatch(/transition-property\s*:\s*all\b/i);
  });
});

describe('AnimatedNumber', () => {
  it('使用 requestAnimationFrame + easeOutCubic（320ms）平滑过渡，支持 formatter/前后缀/tabular-nums', () => {
    let nextId = 1;
    const queue = new Map<number, FrameRequestCallback>();
    const rafSpy = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    const cafSpy = vi.fn((id: number) => {
      queue.delete(id);
    });

    Object.defineProperty(window, 'requestAnimationFrame', {
      writable: true,
      configurable: true,
      value: rafSpy,
    });
    Object.defineProperty(window, 'cancelAnimationFrame', {
      writable: true,
      configurable: true,
      value: cafSpy,
    });

    const flushFrame = (timestamp: number) => {
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) {
        cb(timestamp);
      }
    };

    const { rerender } = render(
      <AnimatedNumber
        value={0}
        prefix="$"
        suffix=" USD"
        formatter={(n) => n.toFixed(1)}
      />,
    );

    const el = screen.getByTestId('animated-number');
    expect(el.style.fontVariantNumeric).toBe('tabular-nums');
    expect(el.textContent).toBe('$0.0 USD');

    rerender(
      <AnimatedNumber
        value={100}
        prefix="$"
        suffix=" USD"
        formatter={(n) => n.toFixed(1)}
      />,
    );

    expect(rafSpy).toHaveBeenCalledTimes(1);

    // 首帧建立起始时间 t=1000
    act(() => flushFrame(1000));
    expect(el.textContent).toBe('$0.0 USD');

    // t=1160（进度 0.5）：easeOutCubic(0.5) = 1 - 0.5^3 = 0.875 → 87.5
    act(() => flushFrame(1160));
    expect(el.textContent).toBe('$87.5 USD');

    // t=1320（进度 1.0）：精确落地终值 100.0，且不再继续调度 rAF
    act(() => flushFrame(1320));
    expect(el.textContent).toBe('$100.0 USD');
    expect(queue.size).toBe(0);
  });

  it('组件卸载时严格 cancelAnimationFrame，零泄漏且卸载后不更新状态', () => {
    let nextId = 10;
    const queue = new Map<number, FrameRequestCallback>();
    const rafSpy = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    const cafSpy = vi.fn((id: number) => {
      queue.delete(id);
    });

    Object.defineProperty(window, 'requestAnimationFrame', {
      writable: true,
      configurable: true,
      value: rafSpy,
    });
    Object.defineProperty(window, 'cancelAnimationFrame', {
      writable: true,
      configurable: true,
      value: cafSpy,
    });

    const { rerender, unmount } = render(<AnimatedNumber value={10} />);
    rerender(<AnimatedNumber value={500} />);

    expect(rafSpy).toHaveBeenCalledTimes(1);
    const pendingId = rafSpy.mock.results[0].value as number;

    unmount();
    expect(cafSpy).toHaveBeenCalledWith(pendingId);
    expect(queue.size).toBe(0);
  });

  it('在 prefers-reduced-motion: reduce 或缺少 rAF 的非浏览器测试环境瞬间落地终值', () => {
    const rafSpy = vi.fn(() => 1);
    Object.defineProperty(window, 'requestAnimationFrame', {
      writable: true,
      configurable: true,
      value: rafSpy,
    });

    setReducedMotion(true);
    const { rerender, unmount } = render(<AnimatedNumber value={25} animateOnMount />);
    expect(screen.getByTestId('animated-number').textContent).toBe('25');
    expect(rafSpy).not.toHaveBeenCalled();

    rerender(<AnimatedNumber value={1280} animateOnMount />);
    expect(screen.getByTestId('animated-number').textContent).toBe('1,280');
    expect(rafSpy).not.toHaveBeenCalled();
    unmount();

    // 模拟无 requestAnimationFrame 的非浏览器环境
    setReducedMotion(false);
    Object.defineProperty(window, 'requestAnimationFrame', {
      writable: true,
      configurable: true,
      value: undefined,
    });

    const { rerender: rerenderNoRaf } = render(<AnimatedNumber value={3.5} />);
    rerenderNoRaf(<AnimatedNumber value={98.25} />);
    expect(screen.getByTestId('animated-number').textContent).toBe('98.25');

    // SSR 静态渲染安全落地
    const html = renderToStaticMarkup(<AnimatedNumber value={42} suffix="%" />);
    expect(html).toContain('42');
    expect(html).toContain('%');
  });
});

describe('TactileCopyButton', () => {
  it('复用 copyText 写入剪贴板，切换为绿色 CheckOutlined 并在 1.8s 后优雅恢复', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const onCopied = vi.fn();
    const { container } = render(
      <TactileCopyButton text="acf_token_demo_123" onCopied={onCopied} />,
    );

    const btn = screen.getByTestId('tactile-copy-button');
    expect(btn.getAttribute('data-copy-state')).toBe('idle');
    expect(btn.getAttribute('aria-label')).toBe('复制');
    expect(container.querySelector('.anticon-copy')).not.toBeNull();
    expect(container.querySelector('.anticon-check')).toBeNull();

    vi.useFakeTimers();
    fireEvent.click(btn);
    await act(async () => {
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith('acf_token_demo_123');
    expect(onCopied).toHaveBeenCalledWith('acf_token_demo_123');
    expect(btn.getAttribute('data-copy-state')).toBe('copied');
    expect(btn.getAttribute('aria-label')).toBe('已复制');
    expect(container.querySelector('.anticon-check')).not.toBeNull();
    expect(container.querySelector('.anticon-copy')).toBeNull();

    // 1.7s 时仍保持绿色勾选状态
    act(() => {
      vi.advanceTimersByTime(1700);
    });
    expect(btn.getAttribute('data-copy-state')).toBe('copied');

    // 达到 1.8s 后恢复默认状态
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(btn.getAttribute('data-copy-state')).toBe('idle');
    expect(btn.getAttribute('aria-label')).toBe('复制');
    expect(container.querySelector('.anticon-copy')).not.toBeNull();
  });

  it('支持 size="small" | "middle"、label 变体、英文双语切换与复制失败兜底', async () => {
    await setLanguage('en');

    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { rerender } = render(
      <TactileCopyButton text={() => 'dynamic-secret'} size="middle" label="Copy key" />,
    );

    const btn = screen.getByTestId('tactile-copy-button');
    expect(btn.textContent).toContain('Copy key');

    fireEvent.click(btn);
    await waitFor(() => {
      expect(btn.getAttribute('data-copy-state')).toBe('copied');
    });
    expect(writeText).toHaveBeenCalledWith('dynamic-secret');
    expect(btn.textContent).toContain('Copied');

    // 模拟剪贴板与 execCommand 双双失败
    writeText.mockRejectedValue(new Error('denied'));
    document.execCommand = vi.fn().mockReturnValue(false);
    const onCopyFailed = vi.fn();

    rerender(
      <TactileCopyButton
        text="fail-case"
        size="small"
        onCopyFailed={onCopyFailed}
      />,
    );

    fireEvent.click(screen.getByTestId('tactile-copy-button'));
    await waitFor(() => {
      expect(onCopyFailed).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('tactile-copy-button').getAttribute('data-copy-state')).toBe('failed');
    expect(screen.getByTestId('tactile-copy-button').getAttribute('aria-label')).toBe('Copy failed');
  });

  it('卸载时清理延时恢复计时器，且不阻塞父级事件冒泡控制', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const parentClick = vi.fn();
    vi.useFakeTimers();
    const { unmount } = render(
      <div onClick={parentClick}>
        <TactileCopyButton text="isolated" stopPropagation />
      </div>,
    );

    fireEvent.click(screen.getByTestId('tactile-copy-button'));
    await act(async () => {
      await Promise.resolve();
    });

    expect(parentClick).not.toHaveBeenCalled();
    unmount();

    // 推进定时器超过 1.8s 不应产生卸载后更新告警或异常
    act(() => {
      vi.advanceTimersByTime(2000);
    });
  });
});

describe('微交互组件库静态契约守卫', () => {
  it('三个组件源码均零 transition: all 且零未注册全局 t() 调用', () => {
    const uxDir = resolve(__dirname, '..', 'components', 'ux');
    const files = ['SmartEmptyState.tsx', 'AnimatedNumber.tsx', 'TactileCopyButton.tsx'];

    for (const file of files) {
      const raw = readFileSync(resolve(uxDir, file), 'utf-8');
      const src = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
      expect(src, `${file} 不得出现 transition: all`).not.toMatch(/transition\s*:\s*['"]?all\b/i);
      expect(src, `${file} 不得出现 transition-property: all`).not.toMatch(
        /transition-property\s*:\s*['"]?all\b/i,
      );
      expect(src, `${file} 不得硬编码未注册全局 t('...')`).not.toMatch(/\bt\(\s*['"][^'"]+['"]/);
    }
  });
});
