import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    get: vi.fn(),
    parseResult: null as Error | null,
    descriptor: undefined as object | undefined
}));

vi.mock('http', () => ({
    default: {
        get: mocks.get
    }
}));

vi.mock('../../src/helpers/xml', () => ({
    default: vi.fn((callback: (error: Error | null, data: object | undefined) => void) =>
        () => callback(mocks.parseResult, mocks.descriptor)
    )
}));

import {
    DeviceDescriptorRootDevice,
    downloadDescriptor,
    findServices,
    InvalidDeviceDescriptorError
} from '../../src/device/device-descriptor';

describe('downloadDescriptor', () => {
    beforeEach(() => {
        mocks.get.mockReset();
        mocks.parseResult = null;
        mocks.descriptor = { root: { device: { friendlyName: 'Test Device' } } };
    });

    it('downloads and parses a descriptor', async () => {
        mocks.get.mockImplementation((_options, callback) => {
            callback({});
            return { on: vi.fn().mockReturnThis() };
        });

        await expect(downloadDescriptor(new URL('http://192.0.2.10/device.xml')))
            .resolves.toEqual(mocks.descriptor);
    });

    it('rejects parse errors', async () => {
        mocks.parseResult = new Error('invalid XML');
        mocks.get.mockImplementation((_options, callback) => {
            callback({});
            return { on: vi.fn().mockReturnThis() };
        });

        await expect(downloadDescriptor(new URL('http://192.0.2.10/device.xml')))
            .rejects.toBeInstanceOf(InvalidDeviceDescriptorError);
    });

    it('rejects network errors', async () => {
        mocks.get.mockImplementation(() => ({
            on: vi.fn((event: string, callback: (error: Error) => void) => {
                if (event === 'error') {
                    callback(new Error('network failure'));
                }
                return undefined;
            })
        }));

        await expect(downloadDescriptor(new URL('http://192.0.2.10/device.xml')))
            .rejects.toThrow('network failure');
    });

    it('rejects a response that has no parsed data', async () => {
        mocks.descriptor = undefined;
        mocks.get.mockImplementation((_options, callback) => {
            callback({});
            return { on: vi.fn().mockReturnThis() };
        });

        await expect(downloadDescriptor(new URL('http://192.0.2.10/device.xml')))
            .rejects.toThrow('returned no data');
    });
});

describe('findServices', () => {
    it('returns event services with absolute paths', () => {
        const device = {
            serviceList: {
                service: [
                    {
                        serviceId: 'urn:upnp-org:serviceId:RenderingControl',
                        eventSubURL: '/event/rendering',
                        serviceType: 'urn:schemas-upnp-org:service:RenderingControl',
                        SCPDURL: '/scpd/rendering',
                        controlURL: '/control/rendering'
                    },
                    {
                        serviceId: 'urn:upnp-org:serviceId:ConnectionManager',
                        eventSubURL: '',
                        serviceType: 'urn:schemas-upnp-org:service:ConnectionManager',
                        SCPDURL: '/scpd/connection',
                        controlURL: '/control/connection'
                    }
                ]
            }
        } as Parameters<typeof findServices>[0];

        expect(findServices(device, 'http://192.0.2.10:8080/device.xml')).toEqual([
            {
                serviceId: 'urn:upnp-org:serviceId:RenderingControl',
                path: 'http://192.0.2.10:8080/event/rendering'
            }
        ]);
    });

    it('supports a single event service object', () => {
        const device: DeviceDescriptorRootDevice = {
            serviceList: {
                service: [
                    {
                        serviceId: 'urn:upnp-org:serviceId:AVTransport',
                        eventSubURL: '/event/transport',
                        serviceType: 'urn:schemas-upnp-org:service:AVTransport',
                        SCPDURL: '/scpd/transport',
                        controlURL: '/control/transport'
                    }
                ]
            }
        };

        expect(findServices(device, 'http://192.0.2.10/device.xml')).toEqual([
            {
                serviceId: 'urn:upnp-org:serviceId:AVTransport',
                path: 'http://192.0.2.10/event/transport'
            }
        ]);
    });

    it('returns no services when the service list is absent', () => {
        expect(findServices({}, 'http://192.0.2.10/device.xml')).toEqual([]);
    });
});
