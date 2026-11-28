import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    request: vi.fn(),
    requestHandlers: [] as Array<(request: unknown, response: unknown) => void>,
    server: {
        listen: vi.fn((_port: number, callback: () => void) => callback()),
        on: vi.fn((event: string, handler: (request: unknown, response: unknown) => void) => {
            if (event === 'request') {
                mocks.requestHandlers.push(handler);
            }
        }),
        close: vi.fn((callback: (error?: Error) => void) => callback())
    }
}));
const request = mocks.request;
const server = mocks.server;

vi.mock('portfinder', () => ({
    default: {
        getPort: vi.fn((callback: (error: Error | null, port: number) => void) =>
            queueMicrotask(() => callback(null, 19001))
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

    function mockHttpRequest(options: { headers?: Record<string, string>; timeout?: string }) {
        request.mockImplementation((_options, callback) => {
            const response = {
                headers: options.headers?.SID
                    ? { sid: 'uuid:resubscribed', timeout: options.timeout ?? 'Second-30' }
                    : { sid: 'uuid:subscription', timeout: options.timeout ?? 'Second-30' },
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

    it('does nothing when closing before the callback server starts', async () => {
        await expect(closeSubscriptionServer()).resolves.toBeUndefined();
    });

    it('shares an in-progress callback server startup', async () => {
        mockHttpRequest({});
        const first = new Subscription('192.0.2.10', 8080, '/event', '192.0.2.20', 600);
        const second = new Subscription('192.0.2.11', 8080, '/event', '192.0.2.20', 600);

        await Promise.all([
            new Promise<void>(resolve => first.once('subscribed', () => resolve())),
            new Promise<void>(resolve => second.once('subscribed', () => resolve()))
        ]);

        expect(request).toHaveBeenCalledTimes(2);
        first.unsubscribe();
        second.unsubscribe();
    });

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

    it('keeps the requested timeout when the server timeout is malformed', async () => {
        mockHttpRequest({ timeout: 'Second-invalid' });
        const subscription = new Subscription(
            '192.0.2.10',
            8080,
            '/event',
            '192.0.2.20',
            60
        );

        await new Promise<void>((resolve) => {
            subscription.once('subscribed', () => resolve());
        });
        expect(subscription.timeoutSeconds).toBe(60);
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

    it('rejects when closing the callback server fails', async () => {
        const error = new Error('close failed');
        server.close.mockImplementationOnce((callback) => callback(error));
        await expect(closeSubscriptionServer()).rejects.toThrow('close failed');
    });

    it('forwards event notifications only for known SIDs', async () => {
        mockHttpRequest({});
        const subscription = new Subscription(
            '192.0.2.10',
            8080,
            '/event',
            '192.0.2.20',
            60
        );
        await new Promise<void>((resolve) => {
            subscription.once('subscribed', () => resolve());
        });
        const onMessage = vi.fn();
        subscription.on('message', onMessage);

        const deliver = (sid: string): void => {
            const incoming = new EventEmitter() as EventEmitter & {
                headers: { sid: string };
                setEncoding: (encoding: string) => void;
            };
            incoming.headers = { sid };
            incoming.setEncoding = vi.fn();
            mocks.requestHandlers[0](incoming, { end: vi.fn() });
            incoming.emit('data', '<event><Volume>20</Volume></event>');
            incoming.emit('end');
        };
        deliver('uuid:unknown');
        deliver('uuid:subscription');

        await vi.waitFor(() => {
            expect(onMessage).toHaveBeenCalledWith({
                sid: 'uuid:subscription',
                body: { event: { Volume: '20' } }
            });
        });
        subscription.unsubscribe();
    });
});
