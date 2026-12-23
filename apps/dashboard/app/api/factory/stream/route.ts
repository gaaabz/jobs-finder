import { readEventsAfter } from '@/lib/factory/events';
import { subscribeToPipelineEvents } from '@/lib/factory/listener';
import { FACTORY_SSE_EVENT, FACTORY_SSE_RESYNC, type FactoryEvent } from '@/lib/factory/types';
import { eventsForUser } from '@/lib/factory/user-events';
import { requireRouteUser } from '@/lib/session';

const HEARTBEAT_MS = 20_000;
const RETRY_MS = 3_000;
const SENT_IDS_KEPT = 1_000;

export async function GET(request: Request): Promise<Response> {
  const auth = await requireRouteUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;
  const url = new URL(request.url);
  const lastEventId =
    request.headers.get('last-event-id') ?? url.searchParams.get('lastEventId') ?? null;
  const encoder = new TextEncoder();
  let teardown = () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const sentIds = new Set<string>();
      let buffered: FactoryEvent[] | null = [];

      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          teardown();
        }
      };
      const send = (events: FactoryEvent[]) => {
        for (const event of events) {
          if (sentIds.has(event.id)) continue;
          sentIds.add(event.id);
          if (sentIds.size > SENT_IDS_KEPT) sentIds.delete(sentIds.values().next().value as string);
          write(`id: ${event.id}\nevent: ${FACTORY_SSE_EVENT}\ndata: ${JSON.stringify(event)}\n\n`);
        }
      };
      const resync = () => write(`event: ${FACTORY_SSE_RESYNC}\ndata: {}\n\n`);

      // Subscribe before replaying so nothing inserted during the replay query slips through.
      const unsubscribe = subscribeToPipelineEvents({
        onEvents: (events) => {
          const mine = eventsForUser(events, userId);
          if (buffered) buffered.push(...mine);
          else send(mine);
        },
        onResync: resync,
      });
      const heartbeat = setInterval(() => write(': heartbeat\n\n'), HEARTBEAT_MS);

      teardown = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        request.signal.removeEventListener('abort', teardown);
        try {
          controller.close();
        } catch {}
      };
      request.signal.addEventListener('abort', teardown);

      write(`retry: ${RETRY_MS}\n: connected\n\n`);

      if (lastEventId) {
        try {
          const replay = await readEventsAfter(lastEventId, userId);
          if (replay.ok) send(eventsForUser(replay.events, userId));
          else resync();
        } catch {
          resync();
        }
      }
      const pending = buffered;
      buffered = null;
      send(pending);
    },
    cancel() {
      teardown();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
