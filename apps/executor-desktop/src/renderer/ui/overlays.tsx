import React from 'react';
import {
  Dialog as RadixDialog,
  Popover as RadixPopover,
  Tooltip as RadixTooltip,
  DropdownMenu as RadixDropdown,
  Tabs as RadixTabs,
} from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from './cn';

/* ============================================================================
 * Dialog
 * ========================================================================== */

export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

export function DialogContent({
  className,
  children,
  showClose = true,
  closeLabel,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Content> & {
  showClose?: boolean;
  /** 关闭按钮可读名称；调用方按当前语言传入，缺省保持旧行为（Close）。 */
  closeLabel?: string;
}) {
  const resolvedCloseLabel = closeLabel ?? 'Close';
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" />
      <RadixDialog.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2',
          'rounded-card border border-border-default bg-elevated p-6 text-fg-primary shadow-lg',
          'focus:outline-none',
          className,
        )}
        {...props}
      >
        {children}
        {showClose && (
          <RadixDialog.Close
            className="absolute right-4 top-4 rounded-sm p-1 text-fg-muted hover:bg-subtle hover:text-fg-primary transition-colors duration-fast ease-standard cursor-pointer"
            aria-label={resolvedCloseLabel}
          >
            <X className="size-4" />
          </RadixDialog.Close>
        )}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mb-4 flex flex-col gap-1 pr-6', className)} {...props} />;
}

export function DialogTitle({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Title>) {
  return <RadixDialog.Title className={cn('text-lg font-semibold text-fg-primary', className)} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Description>) {
  return <RadixDialog.Description className={cn('text-xs text-fg-muted', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mt-6 flex items-center justify-end gap-2', className)} {...props} />;
}

/* ============================================================================
 * Sheet / Drawer (Slide-over right panel)
 * ========================================================================== */

export function SheetContent({
  className,
  children,
  side = 'right',
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Content> & { side?: 'left' | 'right' }) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[1px]" />
      <RadixDialog.Content
        className={cn(
          'fixed top-0 bottom-0 z-50 flex w-full max-w-md flex-col bg-elevated text-fg-primary shadow-lg focus:outline-none',
          side === 'right' ? 'right-0 border-l border-border-default' : 'left-0 border-r border-border-default',
          className,
        )}
        {...props}
      >
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

/* ============================================================================
 * Popover
 * ========================================================================== */

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverClose = RadixPopover.Close;

export function PopoverContent({
  className,
  align = 'end',
  sideOffset = 6,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixPopover.Content>) {
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 rounded-card border border-border-default bg-elevated p-3 text-fg-primary shadow-md focus:outline-none',
          className,
        )}
        {...props}
      />
    </RadixPopover.Portal>
  );
}

/* ============================================================================
 * Tooltip
 * ========================================================================== */

export const TooltipProvider = RadixTooltip.Provider;
export const Tooltip = RadixTooltip.Root;
export const TooltipTrigger = RadixTooltip.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixTooltip.Content>) {
  return (
    <RadixTooltip.Portal>
      <RadixTooltip.Content
        sideOffset={sideOffset}
        className={cn(
          'z-50 rounded-sm border border-border-default bg-elevated px-2 py-1 text-xs font-medium text-fg-primary shadow-sm',
          className,
        )}
        {...props}
      />
    </RadixTooltip.Portal>
  );
}

/* ============================================================================
 * DropdownMenu
 * ========================================================================== */

export const DropdownMenu = RadixDropdown.Root;
export const DropdownMenuTrigger = RadixDropdown.Trigger;

export function DropdownMenuContent({
  className,
  sideOffset = 4,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDropdown.Content>) {
  return (
    <RadixDropdown.Portal>
      <RadixDropdown.Content
        sideOffset={sideOffset}
        className={cn(
          'z-50 min-w-[160px] rounded-card border border-border-default bg-elevated p-1 text-fg-primary shadow-md focus:outline-none',
          className,
        )}
        {...props}
      />
    </RadixDropdown.Portal>
  );
}

export function DropdownMenuItem({
  className,
  danger,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDropdown.Item> & { danger?: boolean }) {
  return (
    <RadixDropdown.Item
      className={cn(
        'flex cursor-pointer select-none items-center gap-2 rounded-sm px-2.5 py-1.5 text-xs outline-none transition-colors duration-fast ease-standard',
        danger
          ? 'text-danger hover:bg-danger-soft focus:bg-danger-soft'
          : 'text-fg-primary hover:bg-subtle focus:bg-subtle',
        'data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({ className }: { className?: string }) {
  return <RadixDropdown.Separator className={cn('my-1 h-px bg-border-subtle', className)} />;
}

/* ============================================================================
 * Tabs (Segmented Pill Control)
 * ========================================================================== */

export const Tabs = RadixTabs.Root;
export const TabsContent = RadixTabs.Content;

export function TabsList({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixTabs.List>) {
  return (
    <RadixTabs.List
      className={cn(
        'inline-flex items-center gap-0.5 rounded-control bg-subtle p-0.5 border border-border-subtle',
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixTabs.Trigger>) {
  return (
    <RadixTabs.Trigger
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium text-fg-muted',
        'transition-all duration-fast ease-standard cursor-pointer select-none',
        'hover:text-fg-primary',
        'data-[state=active]:bg-elevated data-[state=active]:text-fg-primary data-[state=active]:shadow-xs',
        className,
      )}
      {...props}
    />
  );
}
