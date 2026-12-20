import React from 'react';
import { AlertOctagon, RotateCw } from 'lucide-react';
import { createCfgTexts, resolveRendererLocale } from '../i18n';
import { Button, Card } from '../ui';

const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

/**
 * NETOPT-6⑥：渲染层唯一的全局错误边界。
 * 整树渲染崩溃时的兜底界面，仅提供 console.error 与整树重载动作。
 */
interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: unknown): void {
    console.error('[ErrorBoundary] render tree crashed:', error, info);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (error) {
      return (
        <div
          className="error-boundary flex min-h-screen w-full items-center justify-center bg-app p-6"
          role="alert"
        >
          <Card elevated className="w-full max-w-md p-6 text-center">
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl bg-danger-soft text-danger">
              <AlertOctagon className="size-6" aria-hidden="true" />
            </div>
            <h1 className="error-boundary-title text-base font-semibold tracking-tight text-fg-primary">
              {t('errorBoundary.title')}
            </h1>
            <p className="error-boundary-summary mt-2 rounded-lg border border-border-subtle bg-subtle/60 px-3 py-2 font-mono text-xs text-fg-secondary break-words">
              {error.message || String(error)}
            </p>
            <p className="error-boundary-hint mt-3 text-xs text-fg-muted leading-relaxed">
              {t('errorBoundary.hint')}
            </p>
            <div className="mt-5 flex justify-center">
              <Button variant="primary" size="md" onClick={this.handleReload}>
                <RotateCw className="size-3.5" aria-hidden="true" />
                {t('errorBoundary.reload')}
              </Button>
            </div>
          </Card>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
