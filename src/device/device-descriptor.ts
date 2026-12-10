import http from 'http';
import parseXmlResponse from '../helpers/xml';

interface DeviceDescriptor {
    root?: DeviceDescriptorRoot;
}

export class InvalidDeviceDescriptorError extends Error {}

interface DeviceDescriptorRoot {
    device?: DeviceDescriptorRootDevice;
    specVersion?: DeviceDescriptorRootSpec;
}

interface DeviceDescriptorRootSpec {
    major: number;
    minor: number;
}

export interface DeviceDescriptorRootDevice {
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

export interface DeviceEventService {
    serviceId: string;
    path: string;
}

export async function downloadDescriptor(descriptorUrl: URL): Promise<DeviceDescriptor> {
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
                    reject(new InvalidDeviceDescriptorError(
                        `Invalid device descriptor at ${descriptorUrl.href}: ${err.message}`
                    ));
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

export function findServices(device: DeviceDescriptorRootDevice, location: string): DeviceEventService[] {
    const services: DeviceEventService[] = [];
    const addService = (service: DeviceDescriptorService): void => {
        if (service.eventSubURL) {
            services.push({
                serviceId: service.serviceId,
                path: new URL(service.eventSubURL, location).href
            });
        }
    };

    if (device.serviceList?.service) {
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
