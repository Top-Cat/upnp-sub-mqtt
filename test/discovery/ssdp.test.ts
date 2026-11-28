import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    sockets: [] as Array<Record<string, any>>
}));

vi.mock('dgram', () => ({
    default: {
        createSocket: vi.fn((_options, messageHandler) => {
            const socket: Record<string, any> = {
                handlers: {} as Record<string, ((...args: unknown[]) => void)[]>,
                messageHandler,
                bindArgs: [] as unknown[][],
                membershipArgs: [] as unknown[][],
                bind: vi.fn((...args: unknown[]) => {
                    socket.bindArgs.push(args);
                    const callback = args.find(arg => typeof arg === 'function');
                    if (callback) {
                        (callback as () => void)();
                    } else {
                        queueMicrotask(() => {
                            socket.handlers.listening?.forEach((handler: () => void) => handler());
                        });
                    }
                }),
                addMembership: vi.fn((...args: unknown[]) => {
                    socket.membershipArgs.push(args);
                }),
                setMulticastInterface: vi.fn(),
                close: vi.fn((callback?: () => void) => callback?.()),
                send: vi.fn(),
                on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
                    socket.handlers[event] ??= [];
                    socket.handlers[event].push(handler);
                    return socket;
                }),
                address: vi.fn(() => ({ port: 1901 }))
            };
            mocks.sockets.push(socket);
            return socket;
        })
    }
}));

vi.mock('os', () => ({
    networkInterfaces: vi.fn(() => ({
        en0: [
            { family: 'IPv4', address: '192.0.2.20', internal: false },
            { family: 'IPv4', address: '127.0.0.1', internal: true }
        ],
        en1: [
            { family: 'IPv4', address: '198.51.100.20', internal: false }
        ]
    }))
}));

let ssdp: (typeof import('../../src/discovery/ssdp'))['ssdp'];

beforeAll(async () => {
    ({ ssdp } = await import('../../src/discovery/ssdp'));
});

describe('SSDP', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('joins the SSDP multicast group on every external IPv4 interface', () => {
        const listeners = mocks.sockets.slice(0, 2);
        expect(listeners).toHaveLength(2);
        expect(listeners.map(socket => socket.bindArgs[0])).toEqual([
            [1900, '192.0.2.20', expect.any(Function)],
            [1900, '198.51.100.20', expect.any(Function)]
        ]);
        expect(listeners.map(socket => socket.membershipArgs[0])).toEqual([
            ['239.255.255.250', '192.0.2.20'],
            ['239.255.255.250', '198.51.100.20']
        ]);
    });

    it('parses M-SEARCH 200 OK responses', () => {
        const parser = ssdp as unknown as {
            mSearchResponseParser: (message: Buffer) => Record<string, string>;
        };
        const device = parser.mSearchResponseParser(Buffer.from(
            'HTTP/1.1 200 OK\r\nLOCATION: http://192.0.2.10/device.xml\r\nUSN: uuid:device\r\nSERVER: Test\r\n\r\n'
        ));

        expect(device.location).toBe('http://192.0.2.10/device.xml');
        expect(device.usn).toBe('uuid:device');
        expect(parser.mSearchResponseParser(Buffer.from('NOT HTTP'))).toEqual({});
    });

    it('ignores unrelated notification messages', () => {
        const parser = ssdp as unknown as {
            notifyResponseParser: (message: Buffer) => Record<string, string>;
        };

        expect(parser.notifyResponseParser(Buffer.from('NOTIFY unrelated'))).toEqual({});
    });

    it('sends M-SEARCH on each interface and listens for responses', async () => {
        vi.useFakeTimers();
        const firstNewSocket = mocks.sockets.length;
        ssdp.mSearch('upnp:rootdevice');
        await Promise.resolve();

        const searchSockets = mocks.sockets.slice(firstNewSocket);
        expect(searchSockets).toHaveLength(2);
        expect(searchSockets[0].bind).toHaveBeenCalledWith(undefined, '192.0.2.20');
        expect(searchSockets[1].bind).toHaveBeenCalledWith(undefined, '198.51.100.20');
        expect(searchSockets[0].setMulticastInterface).toHaveBeenCalledWith('192.0.2.20');
        expect(searchSockets[1].setMulticastInterface).toHaveBeenCalledWith('198.51.100.20');
        expect(searchSockets[0].send).toHaveBeenCalledWith(
            expect.any(Buffer),
            0,
            expect.any(Number),
            1900,
            '239.255.255.250'
        );
        expect(searchSockets[1].send).toHaveBeenCalled();

        const onFound = vi.fn();
        ssdp.once('DeviceFound', onFound);
        searchSockets[1].messageHandler(Buffer.from(
            'HTTP/1.1 200 OK\r\nLOCATION: http://192.0.2.10/device.xml\r\nUSN: uuid:device\r\nSERVER: Test\r\n\r\n'
        ));
        expect(onFound).toHaveBeenCalledWith(
            expect.objectContaining({ usn: 'uuid:device' }),
            '198.51.100.20'
        );

        const onInvalidFound = vi.fn();
        ssdp.on('DeviceFound', onInvalidFound);
        searchSockets[1].messageHandler(Buffer.from('NOT HTTP'));
        expect(onInvalidFound).not.toHaveBeenCalled();
        ssdp.off('DeviceFound', onInvalidFound);

        await vi.advanceTimersByTimeAsync(3000);
        expect(searchSockets[0].close).toHaveBeenCalledOnce();
        expect(searchSockets[1].close).toHaveBeenCalledOnce();
    });

    it('includes the receiving interface with SSDP alive notifications', () => {
        const onAvailable = vi.fn();
        ssdp.once('DeviceAvailable', onAvailable);
        mocks.sockets[1].messageHandler(Buffer.from(
            'NOTIFY * HTTP/1.1\r\nNTS: ssdp:alive\r\nNT: upnp:rootdevice\r\nLOCATION: http://192.0.2.10/device.xml\r\nUSN: uuid:device\r\n\r\n'
        ));

        expect(onAvailable).toHaveBeenCalledWith(
            expect.objectContaining({
                location: 'http://192.0.2.10/device.xml',
                usn: 'uuid:device'
            }),
            '198.51.100.20'
        );
    });

    it('ignores notifications without required SSDP headers', () => {
        const emit = vi.spyOn(ssdp, 'emit');
        mocks.sockets[0].messageHandler(Buffer.from(
            'NOTIFY * HTTP/1.1\r\nUSN: uuid:device\r\n\r\n'
        ));

        expect(emit).not.toHaveBeenCalled();
        emit.mockRestore();
    });

    it('uses ssdp:all when no search target is specified', async () => {
        vi.useFakeTimers();
        const firstNewSocket = mocks.sockets.length;
        ssdp.mSearch();
        await Promise.resolve();
        const searchSockets = mocks.sockets.slice(firstNewSocket);

        expect(searchSockets).toHaveLength(2);
        expect(searchSockets[0].send.mock.calls[0][0].toString()).toContain('ST:ssdp:all');

        await vi.advanceTimersByTimeAsync(3000);
    });

    it('closes immediately when there are no persistent listeners', async () => {
        const instance = ssdp as unknown as { udpServers: object[] };
        const listeners = instance.udpServers.splice(0);

        try {
            await new Promise<void>((resolve) => ssdp.close(resolve));
        } finally {
            instance.udpServers.push(...listeners);
        }
    });

    it('closes all persistent listeners', async () => {
        await new Promise<void>((resolve) => ssdp.close(resolve));
    });
});
