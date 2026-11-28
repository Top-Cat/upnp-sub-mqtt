import http from 'http';
import url from 'url';
import Subscription, { Message, SubscribedEvent } from './subscription';
import parseXmlResponse from './xml';
import { ssdp } from './ssdp';
import DiscoveryQueue from './discovery-queue';

export interface Discovery {
    location: string;
    server: string;
    usn: string;
}

interface SubscriptionEntry {
    subscriptionId: string;
    serviceId?: string;
    subscription: Subscription;
}

interface Device {
    host: string;
    location: string;
    description: DeviceDescriptorRootDevice;
    subscriptions: Map<string, SubscriptionEntry>;
}

interface Service {
    serviceId: string;
    path: string;
}

interface DeviceDescriptor {
    root?: DeviceDescriptorRoot;
}

interface DeviceDescriptorRoot {
    device?: DeviceDescriptorRootDevice;
    specVersion?: DeviceDescriptorRootSpec;
}

interface DeviceDescriptorRootSpec {
    major: number;
    minor: number;
}

interface DeviceDescriptorRootDevice {
    deviceType?: string;
    friendlyName?: string;
    manufacturer?: string;
    manufacturerURL?: string;
    modelDescription?: string;
    modelName?: string;
    modelURL?: string;
    UDN?: string;
    modelNumber?: string;
    serialNumber?: string;
    ssidName?: string;
    uuid?: string;
    iconList?: DeviceDescriptorIconList;
    serviceList?: DeviceDescriptorServiceList;
}

interface DeviceDescriptorIconList {
    icon: DeviceDescriptorIcon[];
}

interface DeviceDescriptorIcon {
    mimetype: string;
    width: number;
    height: number;
    depth: number;
    url: string;
}

interface DeviceDescriptorServiceList {
    service: DeviceDescriptorService[];
}

interface DeviceDescriptorService {
    serviceType: string;
    serviceId: string;
    SCPDURL: string;
    controlURL: string;
    eventSubURL: string;
}

export class DeviceManager {
    private readonly devices = new Map<string, Device>();
    private readonly processed = new Set<string>();
    private readonly discoveryQueue: DiscoveryQueue<Discovery>;

    constructor(
        readonly mqtt: { publish(topic: string, message: string): void },
        readonly mqttPrefix: string,
        readonly log: {
            info(message: string): void;
            warn(message: string): void;
            error(message: unknown): void;
        }
    ) {
        this.discoveryQueue = new DiscoveryQueue<Discovery>(
            async (discovery): Promise<void> => {
                await processDiscovery(this, discovery);
            },
            async (discovery, err): Promise<void> => {
                this.log.error(err);
                this.log.warn('Rolling back subscriptions');
                await unprocess(this, discovery.usn);
            }
        );
        ssdp.on('DeviceFound', (discovery: Discovery): void => {
            this.discoveryQueue.enqueue(discovery);
        });
        ssdp.on('DeviceAvailable', (discovery: Discovery): void => {
            this.discoveryQueue.enqueue(discovery);
        });
        ssdp.on('DeviceUpdate', (discovery: Discovery): void => {
            void this.update(discovery);
        });
        ssdp.on('DeviceUnavailable', (discovery: Discovery): void => {
            void this.remove(discovery);
        });
    }

    async discover(discovery: Discovery): Promise<void> {
        await processDiscovery(this, discovery);
    }

    async update(discovery: Discovery): Promise<void> {
        try {
            await this.remove(discovery);
            await this.discover(discovery);
        } catch (err) {
            this.log.error(`Error processing ${discovery.usn}: ${err}`);
        }
    }

