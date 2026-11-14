import type { EventEnvelope } from '@sme/contracts';
import type { SqlExecutor } from './sql.js';

/**
 * Tier-2 consumer. Runs inside the relay's transaction (`tx`): the consumer's own writes and
 * its `processed_events` marker commit or roll back together, so an effect is applied once
 * even though delivery is at-least-once (ADR-0004).
 */
export type EventHandler = (event: EventEnvelope, tx: SqlExecutor) => Promise<void>;

export interface Subscription {
  /** Stable, unique consumer name; part of the idempotency key. Never rename a live consumer. */
  consumer: string;
  /** Event type names, or '*' for all events. */
  eventTypes: readonly string[] | '*';
  handler: EventHandler;
}

export class SubscriberRegistry {
  private readonly subscriptions: Subscription[] = [];

  subscribe(subscription: Subscription): void {
    if (!/^[a-z][a-z0-9_.-]*$/.test(subscription.consumer)) {
      throw new Error(`Invalid consumer name "${subscription.consumer}"`);
    }
    if (this.subscriptions.some((s) => s.consumer === subscription.consumer)) {
      throw new Error(`Consumer "${subscription.consumer}" is already registered`);
    }
    if (subscription.eventTypes !== '*' && subscription.eventTypes.length === 0) {
      throw new Error(`Consumer "${subscription.consumer}" subscribes to no events`);
    }
    this.subscriptions.push(subscription);
  }

  forEvent(type: string): readonly Subscription[] {
    return this.subscriptions.filter((s) => s.eventTypes === '*' || s.eventTypes.includes(type));
  }

  get size(): number {
    return this.subscriptions.length;
  }
}
