import type { Pool, PoolClient } from 'pg';
import type { AppLogger } from '../logger.ts';
import type { EventListener, IEventBus } from '../ports/clients.ts';
import type { WorkspaceEvent } from '../types/domain.ts';

export const REFERAT_EVENTS_CHANNEL = 'referat_events';

export class InMemoryEventBus implements IEventBus {
  private readonly listeners = new Map<string, Set<EventListener>>();

  public async start(): Promise<void> {}

  public async publish(event: WorkspaceEvent): Promise<void> {
    const projectListeners = this.listeners.get(event.projectId);
    if (!projectListeners) return;
    for (const listener of projectListeners) {
      listener(event);
    }
  }

  public subscribe(projectId: string, listener: EventListener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) {
      set = new Set();
      this.listeners.set(projectId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(projectId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(projectId);
      }
    };
  }

  public async stop(): Promise<void> {
    this.listeners.clear();
  }
}

export class PostgresNotifyEventBus implements IEventBus {
  private readonly pool: Pool;
  private readonly logger: AppLogger;
  private readonly listeners = new Map<string, Set<EventListener>>();
  private listenClient: PoolClient | null = null;

  constructor(pool: Pool, logger: AppLogger) {
    this.pool = pool;
    this.logger = logger;
  }

  public async start(): Promise<void> {
    if (this.listenClient) return;
    const client = await this.pool.connect();
    this.listenClient = client;
    client.on('notification', (msg) => {
      if (msg.channel !== REFERAT_EVENTS_CHANNEL || !msg.payload) return;
      try {
        const parsed = JSON.parse(msg.payload) as WorkspaceEvent;
        const projectListeners = this.listeners.get(parsed.projectId);
        if (!projectListeners) return;
        for (const listener of projectListeners) {
          listener(parsed);
        }
      } catch (err) {
        this.logger.warn({ err }, 'Failed to parse LISTEN/NOTIFY payload');
      }
    });
    await client.query(`LISTEN ${REFERAT_EVENTS_CHANNEL}`);
  }

  public async publish(event: WorkspaceEvent): Promise<void> {
    const payload = JSON.stringify(event);
    await this.pool.query('SELECT pg_notify($1, $2)', [REFERAT_EVENTS_CHANNEL, payload]);
  }

  public subscribe(projectId: string, listener: EventListener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) {
      set = new Set();
      this.listeners.set(projectId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(projectId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(projectId);
      }
    };
  }

  public async stop(): Promise<void> {
    const client = this.listenClient;
    this.listenClient = null;
    this.listeners.clear();
    if (client) {
      await client.query(`UNLISTEN ${REFERAT_EVENTS_CHANNEL}`).catch(() => undefined);
      client.release();
    }
  }
}
