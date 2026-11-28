import { afterEach, describe, expect, it, vi } from 'vitest';
import DiscoveryQueue from '../../src/discovery/discovery-queue';

describe('DiscoveryQueue', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('processes enqueued items', async () => {
        const processed: string[] = [];
        const queue = new DiscoveryQueue<string>(
            async (item) => {
                processed.push(item);
            },
            undefined,
            1
        );

        queue.enqueue('device');
        queue.start();

        await vi.waitFor(() => expect(processed).toEqual(['device']));
        await queue.close();
    });

    it('reports failures and retries items', async () => {
        vi.useFakeTimers();
        const attempts: string[] = [];
        const failures: string[] = [];
        let processCount = 0;
        const queue = new DiscoveryQueue<string>(
            async (item) => {
                attempts.push(item);
                processCount += 1;
                if (processCount === 1) {
                    throw new Error('temporary failure');
                }
            },
            async (item) => {
                failures.push(item);
            },
            1,
            10
        );

        queue.enqueue('device');
        queue.start();
        await vi.advanceTimersByTimeAsync(10);

        expect(failures).toEqual(['device']);
        expect(attempts).toEqual(['device', 'device']);
        await queue.close();
    });

    it('stops without starting and resolves close', async () => {
        const queue = new DiscoveryQueue<string>(async () => undefined);

        await expect(queue.close()).resolves.toBeUndefined();
        queue.start();
        queue.enqueue('ignored');
        await expect(queue.close()).resolves.toBeUndefined();
    });

    it('does not start twice and cancels the empty-queue delay when closing', async () => {
        vi.useFakeTimers();
        const queue = new DiscoveryQueue<string>(async () => undefined, undefined, 100);

        queue.start();
        queue.start();
        await expect(queue.close()).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stops after a processing failure when already closed', async () => {
        let releaseProcessing: (() => void) | undefined;
        const queue = new DiscoveryQueue<string>(() => new Promise<void>((_resolve, reject) => {
            releaseProcessing = () => reject(new Error('processing failed'));
        }));

        queue.enqueue('device');
        queue.start();
        const closing = queue.close();
        releaseProcessing?.();

        await expect(closing).resolves.toBeUndefined();
    });

    it('stops after the failure callback closes the queue', async () => {
        let queue: DiscoveryQueue<string>;
        let notifyFailure: (() => void) | undefined;
        const failureHandled = new Promise<void>((resolve) => {
            notifyFailure = resolve;
        });
        queue = new DiscoveryQueue<string>(
            async () => {
                throw new Error('processing failed');
            },
            async () => {
                void queue.close();
                notifyFailure?.();
            }
        );

        queue.enqueue('device');
        queue.start();
        await failureHandled;
        await queue.close();
    });

    it('stops during the retry delay when no failure callback is set', async () => {
        vi.useFakeTimers();
        const queue = new DiscoveryQueue<string>(
            async () => {
                throw new Error('processing failed');
            },
            undefined,
            1,
            100
        );

        queue.enqueue('device');
        queue.start();
        await Promise.resolve();
        await expect(queue.close()).resolves.toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });
});
