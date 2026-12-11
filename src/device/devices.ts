import SubscriptionManager, { SubscriptionEntry } from './subscription-manager';
import { ssdp } from '../discovery/ssdp';
import DiscoveryQueue from '../discovery/discovery-queue';
import winston from 'winston';
import {
    DeviceDescriptorRootDevice,
    downloadDescriptor,
    findServices,
    InvalidDeviceDescriptorError
} from './device-descriptor';
import { extractProperties } from '../helpers/properties';
import mqtt from 'mqtt';

export interface Discovery {
    location: string;
    server: string;
    usn: string;
    localIp: string;
}

interface Device {
    host: string;
    location: string;
    localIp: string;
    description: DeviceDescriptorRootDevice;
    subscriptions: Map<string, SubscriptionEntry>;
}

export class DeviceManager {
    private readonly devices = new Map<string, Device>();
    private readonly processed = new Set<string>();
    private readonly discoveryQueue: DiscoveryQueue<Discovery>;

    constructor(
        readonly mqtt: mqtt.MqttClient,
        readonly mqttPrefix: string,
        readonly log: winston.Logger,
        readonly subscriptionManager: SubscriptionManager
    ) {
        this.discoveryQueue = new DiscoveryQueue<Discovery>(
            async (discovery): Promise<void> => {
                try {
                    await this.discoverDevice(discovery);
                } catch (err) {
                    if (err instanceof InvalidDeviceDescriptorError) {
                        this.ignoreInvalidDescriptor(discovery);
                        return;
                    }
                    throw err;
                }
            },
            async (discovery, err): Promise<void> => {
                this.log.error(err);
                this.log.warn('Rolling back subscriptions');
                await this.removeDevice(discovery.usn);
            }
        );
        ssdp.on('DeviceFound', (discovery: Discovery, localIp: string): void => {
            this.logSsdpEvent('DeviceFound', discovery, localIp);
            this.discoveryQueue.enqueue({ ...discovery, localIp });
        });
        ssdp.on('DeviceAvailable', (discovery: Discovery, localIp: string): void => {
            this.logSsdpEvent('DeviceAvailable', discovery, localIp);
            this.discoveryQueue.enqueue({ ...discovery, localIp });
        });
        ssdp.on('DeviceUpdate', (discovery: Discovery, localIp: string): void => {
            this.logSsdpEvent('DeviceUpdate', discovery, localIp);
            void this.update({ ...discovery, localIp });
        });
        ssdp.on('DeviceUnavailable', (discovery: Discovery, localIp: string): void => {
            this.logSsdpEvent('DeviceUnavailable', discovery, localIp);
            void this.remove({ ...discovery, localIp });
        });
    }

    async discover(discovery: Discovery): Promise<void> {
        await this.discoverDevice(discovery);
    }

    async update(discovery: Discovery): Promise<void> {
        const currentDevice = this.getDevice(discovery.usn);
        this.log.verbose(
            `Updating ${discovery.usn}: ${currentDevice?.location ?? 'not currently tracked'} -> ${discovery.location}`
        );
        try {
            await this.remove(discovery);
            this.markUnprocessed(discovery.location);
            await this.discover(discovery);
        } catch (err) {
            if (err instanceof InvalidDeviceDescriptorError) {
                this.ignoreInvalidDescriptor(discovery);
            }
            this.log.error(`Error processing ${discovery.usn}: ${err}`);
        }
    }

    async remove(discovery: Discovery): Promise<void> {
        const currentDevice = this.getDevice(discovery.usn);
        this.log.verbose(
            `Removing ${discovery.usn} requested for ${discovery.location}; currently tracked at ${currentDevice?.location ?? 'no location'}`
        );
        try {
            await this.removeDevice(discovery.usn);
        } catch (err) {
            this.log.error(`Error removing ${discovery.usn}: ${err}`);
        }
    }

    getDevice(usn: string): Device | undefined {
        return this.devices.get(usn);
    }

    setDevice(usn: string, device: Device): void {
        this.devices.set(usn, device);
    }

    deleteDevice(usn: string): void {
        this.devices.delete(usn);
    }

    getDeviceUsns(): IterableIterator<string> {
        return this.devices.keys();
    }

    isProcessed(location: string): boolean {
        return this.processed.has(location);
    }

