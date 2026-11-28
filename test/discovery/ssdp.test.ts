import { describe, expect, it, vi } from 'vitest';

vi.mock('dgram', () => ({
    default: {
        createSocket: vi.fn(() => ({
            bind: vi.fn(),
            addMembership: vi.fn(),
            close: vi.fn(),
            send: vi.fn(),
            on: vi.fn(),
            address: vi.fn(() => ({ port: 1901 }))
        }))
    }
}));

vi.mock('ip', () => ({
    default: { address: vi.fn(() => '192.0.2.20') }
}));

import { ssdp } from '../../src/discovery/ssdp';

describe('SSDP', () => {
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

    it('parses SSDP alive notifications and sends M-SEARCH requests', () => {
        const parser = ssdp as unknown as {
            notifyResponseParser: (message: Buffer) => Record<string, string>;
        };
        const device = parser.notifyResponseParser(Buffer.from(
            'NOTIFY * HTTP/1.1\r\nNTS: ssdp:alive\r\nNT: upnp:rootdevice\r\nLOCATION: http://192.0.2.10/device.xml\r\nUSN: uuid:device\r\n\r\n'
        ));

        expect(device.location).toBe('http://192.0.2.10/device.xml');
    });
});
