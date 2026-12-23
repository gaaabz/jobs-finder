'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FACTORY_SSE_EVENT,
  FACTORY_SSE_RESYNC,
  FACTORY_STREAM_PATH,
  type FactoryEvent,
} from './types';

export type FactoryConnectionState = 'connecting' | 'live' | 'reconnecting';

export type FactoryEventListener = (event: FactoryEvent) => void;

export interface FactoryStream {
  state: FactoryConnectionState;
  /** Returns the unsubscribe function. Listeners are not re-rendered on events. */
  onEvent(listener: FactoryEventListener): () => void;
  /** Fired when missed events could not be replayed; reload the snapshot. */
  onResync(listener: () => void): () => void;
}

const REOPEN_AFTER_CLOSE_MS = 5_000;

/** `resumeAfter` is the newest event the caller already has, so the gap since its snapshot replays. */
export function useFactoryStream(resumeAfter: string | null = null): FactoryStream {
  const resumeRef = useRef(resumeAfter);
  const [state, setState] = useState<FactoryConnectionState>('connecting');
  const eventListeners = useRef(new Set<FactoryEventListener>());
  const resyncListeners = useRef(new Set<() => void>());

  useEffect(() => {
    let source: EventSource | null = null;
    let reopenTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEventId: string | null = resumeRef.current;
    let disposed = false;

    const open = () => {
      // The browser only resends Last-Event-ID on its own reconnects, not on a new EventSource.
      const url = lastEventId
        ? `${FACTORY_STREAM_PATH}?lastEventId=${encodeURIComponent(lastEventId)}`
        : FACTORY_STREAM_PATH;
      source = new EventSource(url);
      source.onopen = () => setState('live');
      source.onerror = () => {
        if (source?.readyState === EventSource.CLOSED) {
          source.close();
          if (!disposed) reopenTimer = setTimeout(open, REOPEN_AFTER_CLOSE_MS);
        }
        setState('reconnecting');
      };
      source.addEventListener(FACTORY_SSE_EVENT, (message) => {
        const { data, lastEventId: id } = message as MessageEvent<string>;
        if (id) lastEventId = id;
        const event = JSON.parse(data) as FactoryEvent;
        for (const listener of eventListeners.current) listener(event);
      });
      source.addEventListener(FACTORY_SSE_RESYNC, () => {
        for (const listener of resyncListeners.current) listener();
      });
    };

    open();
    return () => {
      disposed = true;
      if (reopenTimer) clearTimeout(reopenTimer);
      source?.close();
    };
  }, []);

  const onEvent = useCallback((listener: FactoryEventListener) => {
    eventListeners.current.add(listener);
    return () => {
      eventListeners.current.delete(listener);
    };
  }, []);

  const onResync = useCallback((listener: () => void) => {
    resyncListeners.current.add(listener);
    return () => {
      resyncListeners.current.delete(listener);
    };
  }, []);

  return { state, onEvent, onResync };
}
