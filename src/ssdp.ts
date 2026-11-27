import dgram from 'dgram';
import events from 'events';
import _ from 'underscore';
import ip from 'ip';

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

function messageLines(msg: NonSharedBuffer) {
    return msg.toString('ascii').split('\r\n');
}

function toKeyPair(header: string): Record<string, string> | null {
    let result: Record<string, string> | null = null;
    const splitCharIndex = header.indexOf(':');
    if (splitCharIndex > 0) {
        result = {};
        result[header.slice(0,splitCharIndex).toLowerCase().trim()] = header.slice(splitCharIndex + 1).trim();
    }
    return result;
}

function mSearchResponseParser(msg: NonSharedBuffer): UpnpDevice {
    const headers = messageLines(msg);
    if (headers[0] === 'HTTP/1.1 200 OK') {
        return _.chain(headers)
            .map(toKeyPair)
            .compact()
            .reduce<Record<string, string>>((headers, header) => ({ ...headers, ...header }), {})
            .pick(UPNP_FIELDS)
            .value();
    }
    return {};
}

function notifyResponseParser(msg: NonSharedBuffer): UpnpDevice {
    const headers = messageLines(msg);
    if (headers[0] === 'NOTIFY * HTTP/1.1') {
        return _.chain(headers)
            .map(toKeyPair)
            .compact()
            .reduce<Record<string, string>>((headers, header) => ({ ...headers, ...header }), {})
            .pick(UPNP_FIELDS)
            .value();
    }
    return {};
}

function announceDiscoveredDevice(emitter: Ssdp) {
  return function (msg: NonSharedBuffer) {
    const device = mSearchResponseParser(msg);
    if (device) {
      emitter.emit('DeviceFound', device);
    }
  };
}

function announceDevice(emitter: Ssdp) {
    return function (msg: NonSharedBuffer) {
        const device = notifyResponseParser(msg);
        if (device) {
            emitter.emit(SSDP_NTS_EVENTS[device.nts] as string, device);
            emitter.emit(SSDP_NTS_EVENTS[device.nts] + ':' + device.nt, device);
        }
    };
}

class Ssdp extends events.EventEmitter {
    udpServer: dgram.Socket;

    constructor() {
        super();

        this.udpServer = dgram.createSocket({ type: 'udp4', reuseAddr: true }, announceDevice(this));

        this.udpServer.bind(SSDP_PORT, () => {
            this.udpServer.addMembership(BROADCAST_ADDR, ip.address());
        });
    }

    close(callback: () => void) {
        this.udpServer.close(callback);
    }

    mSearch(st?: string) {
        if (typeof st !== 'string') {
        st = SSDP_ALL;
        }

        const message =
            'M-SEARCH * HTTP/1.1\r\n'+
            'Host:'+BROADCAST_ADDR+':'+SSDP_PORT+'\r\n'+
            'ST:'+st+'\r\n'+
            'Man:"ssdp:discover"\r\n'+
            'MX:2\r\n\r\n';

        const mSearchListener = dgram.createSocket({ type: 'udp4', reuseAddr: true }, announceDiscoveredDevice(this));
        const mSearchRequester = dgram.createSocket({ type: 'udp4', reuseAddr: true });

        mSearchListener.on('listening', function () {
            mSearchRequester.send(new Buffer(message, 'ascii'), 0, message.length, SSDP_PORT, BROADCAST_ADDR, function closeMSearchRequester() {
                mSearchRequester.close();
            });
        });

        mSearchRequester.on('listening', function () {
            mSearchListener.bind(mSearchRequester.address().port);
        });

        // Otherwise it'll bind on 0.0.0.0
        mSearchRequester.bind(undefined, ip.address());

        // MX is set to 2, wait for 1 additional sec. before closing the server
        setTimeout(function(){
            mSearchListener.close();
        }, 3000);
    };
}

export const ssdp = new Ssdp();
