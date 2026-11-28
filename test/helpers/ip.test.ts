import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    networkInterfaces: vi.fn()
}));

vi.mock('os', () => ({
    networkInterfaces: mocks.networkInterfaces
}));

import { localIps } from '../../src/helpers/ip';

describe('localIps', () => {
    beforeEach(() => {
        mocks.networkInterfaces.mockReturnValue({
            en0: [
                { family: 'IPv4', address: '192.0.2.20', internal: false },
                { family: 'IPv4', address: '127.0.0.1', internal: true },
                { family: 'IPv6', address: 'fe80::1', internal: false }
            ],
            en1: [
                { family: 4, address: '198.51.100.20', internal: false }
            ]
        });
    });

    it('returns only external IPv4 addresses for each interface', () => {
        expect(localIps()).toEqual([
            ['en0', '192.0.2.20'],
            ['en1', '198.51.100.20']
        ]);
    });

    it('handles interfaces without address lists', () => {
        mocks.networkInterfaces.mockReturnValue({ en0: undefined });

        expect(localIps()).toEqual([]);
    });
});
