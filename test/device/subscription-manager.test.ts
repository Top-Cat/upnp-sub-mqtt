import { beforeEach, describe, expect, it, vi } from 'vitest';
import winston from 'winston';

const mocks = vi.hoisted(() => ({
    sids: ['uuid:test'],
    initEvent: 'subscribed',
    initError: new Error('subscription failed') as Error | undefined,
    initErrorAsError: false,
    unsubscribeEvent: 'unsubscribed',
    unsubscribeError: undefined as Error | undefined,
    unsubscribeErrorAsError: false,
    unsubscribeThrows: false,
    emitBothUnsubscribeEvents: false,
    instances: [] as Array<{
        emit: (event: string, ...args: unknown[]) => boolean;
    }>
}));

vi.mock('../../src/device/subscription', async () => {
    const { EventEmitter } = await import('events');
    class MockSubscription extends EventEmitter {
        sid: string;

        constructor() {
            super();
            this.sid = mocks.sids.shift() ?? 'uuid:test';
            mocks.instances.push(this);
            queueMicrotask(() => {
                if (mocks.initEvent === 'subscribed') {
                    this.emit('subscribed', { sid: this.sid });
                } else if (mocks.initErrorAsError && mocks.initError) {
                    this.emit(mocks.initEvent, mocks.initError);
                } else {
                    this.emit(mocks.initEvent, { sid: this.sid, error: mocks.initError });
                }
            });
        }

        unsubscribe(): void {
            if (mocks.unsubscribeThrows) {
                throw new Error('synchronous unsubscribe failure');
            }
            queueMicrotask(() => {
                const event = { sid: this.sid, error: mocks.unsubscribeError };
                this.emit(
                    mocks.unsubscribeEvent,
                    mocks.unsubscribeErrorAsError && mocks.unsubscribeError
                        ? mocks.unsubscribeError
                        : event
                );
                if (mocks.emitBothUnsubscribeEvents) {
                    this.emit(
                        mocks.unsubscribeEvent === 'unsubscribed'
                            ? 'error:unsubscribe'
                            : 'unsubscribed',
                        event
                    );
                }
            });
        }
    }
    return { default: MockSubscription };
});

import SubscriptionManager from '../../src/device/subscription-manager';

function createManager() {
    const log = {
        info: vi.fn(),
        error: vi.fn()
    } as unknown as winston.Logger;
    return { manager: new SubscriptionManager(log), log };
}

