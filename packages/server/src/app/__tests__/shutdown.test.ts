import { describe, expect, it } from 'vitest';
import { createLogger } from '../../platform/logging/index.js';
import { captureLogs } from '../../test-support/log-capture.js';
import { createShutdownCoordinator, SHUTDOWN_TOTAL_MS } from '../shutdown.js';

function build(totalMs?: number) {
  const logs = captureLogs();
  const logger = createLogger({ level: 'debug', write: logs.write });
  return {
    logs,
    coordinator: createShutdownCoordinator({
      logger,
      ...(totalMs === undefined ? {} : { totalMs }),
    }),
  };
}

describe('shutdown coordinator', () => {
  it('uses the 25 second limit from Implementation Plan 5.4', () => {
    expect(SHUTDOWN_TOTAL_MS).toBe(25_000);
  });

  it('runs steps in order, whatever the registration order', async () => {
    const { coordinator } = build();
    const ran: string[] = [];
    coordinator.register({
      name: 'db',
      order: 90,
      run: () => Promise.resolve(void ran.push('db')),
    });
    coordinator.register({
      name: 'http',
      order: 10,
      run: () => Promise.resolve(void ran.push('http')),
    });
    coordinator.register({
      name: 'events',
      order: 20,
      run: () => Promise.resolve(void ran.push('events')),
    });
    expect(await coordinator.run('test')).toEqual({ clean: true });
    expect(ran).toEqual(['http', 'events', 'db']);
  });

  it('continues after a failing step and reports an unclean shutdown', async () => {
    const { coordinator, logs } = build();
    const ran: string[] = [];
    coordinator.register({ name: 'a', order: 1, run: () => Promise.reject(new Error('boom')) });
    coordinator.register({ name: 'b', order: 2, run: () => Promise.resolve(void ran.push('b')) });
    expect(await coordinator.run('test')).toEqual({ clean: false });
    expect(ran).toEqual(['b']);
    expect(logs.text()).toContain('Shutdown step failed');
  });

  it('stops at the time limit', async () => {
    const { coordinator, logs } = build(50);
    const ran: string[] = [];
    coordinator.register({
      name: 'slow',
      order: 1,
      run: () => new Promise((resolve) => setTimeout(resolve, 500)),
    });
    coordinator.register({
      name: 'after',
      order: 2,
      run: () => Promise.resolve(void ran.push('after')),
    });
    const started = Date.now();
    expect(await coordinator.run('test')).toEqual({ clean: false });
    expect(Date.now() - started).toBeLessThan(400);
    expect(logs.text()).toContain('Shutdown exceeded its time limit');
  });

  it('runs once, however many times it is called', async () => {
    const { coordinator } = build();
    let count = 0;
    coordinator.register({ name: 'a', order: 1, run: () => Promise.resolve(void count++) });
    await Promise.all([coordinator.run('SIGTERM'), coordinator.run('SIGINT')]);
    expect(count).toBe(1);
  });
});
