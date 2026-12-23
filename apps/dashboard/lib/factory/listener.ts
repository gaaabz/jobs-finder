import 'server-only';
import pg from 'pg';
import '@/lib/db';
import { readEventsAfter, readEventsByIds } from './events';
import type { FactoryEvent } from './types';

const CHANNEL = 'pipeline_events';
const BATCH_WINDOW_MS = 50;
const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const IDLE_CLOSE_MS = 60_000;

export interface PipelineSubscriber {
  onEvents(events: FactoryEvent[]): void;
  /** Events may have been missed; the subscriber should reload its state. */
  onResync(): void;
}

/**
 * One LISTEN connection per server process, fanned out to every open stream. A connection
 * per browser tab would exhaust the Postgres connection limit.
 */
class PipelineListener {
  private readonly subscribers = new Set<PipelineSubscriber>();
  private client: pg.Client | null = null;
  private connecting = false;
  private retryMs = MIN_RETRY_MS;
  private retryTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private pendingIds: string[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private lastDeliveredId: string | null = null;
  private hasConnectedBefore = false;

  subscribe(subscriber: PipelineSubscriber): () => void {
    this.subscribers.add(subscriber);
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    void this.connect();
    return () => {
      this.subscribers.delete(subscriber);
      if (this.subscribers.size === 0 && !this.idleTimer) {
        this.idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS);
      }
    };
  }

  private async connect(): Promise<void> {
    if (this.client || this.connecting || this.retryTimer) return;
    this.connecting = true;
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL, keepAlive: true });
    client.on('notification', (message) => {
      if (message.channel === CHANNEL && message.payload) this.enqueue(message.payload);
    });
    client.on('error', (error) => this.drop(client, error));
    client.on('end', () => this.drop(client));
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      this.client = client;
      this.retryMs = MIN_RETRY_MS;
      if (this.hasConnectedBefore) void this.catchUp();
      this.hasConnectedBefore = true;
    } catch (error) {
      this.drop(client, error);
    } finally {
      this.connecting = false;
    }
  }

  private drop(client: pg.Client, error?: unknown): void {
    if (this.client !== null && this.client !== client) return;
    this.client = null;
    client.removeAllListeners();
    client.on('error', () => {});
    client.end().catch(() => {});
    if (error) console.warn('[factory] pipeline LISTEN connection lost', error);
    if (this.subscribers.size === 0 || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
  }

  private close(): void {
    this.idleTimer = null;
    if (this.subscribers.size > 0) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const client = this.client;
    this.client = null;
    this.hasConnectedBefore = false;
    this.lastDeliveredId = null;
    if (client) {
      client.removeAllListeners();
      client.on('error', () => {});
      client.end().catch(() => {});
    }
  }

  private enqueue(id: string): void {
    this.pendingIds.push(id);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => void this.flush(), BATCH_WINDOW_MS);
  }

  private async flush(): Promise<void> {
    this.flushTimer = null;
    const ids = this.pendingIds;
    this.pendingIds = [];
    try {
      this.deliver(await readEventsByIds(ids));
    } catch (error) {
      console.warn('[factory] could not read notified pipeline events', error);
      this.broadcastResync();
    }
  }

  /** Notifications sent while the connection was down are lost; the table still has them. */
  private async catchUp(): Promise<void> {
    if (this.lastDeliveredId === null) return;
    try {
      const replay = await readEventsAfter(this.lastDeliveredId);
      if (replay.ok) this.deliver(replay.events);
      else this.broadcastResync();
    } catch (error) {
      console.warn('[factory] could not replay pipeline events after reconnect', error);
      this.broadcastResync();
    }
  }

  private deliver(events: FactoryEvent[]): void {
    const last = events.at(-1);
    if (!last) return;
    this.lastDeliveredId = last.id;
    for (const subscriber of this.subscribers) subscriber.onEvents(events);
  }

  private broadcastResync(): void {
    for (const subscriber of this.subscribers) subscriber.onResync();
  }
}

const globalForListener = globalThis as unknown as { pipelineListener?: PipelineListener };

export function subscribeToPipelineEvents(subscriber: PipelineSubscriber): () => void {
  globalForListener.pipelineListener ??= new PipelineListener();
  return globalForListener.pipelineListener.subscribe(subscriber);
}