    markProcessed(location: string): void {
        this.processed.add(location);
    }

    markUnprocessed(location: string): void {
        this.processed.delete(location);
    }

    startDiscoveryQueue(): void {
        this.discoveryQueue.start();
    }

    async shutdown(): Promise<void> {
        await this.discoveryQueue.close();
        await Promise.all(Array.from(this.devices.keys()).map(usn => this.removeDevice(usn)));
    }

    private async removeDevice(usn: string): Promise<void> {
        const device = this.getDevice(usn);
        if (!device) {
            return;
        }

        this.announceByeBye(device);
        this.deleteDevice(usn);
        this.markUnprocessed(device.location);
        await this.subscriptionManager.unsubscribeAll(device.subscriptions.values());
        this.log.info(
            `Removed ${usn} at ${device.location}; unsubscribed ${device.subscriptions.size} subscriptions`
        );
    }

    private logSsdpEvent(event: string, discovery: Discovery, localIp: string): void {
        const currentDevice = this.getDevice(discovery.usn);
        this.log.verbose(
            `SSDP ${event}: ${discovery.usn} at ${discovery.location} via ${localIp}; currently tracked at ${currentDevice?.location ?? 'no location'}`
        );
    }

    private ignoreInvalidDescriptor(discovery: Discovery): void {
        this.markProcessed(discovery.location);
        this.log.warn(`Ignoring invalid descriptor at ${discovery.location} until the device updates`);
    }

    private async discoverDevice(discovery: Discovery): Promise<void> {
        if (this.isProcessed(discovery.location)) {
            this.log.verbose(`Skipping already-processed location ${discovery.location} for ${discovery.usn}`);
            return;
        }

        this.log.verbose(`Discovering ${discovery.usn} at ${discovery.location}`);
        this.markProcessed(discovery.location);
        const descriptorUrl = new URL(discovery.location);

        try {
            const descriptor = await downloadDescriptor(descriptorUrl);
            if (!descriptor.root) {
                throw new InvalidDeviceDescriptorError(
                    `Failed to parse description of ${discovery.server} at ${discovery.location}`
                );
            }

            const device: Device = {
                host: descriptorUrl.host,
                location: discovery.location,
                localIp: discovery.localIp,
                description: descriptor.root.device,
                subscriptions: new Map()
            };
            const existingDevice = this.getDevice(discovery.usn);
            if (existingDevice && existingDevice.location !== discovery.location) {
                this.log.warn(
                    `New location for ${discovery.usn}: ${discovery.location}; previous location ${existingDevice.location} still has ${existingDevice.subscriptions.size} subscriptions`
                );
            }
            this.setDevice(discovery.usn, device);
            this.announceDiscovery(device);
            const entries = await this.subscriptionManager.subscribeAll(
                discovery.usn,
                device.localIp,
                findServices(device.description, discovery.location),
                (serviceId, message) => {
                    this.publishDeviceMessage(device, extractProperties(message), serviceId);
                },
                (serviceId, replacement) => {
                    const currentDevice = this.getDevice(discovery.usn);
                    if (currentDevice) {
                        currentDevice.subscriptions.set(replacement.subscriptionId, {
                            serviceId,
                            ...replacement
                        });
                    }
                }
            );
            for (const entry of entries.values()) {
                device.subscriptions.set(entry.subscriptionId, entry);
            }
            this.log.verbose(
                `Discovered ${discovery.usn} at ${discovery.location} with ${entries.size} subscriptions`
            );
        } catch (err) {
            this.markUnprocessed(discovery.location);
            this.log.error(`${discovery.server}@${discovery.location} [${discovery.usn}]: ${err}`);
            throw err;
        }
    }

    private publishDeviceMessage(device: Device, body: object, ...sub: string[]): void {
        const msg = JSON.stringify({
            host: device.host,
            name: device.description.friendlyName,
            model: device.description.modelName,
            ...body
        });
        this.mqtt.publish([this.mqttPrefix, device.description.UDN, ...sub].join('/'), msg);
    }

    private announceDiscovery(device: Device): void {
        this.publishDeviceMessage(device, {
            available: true
        });
    }

    private announceByeBye(device: Device): void {
        this.publishDeviceMessage(device, {
            available: false
        });
    }
}


