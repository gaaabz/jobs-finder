'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useRef } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export const UNSAVED_MESSAGE = 'You have unsaved profile changes. Leave without saving?';

export function FactoryPanel({
  title,
  description,
  width = 'regular',
  closeHref = '/',
  children,
}: {
  title: string;
  description: string;
  width?: 'regular' | 'wide';
  closeHref?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const content = useRef<HTMLDivElement>(null);

  function onOpenChange(open: boolean) {
    if (open) return;
    if (content.current?.querySelector('[data-unsaved="true"]') && !window.confirm(UNSAVED_MESSAGE))
      return;
    router.push(closeHref);
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        ref={content}
        className={cn('dark fc-modal fc-panel', width === 'wide' && 'fc-panel--wide')}
        data-motion="control"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className="fc-panel__head">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="fc-panel__body">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
