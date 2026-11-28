import http from 'http';
import url from 'url';
import async from 'async';
import Subscription, { Message, SubscribedEvent } from './subscription';
import { client, log, mqttPrefix } from './app';
import parseXmlResponse from './xml';
import { ssdp } from './ssdp';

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

interface Discovery {
    location: string;
    server: string;
    usn: string;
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

const devices = new Map<string, Device>();
const processed = new Set<string>();
const subscriptionQueue: Discovery[] = [];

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

function publishObject(device: Device, body: object, ...sub: string[]): void {
    const msg = JSON.stringify({
        host: device.host,
        name: device.description.friendlyName,
        model: device.description.modelName,
        ...body
    });
    client.publish([mqttPrefix, device.description.UDN, ...sub].join('/'), msg);
}

function announceMessageFor(usn: string, sid: string): (message: Message) => void {
    const device = devices.get(usn);
    return (message: Message) => {
        const service = device.subscriptions.get(sid);
        publishObject(device, extractProperties(message), service.serviceId);
    };
}

function announceDiscovery(device: Device): void {
    publishObject(device, {
        available: true
    });
}

function announceByeBye(device: Device): void {
    publishObject(device, {
        available: false
    });
}

function subscribe(path: string, usn: string, callback: (err: Error, data?: SubscriptionEntry) => void): void {
    const eventUrl = new URL(path);
    const sub = new Subscription(eventUrl.hostname, +eventUrl.port, eventUrl.pathname, 600);
    const deviceDescription = devices.get(usn).description;
    sub.on('error', callback);
    sub.on('subscribed', ({ sid }: SubscribedEvent) => {
        if (!sid) {
            callback(new Error(`Received no sid for subscription to ${path}`));
        } else {
            const subEntry = { subscriptionId: sid, subscription: sub };

            sub.on('message', announceMessageFor(usn, sid));
            sub.once('error:resubscribe', (e: SubscribedEvent) => {
                log.error(`Failed to resubscribe: ${deviceDescription.friendlyName} ${e.error}`);
                unsubscribe(subEntry, () => subscribe(path, usn, callback));
            });
            callback(null, subEntry);
        }
    });
}

function subscribeAll(usn: string, services: Service[], callback: () => void): void {
    async.eachSeries(services, (service, iterCallback) => {
        log.info(`Subscribing ${usn} (${service.serviceId})`);
        subscribe(service.path, usn, (err, data) => {
            if (err) {
                log.error(`Failed to setup subscription to ${service.path}`);
                iterCallback(err);
            } else {
                devices.get(usn).subscriptions.set(data.subscriptionId, { serviceId: service.serviceId, ...data });
                iterCallback();
            }
        });
    }, callback);
}

function unsubscribe(subscription: SubscriptionEntry, iterCallback: () => void): void {
    let callbackInvoked = false;
    subscription.subscription.on('unsubscribed', () => {
        if (!callbackInvoked) {
            callbackInvoked = true;
            iterCallback();
        }
    });
    subscription.subscription.on('error:unsubscribe', (err) => {
        if (!callbackInvoked) {
            callbackInvoked = true;
            if (err) {
                log.error(err);
            } else {
                log.error(`Unknown error unsubscribing ${subscription.serviceId}`);
            }
            iterCallback();
        }
    });
    subscription.subscription.unsubscribe();
}

function unsubscribeAll(usn: string, callback: (err?: Error) => void): void {
    const device = devices.get(usn);
    announceByeBye(device);
    devices.delete(usn);
    processed.delete(device.location);
    async.each(Array.from(device.subscriptions.keys()), (sid, iterCallback) => {
        const subscription = device.subscriptions.get(sid);
        log.info(`Unsubscribing ${sid} (${subscription.serviceId})`);
        unsubscribe(subscription, iterCallback);
    }, callback);
}

function unsubscribeAllSync(usn: string): void {
    const device = devices.get(usn);
    for (const sid of device.subscriptions.keys()) {
        const subscription = device.subscriptions.get(sid);
        log.info(`Unsubscribing ${sid} (${subscription.serviceId})`);
        subscription.subscription.unsubscribe();
    }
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

function unprocess(usn: string, callback: (err?: Error) => void): void {
    if (devices.has(usn)) {
        unsubscribeAll(usn, (err) => {
            if (err) {
                callback(err);
            } else {
                log.info(`Removing ${usn} from devices`);
                callback();
            }
        });
    } else {
        callback();
    }
}

function processDiscovery(discovery: Discovery, callback: (err?: Error) => void): void {
    if (!processed.has(discovery.location)) {
        processed.add(discovery.location);
        const descriptorUrl = new URL(discovery.location);
        const request = {
            hostname:descriptorUrl.hostname,
            port: descriptorUrl.port,
            path: descriptorUrl.pathname,
            headers: {
                'User-Agent': 'UPNP-MQTT'
            },
        };
        http.get(request, parseXmlResponse<DeviceDescriptor>((err, data) => {
            if (err) {
                log.error(`${discovery.server}@${discovery.location} [${discovery.usn}]: ${err}`);
                processed.delete(discovery.location);
                callback(err);
            } else if (data) {
                if (data.root) {
                    devices.set(discovery.usn, { host: descriptorUrl.host, location: discovery.location, description: data.root.device, subscriptions: new Map() });
                    announceDiscovery(devices.get(discovery.usn));
                    const services = findServices(devices.get(discovery.usn).description, discovery.location);
                    subscribeAll(discovery.usn, services, callback);
                } else {
                    log.error(new Error(`Failed to parse description of ${discovery.server} at ${discovery.location}`));
                    callback();
                }
            } else {
                log.error(new Error(`Failed to download description of ${discovery.server}: returned no data`));
                callback();
            }
        })).on('error', (err) => {
            log.error(`${discovery.server}@${discovery.location} [${discovery.usn}]: ${err}`);
            processed.delete(discovery.location);
            callback(err);
        });
    } else {
        callback();
    }
}

export function processQueue(): void {
    const discoveredDevice = subscriptionQueue.shift();
    if (discoveredDevice) {
        processDiscovery(discoveredDevice, (err) => {
            if (err) {
                log.error(err);
                log.warn('Rolling back subscriptions');
                unprocess(discoveredDevice.usn, () => {
                    setTimeout(() => subscriptionQueue.push(discoveredDevice), 60000);
                    processQueue();
                });
            } else {
                processQueue();
            }
        });
    } else {
        setTimeout(processQueue, 1000);
    }
}

export function unsubscribeAllDevices(): void {
    for(const usn of devices.keys()) {
        unsubscribeAllSync(usn);
    }
    process.exit();
}

ssdp.on('DeviceFound', (discovery: Discovery) => {
    subscriptionQueue.push(discovery)
});
ssdp.on('DeviceAvailable', (discovery: Discovery) => {
    subscriptionQueue.push(discovery)
});
ssdp.on('DeviceUpdate', (discovery: Discovery) => {
    unprocess(discovery.usn, (err) => {
        if (err) {
            log.error(`Error unprocessing after device update ${discovery.usn}: ${err}`)
        }
    });
    processDiscovery(discovery, (err) => {
        if (err) {
            log.error(`Error processing ${discovery.usn}: ${err}`)
        }
    });
});
ssdp.on('DeviceUnavailable', (discovery: Discovery) => {
    unprocess(discovery.usn, (err) => {
        if (err) {
            log.error(`Error unprocessing after device unavailable: ${discovery.usn}: ${err}`)
        }
    });
});