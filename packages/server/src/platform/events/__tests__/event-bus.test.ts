import { describe, expect, it } from 'vitest';
import { captureLogs } from '../../../test-support/log-capture.js';
import { createLogger } from '../../logging/index.js';
import { createEventBus, EventHandlersFailedError } from '../index.js';

declare module '../event-map.js' {
  interface EventMap {
    TestTierChanged: { landlordId: string; tier: string };
    TestPing: { n: number };
  }
}

const build = () => {
  const logs = captureLogs();
  return { logs, bus: createEventBus(createLogger({ level: 'debug', write: logs.write })) };
};

describe('event bus (A-02)', () => {
  it('delivers a typed payload to every subscriber, in subscription order', async () => {
    const { bus } = build();
    const seen: string[] = [];
    bus.subscribe(
      'TestTierChanged',
      'a',
      (event) => void seen.push(`a:${event.landlordId}:${event.tier}`),
    );
    bus.subscribe('TestTierChanged', 'b', async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(`b:${event.landlordId}`);
    });
    await bus.publish('TestTierChanged', { landlordId: 'L1', tier: 'documents_checked' });
    expect(seen).toEqual(['a:L1:documents_checked', 'b:L1']);
  });

  it('waits for handlers before publish resolves', async () => {
    const { bus } = build();
    let done = false;
    bus.subscribe('TestPing', 'slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      done = true;
    });
    await bus.publish('TestPing', { n: 1 });
    expect(done).toBe(true);
  });

  it('does nothing when nobody subscribed', async () => {
    await expect(build().bus.publish('TestPing', { n: 1 })).resolves.toBeUndefined();
  });

  it('runs every handler even if one fails, then reports the failure (never silent)', async () => {
    const { bus, logs } = build();
    const ran: string[] = [];
    bus.subscribe('TestPing', 'first', () => void ran.push('first'));
    bus.subscribe('TestPing', 'broken', () => {
      throw new Error('boom');
    });
    bus.subscribe('TestPing', 'last', () => void ran.push('last'));

    const error = await bus.publish('TestPing', { n: 1 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EventHandlersFailedError);
    expect((error as EventHandlersFailedError).failures.map((failure) => failure.handler)).toEqual([
      'broken',
    ]);
    expect(ran).toEqual(['first', 'last']);
    expect(logs.text()).toContain('Event handler failed');
  });
});
