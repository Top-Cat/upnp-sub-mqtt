import http from 'http';
import events from 'events';
import portfinder from 'portfinder';
import parseXmlResponse from '../helpers/xml';

const httpServerEmitter = new events();
httpServerEmitter.setMaxListeners(100);

let httpServerStarting = false;
let httpServerStarted = false;
let httpServerPort: number;
let httpSubscriptionResponseServer: http.Server<typeof http.IncomingMessage, typeof http.ServerResponse>;

const subscriptions = new Map<string, Subscription>();

export async function closeSubscriptionServer(): Promise<void> {
    if (!httpSubscriptionResponseServer) {
        return;
    }

    await new Promise<void>((resolve, reject) => {
        httpSubscriptionResponseServer.close((err) => {
            if (err) {
                reject(err);
            } else {
                resolve();
            }
        });
    });
}

const ensureHttpServer = (callback: () => void): void => {
    if (httpServerStarting) {
        httpServerEmitter.once('started', callback)
    } else {
        httpServerStarting = true;
        portfinder.getPort(function (_: Error, availablePort: number) {
            httpSubscriptionResponseServer = http.createServer();
            httpServerPort = availablePort;
            httpSubscriptionResponseServer.listen(httpServerPort, () => {
                httpServerStarted = true;
                httpServerEmitter.emit('started');
                httpServerStarting = false;
                httpSubscriptionResponseServer.on('request', (req, res) => {
                    const sid = req.headers.sid as string;
                    const handle = parseXmlResponse<object>((_, data) => {
                        const emitter = subscriptions.get(sid);
                        if (emitter) {
                            const message: Message = { sid: sid, body: data };
                            emitter.emit('message', message);
                        }
                    });
                    handle(req, res);
                });
                callback()
            });
        });
    }
};

export interface Message {
    sid: string;
    body: object;
}

export interface SubscribedEvent {
    sid: string;
    error?: Error;
}

export default class Subscription extends events.EventEmitter {
    host: string;
    port: number;
    eventSub: string;
    localIp: string;
    sid: string;
    resubscribeTimeout: NodeJS.Timeout;
    timeoutSeconds: number;

    constructor(
        host: string,
        port: number,
        eventSub: string,
        localIp: string,
        requestedTimeoutSeconds: number
    ) {
        super();

        this.host = host;
        this.port = port;
        this.eventSub = eventSub;
        this.localIp = localIp;
        this.timeoutSeconds = requestedTimeoutSeconds || 1800;

        if (!httpServerStarted) {
            ensureHttpServer(() => this.init())
        } else {
            this.init()
        }
    }

    private emitEvent(type: string, data: SubscribedEvent): void {
        this.emit(type, data);
    }

    resubscribe(): void {
        if (this.sid) {
            http.request({
                host: this.host,
                port: this.port,
                path: this.eventSub,
                method: 'SUBSCRIBE',
                agent: false,
                headers: {
                    'SID': this.sid,
                    'TIMEOUT': 'Second-' + this.timeoutSeconds
                }
            }, (res) => {
                res.resume();
                this.emitEvent('resubscribed', { sid: this.sid });
                this.resubscribeTimeout = setTimeout(() => this.resubscribe(), (this.timeoutSeconds - 1) * 1000)
            }).on('error', (e) => {
                this.emitEvent('error:resubscribe', { sid: this.sid, error: e });
            }).end();
        }
    }

    unsubscribe(): void {
        clearTimeout(this.resubscribeTimeout);
        if (this.sid) {
            http.request({
                host: this.host,
                port: this.port,
                path: this.eventSub,
                method: 'UNSUBSCRIBE',
                agent: false,
                headers: {
                    'SID': this.sid
                }
            }, (res) => {
                res.resume();
                this.emitEvent('unsubscribed', { sid: this.sid });
            }).on('error', (e) => {
                this.emitEvent('error:unsubscribe', { sid: this.sid, error: e });
            }).setTimeout(3000, () => this.emitEvent('unsubscribed', { sid: this.sid })).end();
        } else {
            this.emitEvent('error:unsubscribe', { sid: this.sid, error: new Error('No SID for subscription') });
        }
        subscriptions.delete(this.sid);
    }

    init(): void {
        http.request({
            host: this.host,
            port: this.port,
            path: this.eventSub,
            method: 'SUBSCRIBE',
            agent: false,
            headers: {
                'CALLBACK': '<http://' + this.localIp + ':' + httpServerPort + '>',
                'NT': 'upnp:event',
                'TIMEOUT': 'Second-' + this.timeoutSeconds
            }
        }, (res) => {
            res.resume();
            this.emitEvent('subscribed', { sid: res.headers.sid as string });
            this.sid = res.headers.sid as string;
            if (res.headers.timeout) {
                const subscriptionTimeout = (res.headers.timeout as string).match(/\d+/);
                if (subscriptionTimeout) {
                    this.timeoutSeconds = +subscriptionTimeout[0];
                }
            }
            this.resubscribeTimeout = setTimeout(() => this.resubscribe(), (this.timeoutSeconds - 1) * 1000);
            subscriptions.set(this.sid, this);
        }).on('error', (e) => {
            this.emitEvent('error', { sid: this.sid, error: e });
            subscriptions.delete(this.sid);
        }).end();
    }
}
