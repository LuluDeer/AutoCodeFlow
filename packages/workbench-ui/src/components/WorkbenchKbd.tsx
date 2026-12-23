import type { HTMLAttributes } from 'react';

export type WorkbenchKbdProps = HTMLAttributes<HTMLElement>;

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

export function WorkbenchKbd({ className, children, ...rest }: WorkbenchKbdProps) {
  return (
    <kbd data-slot="wb-kbd" className={joinClasses('wb-kbd', className)} {...rest}>
      {children}
    </kbd>
  );
}
