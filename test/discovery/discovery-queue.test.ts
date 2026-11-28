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
});
