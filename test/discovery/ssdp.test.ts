import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    sockets: [] as Array<Record<string, any>>
}));

vi.mock('dgram', () => ({
    default: {
        createSocket: vi.fn((_options, messageHandler) => {
            const socket: Record<string, any> = {
                handlers: {} as Record<string, ((...args: unknown[]) => void)[]>,
                messageHandler,
                bind: vi.fn((...args: unknown[]) => {
                    if (typeof args[2] === 'function') {
                        (args[2] as () => void)();
                    } else {
                        queueMicrotask(() => {
                            socket.handlers.listening?.forEach(handler => handler());
                        });
                    }
                }),
                addMembership: vi.fn(),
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

vi.mock('os', async (importOriginal) => {
    const actual = await importOriginal<typeof import('os')>();
    return {
        ...actual,
        networkInterfaces: vi.fn(() => ({
            en0: [
                { family: 'IPv4', address: '192.0.2.20', internal: false },
                { family: 'IPv4', address: '127.0.0.1', internal: true }
            ],
            en1: [
                { family: 'IPv4', address: '198.51.100.20', internal: false }
            ]
        }))
    };
});

import { ssdp } from '../../src/discovery/ssdp';

describe('SSDP', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('joins the SSDP multicast group on every external IPv4 interface', () => {
        const listeners = mocks.sockets.slice(0, 2);
        expect(listeners.map(socket => socket.bind.mock.calls[0])).toEqual([
            [1900, '192.0.2.20', expect.any(Function)],
            [1900, '198.51.100.20', expect.any(Function)]
        ]);
        expect(listeners.map(socket => socket.addMembership.mock.calls[0])).toEqual([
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
});
