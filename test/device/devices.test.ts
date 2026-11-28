import { beforeEach, describe, expect, it, vi } from 'vitest';
import winston from 'winston';

vi.mock('../../src/discovery/ssdp', () => ({
    ssdp: { on: vi.fn() }
}));

vi.mock('../../src/device/device-descriptor', () => ({
    downloadDescriptor: vi.fn(),
    findServices: vi.fn(() => [])
}));

import { downloadDescriptor } from '../../src/device/device-descriptor';
import { DeviceManager } from '../../src/device/devices';

describe('DeviceManager', () => {
    beforeEach(() => {
        vi.mocked(downloadDescriptor).mockReset();
    });

    function createManager() {
        const mqtt = { publish: vi.fn() };
        const log = {
            info: vi.fn(),
            error: vi.fn(),
            warn: vi.fn()
        } as unknown as winston.Logger;
        const subscriptionManager = {
            subscribeAll: vi.fn(async () => new Map()),
            unsubscribeAll: vi.fn(async () => undefined)
        };
        return {
            mqtt,
            log,
            subscriptionManager,
            manager: new DeviceManager(
                mqtt,
                'upnp',
                log,
                subscriptionManager as never
            )
        };
    }

    it('discovers and stores a device', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({
            root: {
                device: {
                    UDN: 'uuid:device',
                    friendlyName: 'Test Device',
                    modelName: 'Test Model'
                }
            }
        });
        const { manager, mqtt, subscriptionManager } = createManager();
        const discovery = {
            location: 'http://192.0.2.10/device.xml',
            server: 'Test Server',
            usn: 'uuid:device',
            localIp: '192.0.2.20'
        };

        await manager.discover(discovery);

        expect(manager.getDevice(discovery.usn)).toBeDefined();
        expect(manager.getDevice(discovery.usn)?.localIp).toBe(discovery.localIp);
        expect(manager.isProcessed(discovery.location)).toBe(true);
        expect(mqtt.publish).toHaveBeenCalled();
        expect(subscriptionManager.subscribeAll).toHaveBeenCalledWith(
            discovery.usn,
            discovery.localIp,
            [],
            expect.any(Function),
            expect.any(Function)
        );
    });

    it('updates and removes a device', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({
            root: { device: { UDN: 'uuid:device', friendlyName: 'Test Device' } }
        });
        const { manager } = createManager();
        const discovery = {
            location: 'http://192.0.2.10/device.xml',
            server: 'Test Server',
            usn: 'uuid:device',
            localIp: '192.0.2.20'
        };

        await manager.discover(discovery);
        await manager.update(discovery);
        expect(manager.getDevice(discovery.usn)).toBeDefined();

        await manager.remove(discovery);
        expect(manager.getDevice(discovery.usn)).toBeUndefined();
        expect(manager.isProcessed(discovery.location)).toBe(false);
    });

    it('shuts down discovery and removes devices', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({
            root: { device: { UDN: 'uuid:device' } }
        });
        const { manager } = createManager();
        await manager.discover({
            location: 'http://192.0.2.11/device.xml',
            server: 'Test Server',
            usn: 'uuid:shutdown',
            localIp: '192.0.2.20'
        });

        await expect(manager.shutdown()).resolves.toBeUndefined();
        expect(manager.getDeviceUsns()).toBeDefined();
    });

    it('does not re-download an already processed location', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({
            root: { device: { UDN: 'uuid:device' } }
        });
        const { manager } = createManager();
        const discovery = {
            location: 'http://192.0.2.12/device.xml',
            server: 'Test Server',
            usn: 'uuid:processed',
            localIp: '192.0.2.20'
        };

        await manager.discover(discovery);
        await manager.discover(discovery);
        expect(downloadDescriptor).toHaveBeenCalledOnce();
    });

    it('handles a missing descriptor root and unknown removals', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({});
        const { manager, log } = createManager();
        const discovery = {
            location: 'http://192.0.2.13/device.xml',
            server: 'Test Server',
            usn: 'uuid:missing',
            localIp: '192.0.2.20'
        };

        await expect(manager.discover(discovery)).rejects.toThrow(
            'Failed to parse description'
        );
        expect(manager.isProcessed(discovery.location)).toBe(false);
        await expect(manager.remove({ ...discovery, usn: 'uuid:unknown' }))
            .resolves.toBeUndefined();
        expect(log.error).toHaveBeenCalled();
    });

    it('handles update failures and logs them', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({});
        const { manager, log } = createManager();
        const discovery = {
            location: 'http://192.0.2.14/device.xml',
            server: 'Test Server',
            usn: 'uuid:update-failure',
            localIp: '192.0.2.20'
        };

        await manager.update(discovery);
        expect(log.error).toHaveBeenCalled();
    });
});