describe('SubscriptionManager', () => {
    beforeEach(() => {
        mocks.sids = ['uuid:test'];
        mocks.initEvent = 'subscribed';
        mocks.initError = new Error('subscription failed');
        mocks.initErrorAsError = false;
        mocks.unsubscribeEvent = 'unsubscribed';
        mocks.unsubscribeError = undefined;
        mocks.unsubscribeErrorAsError = false;
        mocks.unsubscribeThrows = false;
        mocks.emitBothUnsubscribeEvents = false;
        mocks.instances.length = 0;
    });

    it('subscribes to services and stores entries with service IDs', async () => {
        mocks.sids = ['uuid:service-1', 'uuid:service-2'];
        const { manager } = createManager();
        const onMessage = vi.fn();

        const entries = await manager.subscribeAll(
            'uuid:device',
            '192.0.2.20',
            [
                { serviceId: 'service-1', path: 'http://example.test/event/1' },
                { serviceId: 'service-2', path: 'http://example.test/event/2' }
            ],
            onMessage
        );

        expect(entries.size).toBe(2);
        expect(entries.get('uuid:service-1')?.serviceId).toBe('service-1');
        expect(entries.get('uuid:service-2')?.serviceId).toBe('service-2');
        expect(mocks.instances).toHaveLength(2);

        const message = { sid: 'uuid:service-1', body: { value: 'event' } };
        mocks.instances[0].emit('message', message);
        expect(onMessage).toHaveBeenCalledWith('service-1', message);
    });

    it('rejects subscriptions without a SID', async () => {
        mocks.sids = [''];
        const { manager } = createManager();

        await expect(manager.subscribeAll(
            'uuid:device',
            '192.0.2.20',
            [{ serviceId: 'service', path: 'http://example.test/event' }],
            vi.fn()
        )).rejects.toThrow('Received no sid for subscription');
    });

    it('logs and rethrows subscription setup failures', async () => {
        mocks.initEvent = 'error';
        const { manager, log } = createManager();

        await expect(manager.subscribeAll(
            'uuid:device',
            '192.0.2.20',
            [{ serviceId: 'service', path: 'http://example.test/event' }],
            vi.fn()
        )).rejects.toThrow('subscription failed');
        expect(log.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to setup subscription')
        );
        expect(log.error).toHaveBeenCalledWith(
            expect.stringContaining('subscription failed')
        );
    });

    it('rejects direct Error events during subscription setup', async () => {
        mocks.initEvent = 'error';
        mocks.initErrorAsError = true;
        const { manager } = createManager();

        await expect(manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn()
        )).rejects.toThrow('subscription failed');
    });

    it('reports an error event without an underlying Error', async () => {
        mocks.initEvent = 'error';
        mocks.initError = undefined;
        const { manager } = createManager();

        await expect(manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn()
        )).rejects.toThrow('Subscription failed for http://example.test/event');
    });

    it('replaces subscriptions after resubscribe errors and preserves the interface', async () => {
        const { manager, log } = createManager();
        const onReplacement = vi.fn();
        await manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn(),
            onReplacement
        );
        mocks.unsubscribeThrows = true;

        mocks.instances[0].emit('error:resubscribe', {
            error: new Error('resubscribe failed')
        });

        await vi.waitFor(() => expect(onReplacement).toHaveBeenCalledOnce());
        expect(mocks.instances).toHaveLength(2);
        expect(log.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to resubscribe device (uuid:test) at http://example.test/event')
        );
        expect(log.info).toHaveBeenCalledWith(
            expect.stringContaining('Replacement subscription for device at http://example.test/event')
        );
        expect(log.error).toHaveBeenCalledWith(
            expect.objectContaining({ message: 'synchronous unsubscribe failure' })
        );
    });

    it('replaces a subscription when no replacement callback was provided', async () => {
        const { manager, log } = createManager();
        await manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn()
        );

        mocks.instances[0].emit('error:resubscribe', {});

        await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(
            expect.stringContaining('Replacement subscription for device at http://example.test/event')
        ));
        expect(mocks.instances).toHaveLength(2);
    });

    it('does not fail if subscribeAll replacement callback is omitted', async () => {
        const { manager, log } = createManager();
        await manager.subscribeAll(
            'uuid:device',
            '192.0.2.20',
            [{ serviceId: 'service', path: 'http://example.test/event' }],
            vi.fn()
        );

        mocks.instances[0].emit('error:resubscribe', {
            error: new Error('resubscribe failed')
        });

        await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(
            expect.stringContaining('Replacement subscription for uuid:device at http://example.test/event')
        ));
        expect(mocks.instances).toHaveLength(2);
    });

    it('logs replacement subscription setup failures', async () => {
        const { manager, log } = createManager();
        await manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn()
        );
        mocks.initEvent = 'error';

        mocks.instances[0].emit('error:resubscribe', {
            error: new Error('resubscribe failed')
        });

        await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith(
            expect.stringContaining('Failed to resubscribe http://example.test/event')
        ));
        expect(log.error).toHaveBeenCalledWith(
            expect.stringContaining('subscription failed')
        );
    });

    it('logs resubscribe and unsubscribe failures', async () => {
        const { manager, log } = createManager();
        const entry = await manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn()
        );
        mocks.unsubscribeEvent = 'error:unsubscribe';
        mocks.unsubscribeError = new Error('unsubscribe failed');
        mocks.unsubscribeErrorAsError = true;

        await manager.unsubscribe(entry);

        expect(log.error).toHaveBeenCalledWith(
            `Failed to unsubscribe ${entry.subscriptionId} at ${entry.subscription.host}:${entry.subscription.port}${entry.subscription.eventSub}: ${mocks.unsubscribeError}`
        );
    });

    it('handles a missing unsubscribe error and duplicate completion events', async () => {
        const { manager, log } = createManager();
        const entry = await manager.subscribe(
            'http://example.test/event',
            'device',
            '192.0.2.20',
            vi.fn()
        );
        mocks.unsubscribeEvent = 'error:unsubscribe';
        mocks.unsubscribeError = undefined;
        mocks.emitBothUnsubscribeEvents = true;

        await manager.unsubscribe(entry);

        expect(log.error).toHaveBeenCalledWith(
            `Unknown error unsubscribing ${entry.serviceId}`
        );
    });

    it('unsubscribes all entries', async () => {
        const { manager, log } = createManager();
        const entries = await manager.subscribeAll(
            'uuid:device',
            '192.0.2.20',
            [{ serviceId: 'service', path: 'http://example.test/event' }],
            vi.fn()
        );

        await expect(manager.unsubscribeAll(entries.values())).resolves.toBeUndefined();
        expect(log.info).toHaveBeenCalledWith(
            expect.stringContaining('Unsubscribing uuid:test (service) at')
        );
    });
});