    async remove(discovery: Discovery): Promise<void> {
        try {
            await unprocess(this, discovery.usn);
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
        await Promise.all(Array.from(this.devices.keys()).map(usn => unprocess(this, usn)));
    }
}

function kvToObject(arr: [string, object][]): object {
    return arr.reduce((memo: object, val: [string, object]) => {
        memo[val[0]] = val[1];
        return memo;
    }, {});
}

function extractProperties(message: Message): object {
    const properties = message.body;

    if ('e:propertyset' in properties) {
        const propertySet = properties['e:propertyset'] as object;
        if ('e:property' in propertySet) {
            const property = propertySet['e:property'];

            if (Array.isArray(property)) {
                return kvToObject(property.flatMap(obj => Object.entries(obj as object) as [string, object][]));
            }

            return kvToObject(Object.entries(property as [string, object][]));
        }
    }

    return properties;
}

function publishObject(manager: DeviceManager, device: Device, body: object, ...sub: string[]): void {
    const msg = JSON.stringify({
        host: device.host,
        name: device.description.friendlyName,
        model: device.description.modelName,
        ...body
    });
    manager.mqtt.publish([manager.mqttPrefix, device.description.UDN, ...sub].join('/'), msg);
}

function announceMessageFor(manager: DeviceManager, usn: string, sid: string): (message: Message) => void {
    const device = manager.getDevice(usn);
    return (message: Message) => {
        const service = device.subscriptions.get(sid);
        publishObject(manager, device, extractProperties(message), service.serviceId);
    };
}

function announceDiscovery(manager: DeviceManager, device: Device): void {
    publishObject(manager, device, {
        available: true
    });
}

function announceByeBye(manager: DeviceManager, device: Device): void {
    publishObject(manager, device, {
        available: false
    });
}

async function subscribe(manager: DeviceManager, path: string, usn: string): Promise<SubscriptionEntry> {
    const eventUrl = new URL(path);
    const sub = new Subscription(eventUrl.hostname, +eventUrl.port, eventUrl.pathname, 600);
    const deviceDescription = manager.getDevice(usn).description;

    return new Promise<SubscriptionEntry>((resolve, reject) => {
        sub.once('error', (err: Error) => reject(err));
        sub.once('subscribed', ({ sid }: SubscribedEvent) => {
            if (!sid) {
                reject(new Error(`Received no sid for subscription to ${path}`));
                return;
            }

            const subEntry = { subscriptionId: sid, subscription: sub };

            sub.on('message', announceMessageFor(manager, usn, sid));
            sub.once('error:resubscribe', (e: SubscribedEvent) => {
                manager.log.error(`Failed to resubscribe: ${deviceDescription.friendlyName} ${e.error}`);
                void unsubscribe(manager, subEntry)
                    .catch((err) => manager.log.error(err))
                    .then(() => subscribe(manager, path, usn))
                    .then((replacement) => {
                        const device = manager.getDevice(usn);
                        if (device) {
                            device.subscriptions.set(replacement.subscriptionId, replacement);
                        }
                    })
                    .catch((err) => manager.log.error(`Failed to resubscribe ${path}: ${err}`));
            });
            resolve(subEntry);
        });
    });
}

async function subscribeAll(manager: DeviceManager, usn: string, services: Service[]): Promise<void> {
    for (const service of services) {
        manager.log.info(`Subscribing ${usn} (${service.serviceId})`);
        try {
            const entry = await subscribe(manager, service.path, usn);
            const device = manager.getDevice(usn);
            if (device) {
                device.subscriptions.set(entry.subscriptionId, { serviceId: service.serviceId, ...entry });
            }
        } catch (err) {
            manager.log.error(`Failed to setup subscription to ${service.path}: ${err}`);
            throw err;
        }
    }
}

async function unsubscribe(manager: DeviceManager, subscription: SubscriptionEntry): Promise<void> {
    await new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
            if (!settled) {
                settled = true;
                resolve();
            }
        };
        subscription.subscription.once('unsubscribed', finish);
        subscription.subscription.once('error:unsubscribe', (err) => {
            if (err) {
                manager.log.error(err);
            } else {
                manager.log.error(`Unknown error unsubscribing ${subscription.serviceId}`);
            }
            finish();
        });
        subscription.subscription.unsubscribe();
    });
}

async function unsubscribeAll(manager: DeviceManager, usn: string): Promise<void> {
    const device = manager.getDevice(usn);
    if (!device) {
        return;
    }
    announceByeBye(manager, device);
    manager.deleteDevice(usn);
    manager.markUnprocessed(device.location);
    await Promise.all(Array.from(device.subscriptions.keys()).map(async (sid) => {
        const subscription = device.subscriptions.get(sid);
        manager.log.info(`Unsubscribing ${sid} (${subscription.serviceId})`);
        await unsubscribe(manager, subscription);
    }));
}

function findServices(device: DeviceDescriptorRootDevice, location: string): Service[] {
    const services: Service[] = [];
    const addService = (service: DeviceDescriptorService): void => {
        if (service.eventSubURL) {
            const path = url.resolve(location, service.eventSubURL);
            const serviceId = service.serviceId;
            services.push({ serviceId, path });
        }
    }
    if (device.serviceList && device.serviceList.service) {
        if (Array.isArray(device.serviceList.service)) {
            for (const service of device.serviceList.service) {
                addService(service);
            }
        } else {
            addService(device.serviceList.service);
        }
    }
    return services;
}

async function unprocess(manager: DeviceManager, usn: string): Promise<void> {
    if (manager.getDevice(usn)) {
        await unsubscribeAll(manager, usn);
        manager.log.info(`Removing ${usn} from devices`);
    }
}

async function downloadDescriptor(descriptorUrl: URL): Promise<DeviceDescriptor> {
    const request = {
        hostname: descriptorUrl.hostname,
        port: descriptorUrl.port,
        path: descriptorUrl.pathname,
        headers: {
            'User-Agent': 'UPNP-MQTT'
        }
    };

    return new Promise<DeviceDescriptor>((resolve, reject) => {
        http.get(request, (response) => {
            const handleResponse = parseXmlResponse<DeviceDescriptor>((err, data) => {
                if (err) {
                    reject(err);
                } else if (data) {
                    resolve(data);
                } else {
                    reject(new Error('Failed to download description: returned no data'));
                }
            });
            handleResponse(response);
        }).on('error', reject);
    });
}

async function processDiscovery(manager: DeviceManager, discovery: Discovery): Promise<void> {
    if (manager.isProcessed(discovery.location)) {
        return;
    }

    manager.markProcessed(discovery.location);
    const descriptorUrl = new URL(discovery.location);

    try {
        const descriptor = await downloadDescriptor(descriptorUrl);
        if (!descriptor.root) {
            throw new Error(`Failed to parse description of ${discovery.server} at ${discovery.location}`);
        }

        const device: Device = {
            host: descriptorUrl.host,
            location: discovery.location,
            description: descriptor.root.device,
            subscriptions: new Map()
        };
        manager.setDevice(discovery.usn, device);
        announceDiscovery(manager, device);
        await subscribeAll(manager, discovery.usn, findServices(device.description, discovery.location));
    } catch (err) {
        manager.markUnprocessed(discovery.location);
        manager.log.error(`${discovery.server}@${discovery.location} [${discovery.usn}]: ${err}`);
        throw err;
    }
}

