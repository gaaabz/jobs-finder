import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

export function Disclosure({
  summary,
  open,
  children,
}: {
  summary: ReactNode;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="fc-details" open={open}>
      <summary>
        <ChevronRight aria-hidden strokeWidth={1.75} />
        <span>{summary}</span>
      </summary>
      {children}
    </details>
  );
}
