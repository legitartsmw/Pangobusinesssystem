import type { SubscriberRegistry } from '@sme/kernel';

/**
 * Composition point for Tier-2 consumers (ADR-0004). Each module registers its consumers here
 * as it gains them (dashboards, notifications, automation...). Empty in P1-LN12: no business
 * events exist yet.
 */
export function registerSubscribers(_registry: SubscriberRegistry): void {
  // intentionally empty
}
