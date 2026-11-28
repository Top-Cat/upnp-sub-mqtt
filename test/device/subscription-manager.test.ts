import { describe, expect, it, vi } from 'vitest';
import winston from 'winston';

vi.mock('../../src/device/subscription', async () => {
    const { EventEmitter } = await import('events');
    class MockSubscription extends EventEmitter {
        sid = 'uuid:test';
        constructor() {
            super();
            queueMicrotask(() => this.emit('subscribed', { sid: this.sid }));
        }
        unsubscribe(): void {
            queueMicrotask(() => this.emit('unsubscribed'));
        }
    }
    return { default: MockSubscription };
});

import SubscriptionManager from '../../src/device/subscription-manager';

describe('SubscriptionManager', () => {
    it('subscribes to all services and stores entries', async () => {
        const log = {
            info: vi.fn(),
            error: vi.fn()
        } as unknown as winston.Logger;
        const manager = new SubscriptionManager(log);
        const onMessage = vi.fn();

        const subscriptionPromise = manager.subscribeAll(
            'uuid:device',
            '192.0.2.20',
            [{ serviceId: 'service', path: 'http://example.test/event' }],
            onMessage
        );
        await vi.waitFor(() => {
            // The mocked subscription constructor emits subscribed in a microtask.
            expect(subscriptionPromise).toBeInstanceOf(Promise);
        });

        const entries = await subscriptionPromise;
        expect(entries.size).toBe(1);
        expect(entries.get('uuid:test')?.serviceId).toBe('service');
    });

    it('unsubscribes an entry', async () => {
        const log = {
            info: vi.fn(),
            error: vi.fn()
        } as unknown as winston.Logger;
        const manager = new SubscriptionManager(log);
        const entry = await manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn()
        );

        await expect(manager.unsubscribe(entry)).resolves.toBeUndefined();
    });
});
