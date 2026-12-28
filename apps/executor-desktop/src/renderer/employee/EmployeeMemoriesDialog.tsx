/**
 * 员工四域记忆人话面（R40-S9）：Dialog + 四域 Tab（私人/团队/角色共识/任务）。
 *
 * 只读：后端返回四域聚合信封，本组件前端按 scope 分组；切换员工时先清旧数据，
 * 避免上一位员工的记忆串号。打开时才请求，关闭不轮询；手动刷新就地重试。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatLocaleDateTime } from '../i18n';
import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Spinner, Tabs, TabsContent, TabsList, TabsTrigger } from '../ui';
import * as api from './api';
import { MEMORY_SCOPE_VALUES, type EmployeeMemoryView, type MemoryScope } from './model';
import { tEmployee, type EmployeeTextKey } from './texts';

function timeText(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return formatLocaleDateTime(date, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function sensitivityTone(sensitivity: string): 'success' | 'danger' | 'neutral' {
  if (sensitivity === 'public') return 'success';
  if (sensitivity === 'sensitive') return 'danger';
  return 'neutral';
}

export interface EmployeeMemoriesDialogProps {
  employeeId: string | null;
  employeeName?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function EmployeeMemoriesDialog({
  employeeId,
  employeeName,
  open,
  onOpenChange,
}: EmployeeMemoriesDialogProps): React.JSX.Element {
  const [data, setData] = useState<EmployeeMemoryView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeScope, setActiveScope] = useState<MemoryScope>('private');
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // 切换员工：先清掉旧员工的数据与选中域，杜绝串号。
  useEffect(() => {
    if (!employeeId) return;
    setData(null);
    setError(null);
    setActiveScope('private');
  }, [employeeId]);

  const load = useCallback(async (): Promise<void> => {
    if (!employeeId) return;
    setLoading(true);
    setError(null);
    try {
      const page = await api.listEmployeeMemories(employeeId);
      if (aliveRef.current) setData(page.items);
    } catch (err) {
      if (aliveRef.current) setError(api.employeeErrorMessage(err));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [employeeId]);

  // 打开时拉取；关闭不请求、不轮询。
  useEffect(() => {
    if (!open || !employeeId) return;
    void load();
  }, [open, employeeId, load]);

  const groups = MEMORY_SCOPE_VALUES.map((scope) => ({
    scope,
    items: (data ?? []).filter((item) => item.scope === scope),
  }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{tEmployee('employee.memories.open')}</DialogTitle>
          {employeeName ? <DialogDescription>{employeeName}</DialogDescription> : null}
        </DialogHeader>

        <div className="mb-3 flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={loading || !employeeId}
            onClick={() => void load()}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            {tEmployee('employee.action.refresh')}
          </Button>
        </div>

        {error ? (
          <div
            role="alert"
            className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-xs text-fg-primary"
          >
            <span className="min-w-0">{error}</span>
            <Button type="button" variant="ghost" size="xs" onClick={() => void load()}>
              {tEmployee('employee.action.retry')}
            </Button>
          </div>
        ) : null}

        {loading && data === null ? (
          <p className="flex items-center gap-2 py-6 text-ui-xs text-fg-muted">
            <Spinner size="xs" /> {tEmployee('employee.action.loading')}
          </p>
        ) : (
          <Tabs value={activeScope} onValueChange={(v) => setActiveScope(v as MemoryScope)}>
            <TabsList>
              {groups.map((group) => (
                <TabsTrigger key={group.scope} value={group.scope}>
                  {tEmployee(`employee.memories.scope.${group.scope}` as EmployeeTextKey)}
                  <span className="tabular-nums text-fg-subtle">{group.items.length}</span>
                </TabsTrigger>
              ))}
            </TabsList>
            {groups.map((group) => (
              <TabsContent key={group.scope} value={group.scope} className="mt-3">
                {group.items.length === 0 ? (
                  <p className="py-6 text-center text-ui-xs text-fg-muted">
                    {tEmployee('employee.memories.empty')}
                  </p>
                ) : (
                  <ul className="max-h-72 space-y-2 overflow-y-auto">
                    {group.items.map((item) => (
                      <li
                        key={item.id}
                        className="rounded-card border border-border-subtle bg-card/60 px-3 py-2.5"
                      >
                        <div className="mb-1 flex flex-wrap items-center gap-2 text-ui-xs">
                          <Badge tone={sensitivityTone(item.sensitivity)}>
                            {tEmployee(
                              `employee.memories.sensitivity.${item.sensitivity}` as EmployeeTextKey,
                            )}
                          </Badge>
                          <span className="tabular-nums text-fg-subtle">
                            {timeText(item.updatedAt ?? item.createdAt)}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-fg-primary">
                          {item.content}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </TabsContent>
            ))}
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
