import dgram from 'dgram';
import events from 'events';
import _ from 'underscore';
import { localIps } from '../helpers/ip';

const SSDP_PORT = 1900;
const BROADCAST_ADDR = '239.255.255.250';
// const SSDP_ALIVE = 'ssdp:alive';
// const SSDP_BYEBYE = 'ssdp:byebye';
// const SSDP_UPDATE = 'ssdp:update';
const SSDP_ALL = 'ssdp:all';

const SSDP_NTS_EVENTS = {
    'ssdp:alive': 'DeviceAvailable',
    'ssdp:byebye': 'DeviceUnavailable',
    'ssdp:update': 'DeviceUpdate'
};

const UPNP_FIELDS = ['host', 'server', 'location', 'st', 'usn', 'nts', 'nt', 'bootid.upnp.org', 'configid.upnp.org', 'nextbootid.upnp.org', 'searchport.upnp.org'];

interface UpnpDevice {
    host?: string;
    server?: string;
    location?: string;
    st?: string;
    usn?: string;
    nts?: string;
    nt?: string;
    'bootid.upnp.org'?: string;
    'configid.upnp.org'?: string;
    'nextbootid.upnp.org'?: string;
    'searchport.upnp.org'?: string;
}

class Ssdp extends events.EventEmitter {
    private readonly udpServers: dgram.Socket[] = [];

    constructor() {
        super();

        const addresses = new Set(localIps().map(([, address]) => address));
        for (const localIp of addresses) {
            const udpServer = dgram.createSocket(
                { type: 'udp4', reuseAddr: true },
                this.announceDevice(this, localIp)
            );
            udpServer.bind(SSDP_PORT, localIp, () => {
                udpServer.addMembership(BROADCAST_ADDR, localIp);
            });
            this.udpServers.push(udpServer);
        }
    }

    close(callback: () => void): void {
        let closedServers = 0;
        if (this.udpServers.length === 0) {
            callback();
            return;
        }

        for (const udpServer of this.udpServers) {
            udpServer.close(() => {
                closedServers += 1;
                if (closedServers === this.udpServers.length) {
                    callback();
                }
            });
        }
    }

    mSearch(st?: string): void {
        if (typeof st !== 'string') {
            st = SSDP_ALL;
        }

        const message =
            'M-SEARCH * HTTP/1.1\r\n'+
            'Host:'+BROADCAST_ADDR+':'+SSDP_PORT+'\r\n'+
            'ST:'+st+'\r\n'+
            'Man:"ssdp:discover"\r\n'+
            'MX:2\r\n\r\n';

        const searchSockets = localIps().map(([, localIp]) => {
            const socket = dgram.createSocket(
                { type: 'udp4', reuseAddr: true },
                this.announceDiscoveredDevice(localIp)
            );
            socket.on('listening', () => {
                socket.setMulticastInterface(localIp);
                socket.send(
                    Buffer.from(message, 'ascii'),
                    0,
                    message.length,
                    SSDP_PORT,
                    BROADCAST_ADDR
                );
            });
            return { socket, localIp };
        });

        for (const { socket, localIp } of searchSockets) {
            socket.bind(undefined, localIp);

            // Keep the socket open for unicast search responses.
            setTimeout(() => socket.close(), 3000);
        }
    };

    private messageLines(msg: Buffer): string[] {
        return msg.toString('ascii').split('\r\n');
    }

    private toKeyPair(this: void, header: string): Record<string, string> | null {
        let result: Record<string, string> | null = null;
        const splitCharIndex = header.indexOf(':');
        if (splitCharIndex > 0) {
            result = {};
            result[header.slice(0,splitCharIndex).toLowerCase().trim()] = header.slice(splitCharIndex + 1).trim();
        }
        return result;
    }

    private mSearchResponseParser(msg: Buffer): UpnpDevice {
        const headers = this.messageLines(msg);
        if (headers[0] === 'HTTP/1.1 200 OK') {
            return _.chain(headers)
                .map(this.toKeyPair)
                .compact()
                .reduce<Record<string, string>>((headers, header) => ({ ...headers, ...header }), {})
                .pick(UPNP_FIELDS)
                .value();
        }
        return {};
    }

    private notifyResponseParser(msg: Buffer): UpnpDevice {
        const headers = this.messageLines(msg);
        if (headers[0] === 'NOTIFY * HTTP/1.1') {
            return _.chain(headers)
                .map(this.toKeyPair)
                .compact()
                .reduce<Record<string, string>>((headers, header) => ({ ...headers, ...header }), {})
                .pick(UPNP_FIELDS)
                .value();
        }
        return {};
    }

    private announceDiscoveredDevice(localIp: string): (msg: Buffer) => void {
        return (msg: Buffer): void => {
            const device = this.mSearchResponseParser(msg);
            if (device.location && device.usn) {
                this.emit('DeviceFound', device, localIp);
            }
        };
    }

    private announceDevice(emitter: Ssdp, localIp: string): (msg: Buffer) => void {
        return (msg: Buffer): void => {
            const device = this.notifyResponseParser(msg);
            const event = device.nts in SSDP_NTS_EVENTS && SSDP_NTS_EVENTS[device.nts] as string;
            if (event && device.nt && device.usn) {
                emitter.emit(event, device, localIp);
                emitter.emit(`${event}:${device.nt}`, device, localIp);
            }
        };
    }
}

export const ssdp = new Ssdp();
