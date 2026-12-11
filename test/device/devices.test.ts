import { beforeEach, describe, expect, it, vi } from 'vitest';
import winston from 'winston';
import mqtt from 'mqtt';

const mocks = vi.hoisted(() => ({
    listeners: {} as Record<string, ((discovery: object, localIp: string) => void)[]>
}));

vi.mock('../../src/discovery/ssdp', () => ({
    ssdp: {
        on: vi.fn((event: string, listener: (discovery: object, localIp: string) => void) => {
            mocks.listeners[event] ??= [];
            mocks.listeners[event].push(listener);
        })
    }
}));

vi.mock('../../src/device/device-descriptor', () => ({
    InvalidDeviceDescriptorError: class InvalidDeviceDescriptorError extends Error {},
    downloadDescriptor: vi.fn(),
    findServices: vi.fn(() => [])
}));

import {
    downloadDescriptor,
    InvalidDeviceDescriptorError
} from '../../src/device/device-descriptor';
import { DeviceManager } from '../../src/device/devices';
import SubscriptionManager from '../../src/device/subscription-manager';

describe('DeviceManager', () => {
    beforeEach(() => {
        vi.mocked(downloadDescriptor).mockReset();
        mocks.listeners = {};
    });

    function createManager() {
        const mqttClient = { publish: vi.fn() } as unknown as mqtt.MqttClient;
        const log = {
            verbose: vi.fn(),
            info: vi.fn(),
            error: vi.fn(),
            warn: vi.fn()
        } as unknown as winston.Logger;
        const subscriptionManager = new SubscriptionManager(log);
        const subscribeAll = vi.spyOn(subscriptionManager, 'subscribeAll')
            .mockResolvedValue(new Map());
        vi.spyOn(subscriptionManager, 'unsubscribeAll').mockResolvedValue();
        return {
            mqtt: mqttClient,
            log,
            subscriptionManager,
            subscribeAll,
            manager: new DeviceManager(
                mqttClient,
                'upnp',
                log,
                subscriptionManager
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
        const { manager, mqtt, subscribeAll } = createManager();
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
        expect(subscribeAll).toHaveBeenCalledWith(
            discovery.usn,
            discovery.localIp,
            [],
            expect.any(Function),
            expect.any(Function)
        );
        const replacementHandler = subscribeAll.mock.calls[0][4];
        replacementHandler?.('service', {
            subscriptionId: 'replacement',
            subscription: {} as never
        });
        expect(manager.getDevice(discovery.usn)?.subscriptions.has('replacement')).toBe(true);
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

    it('does not retry invalid descriptors until the device updates', async () => {
        vi.mocked(downloadDescriptor).mockRejectedValue(
            new InvalidDeviceDescriptorError('Non-whitespace before first tag')
        );
        const { manager, log } = createManager();
        const discovery = {
            location: 'http://192.0.2.18/device.xml',
            server: 'Test Server',
            usn: 'uuid:invalid-descriptor',
            localIp: '192.0.2.20'
        };

        mocks.listeners.DeviceFound[0](discovery, discovery.localIp);
        manager.startDiscoveryQueue();
        await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(
            `Ignoring invalid descriptor at ${discovery.location} until the device updates`
        ));

        mocks.listeners.DeviceAvailable[0](discovery, discovery.localIp);
        expect(manager.isProcessed(discovery.location)).toBe(true);
        expect(downloadDescriptor).toHaveBeenCalledOnce();

        await manager.update(discovery);
        expect(downloadDescriptor).toHaveBeenCalledTimes(2);
        mocks.listeners.DeviceAvailable[0](discovery, discovery.localIp);
        expect(manager.isProcessed(discovery.location)).toBe(true);
        expect(downloadDescriptor).toHaveBeenCalledTimes(2);
        await manager.shutdown();
    });

    it('processes discoveries from both SSDP discovery events with their interface IP', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({
            root: { device: { UDN: 'uuid:device' } }
        });
        const { manager } = createManager();
        const discovery = {
            location: 'http://192.0.2.15/device.xml',
            server: 'Test Server',
            usn: 'uuid:found',
            localIp: '192.0.2.20'
        };
        const available = {
            ...discovery,
            location: 'http://198.51.100.15/device.xml',
            usn: 'uuid:available',
            localIp: '198.51.100.20'
        };

        mocks.listeners.DeviceFound[0](discovery, '192.0.2.21');
        mocks.listeners.DeviceAvailable[0](available, '198.51.100.21');
        manager.startDiscoveryQueue();

        await vi.waitFor(() => {
            expect(manager.getDevice('uuid:found')?.localIp).toBe('192.0.2.21');
            expect(manager.getDevice('uuid:available')?.localIp).toBe('198.51.100.21');
        });
        await manager.shutdown();
    });

    it('updates and removes devices from SSDP events and ignores late replacements', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({
            root: { device: { UDN: 'uuid:device' } }
        });
        const { manager, subscribeAll, log } = createManager();
        const discovery = {
            location: 'http://192.0.2.16/device.xml',
            server: 'Test Server',
            usn: 'uuid:event',
            localIp: '192.0.2.20'
        };

        await manager.discover(discovery);
        const updatedDiscovery = {
            ...discovery,
            location: 'http://192.0.2.17/device.xml'
        };
        mocks.listeners.DeviceUpdate[0](updatedDiscovery, '192.0.2.22');
        expect(log.verbose).toHaveBeenCalledWith(
            expect.stringContaining(
                `SSDP DeviceUpdate: uuid:event at ${updatedDiscovery.location} via 192.0.2.22; currently tracked at ${discovery.location}`
            )
        );
        await vi.waitFor(() => expect(downloadDescriptor).toHaveBeenCalledTimes(2));
        expect(manager.getDevice(discovery.usn)?.localIp).toBe('192.0.2.22');

        await manager.remove(discovery);
        const replacementHandler = subscribeAll.mock.calls[0][4];
        replacementHandler?.('service', {
            subscriptionId: 'late-replacement',
            subscription: {} as never
        });
        expect(manager.getDevice(discovery.usn)).toBeUndefined();
    });

    it('removes devices when SSDP reports them unavailable', async () => {
        vi.mocked(downloadDescriptor).mockResolvedValue({
            root: { device: { UDN: 'uuid:device' } }
        });
        const { manager } = createManager();
        const discovery = {
            location: 'http://192.0.2.17/device.xml',
            server: 'Test Server',
            usn: 'uuid:unavailable',
            localIp: '192.0.2.20'
        };
        await manager.discover(discovery);

        mocks.listeners.DeviceUnavailable[0](discovery, discovery.localIp);

        await vi.waitFor(() => expect(manager.getDevice(discovery.usn)).toBeUndefined());
    });
});
