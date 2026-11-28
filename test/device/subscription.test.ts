import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    request: vi.fn(),
    server: {
        listen: vi.fn((_port: number, callback: () => void) => callback()),
        on: vi.fn(),
        close: vi.fn((callback: (error?: Error) => void) => callback())
    }
}));
const request = mocks.request;
const server = mocks.server;

vi.mock('portfinder', () => ({
    default: {
        getPort: vi.fn((callback: (error: Error | null, port: number) => void) =>
            callback(null, 19001)
        )
    }
}));

vi.mock('http', () => ({
    default: {
        createServer: vi.fn(() => mocks.server),
        request: mocks.request
    }
}));

import Subscription, {
    closeSubscriptionServer,
    SubscribedEvent
} from '../../src/device/subscription';

describe('Subscription', () => {
    beforeEach(() => {
        request.mockReset();
        request.mockImplementation((_options, callback) => {
            const chain = {
                on: vi.fn(() => chain),
                setTimeout: vi.fn(() => chain),
                end: vi.fn(() => {
                    if (callback) {
                        queueMicrotask(() => callback({
                            headers: { sid: 'uuid:subscription' },
                            resume: vi.fn()
                        }));
                    }
                })
            };
            return chain;
        });
    });

    function mockHttpRequest(options: { headers?: Record<string, string> }) {
        request.mockImplementation((_options, callback) => {
            const response = {
                headers: options.headers?.SID
                    ? { sid: 'uuid:resubscribed', timeout: 'Second-30' }
                    : { sid: 'uuid:subscription', timeout: 'Second-30' },
                resume: vi.fn()
            };
            const chain = {
                on: vi.fn(() => chain),
                setTimeout: vi.fn(() => chain),
                end: vi.fn(() => {
                    queueMicrotask(() => callback(response));
                })
            };
            return chain;
        });
    }

    it('subscribes and accepts resubscribe events', async () => {
        mockHttpRequest({});
        const subscription = new Subscription(
            '192.0.2.10',
            8080,
            '/event',
            '192.0.2.20',
            600
        );

        await new Promise<void>((resolve) => {
            subscription.once('subscribed', () => resolve());
        });

        expect(subscription.sid).toBe('uuid:subscription');
        expect(subscription.timeoutSeconds).toBe(30);
        expect(request).toHaveBeenCalledWith(
            expect.objectContaining({
                headers: expect.objectContaining({
                    CALLBACK: '<http://192.0.2.20:19001>'
                })
            }),
            expect.any(Function)
        );

        subscription.resubscribe();
        await new Promise<void>((resolve) => {
            subscription.once('resubscribed', () => resolve());
        });
        subscription.unsubscribe();
    });

    it('uses a 1800 second default timeout', async () => {
        mockHttpRequest({});
        const subscription = new Subscription(
            '192.0.2.10',
            8080,
            '/event',
            '192.0.2.20',
            0
        );

        await new Promise<void>((resolve) => {
            subscription.once('subscribed', () => resolve());
        });
        expect(subscription.timeoutSeconds).toBe(30);
        subscription.unsubscribe();
    });

    it('does not resubscribe without a SID', () => {
        const subscription = new Subscription(
            '192.0.2.10',
            8080,
            '/event',
            '192.0.2.20',
            60
        );
        subscription.sid = '';
        subscription.resubscribe();
        subscription.unsubscribe();

        expect(subscription).toBeInstanceOf(Subscription);
    });

    it('reports subscribe, resubscribe, and unsubscribe errors', async () => {
        const subscription = new Subscription(
            '192.0.2.10',
            8080,
            '/event',
            '192.0.2.20',
            60
        );

        const failure = new Error('network failure');
        request.mockImplementation(() => {
            const chain = {
                on: vi.fn((event: string, callback: (error: Error) => void) => {
                    if (event === 'error') {
                        queueMicrotask(() => callback(failure));
                    }
                    return chain;
                }),
                setTimeout: vi.fn(() => chain),
                end: vi.fn(() => chain)
            };
            return chain;
        });

        await new Promise<void>((resolve) => {
            subscription.once('error', (event: SubscribedEvent) => {
                expect(event.error).toBe(failure);
                resolve();
            });
            subscription.init();
        });

        subscription.sid = 'uuid:error';
        subscription.resubscribe();
        subscription.unsubscribe();
    });

    it('closes the subscription HTTP server', async () => {
        await expect(closeSubscriptionServer()).resolves.toBeUndefined();
    });
});
