import winston from 'winston';
import Subscription, { Message, SubscribedEvent } from './subscription';

export interface SubscriptionEntry {
    subscriptionId: string;
    serviceId?: string;
    subscription: Subscription;
}

export interface SubscriptionService {
    serviceId: string;
    path: string;
}

export default class SubscriptionManager {
    constructor(
        private readonly log: winston.Logger
    ) {}

    async subscribe(
        path: string,
        deviceName: string,
        localIp: string,
        onMessage: (message: Message) => void,
        onReplacement?: (entry: SubscriptionEntry) => void
    ): Promise<SubscriptionEntry> {
        const eventUrl = new URL(path);
        const subscription = new Subscription(
            eventUrl.hostname,
            +eventUrl.port,
            eventUrl.pathname,
            localIp,
            600
        );

        const entry = await new Promise<SubscriptionEntry>((resolve, reject) => {
            subscription.once('error', (event: SubscribedEvent | Error) => {
                const error = event instanceof Error ? event : event.error;
                reject(error ?? new Error(`Subscription failed for ${path}`));
            });
            subscription.once('subscribed', ({ sid }: SubscribedEvent) => {
                if (!sid) {
                    reject(new Error(`Received no sid for subscription to ${path}`));
                    return;
                }

                resolve({
                    subscriptionId: sid,
                    subscription
                });
            });
        });

        subscription.on('message', onMessage);
        subscription.once('error:resubscribe', (event: SubscribedEvent) => {
            this.log.error(
                `Failed to resubscribe ${deviceName} (${entry.subscriptionId}) at ${path}: ${event.error ?? 'unknown error'}`
            );
            void this.unsubscribe(entry)
                .catch((err) => this.log.error(err))
                .then(() => this.subscribe(path, deviceName, localIp, onMessage, onReplacement))
                .then((replacement) => {
                    this.log.info(
                        `Replacement subscription for ${deviceName} at ${path}: ${entry.subscriptionId} -> ${replacement.subscriptionId}`
                    );
                    onReplacement?.(replacement);
                })
                .catch((err) => this.log.error(`Failed to resubscribe ${path}: ${err}`));
        });

        return entry;
    }

    async subscribeAll(
        usn: string,
        localIp: string,
        services: SubscriptionService[],
        onMessage: (serviceId: string, message: Message) => void,
        onReplacement?: (serviceId: string, entry: SubscriptionEntry) => void
    ): Promise<Map<string, SubscriptionEntry>> {
        const entries = new Map<string, SubscriptionEntry>();

        for (const service of services) {
            this.log.info(`Subscribing ${usn} (${service.serviceId}) at ${service.path}`);
            try {
                const entry = await this.subscribe(
                    service.path,
                    usn,
                    localIp,
                    (message) => onMessage(service.serviceId, message),
                    (replacement) => onReplacement?.(service.serviceId, replacement)
                );
                entries.set(entry.subscriptionId, {
                    serviceId: service.serviceId,
                    ...entry
                });
            } catch (err) {
                this.log.error(`Failed to setup subscription to ${service.path}: ${err}`);
                throw err;
            }
        }

        return entries;
    }

    async unsubscribe(entry: SubscriptionEntry): Promise<void> {
        await new Promise<void>((resolve) => {
            let settled = false;
            const finish = (): void => {
                if (!settled) {
                    settled = true;
                    resolve();
                }
            };
            entry.subscription.once('unsubscribed', finish);
            entry.subscription.once('error:unsubscribe', (event: SubscribedEvent | Error) => {
                const error = event instanceof Error ? event : event.error;
                if (error) {
                    this.log.error(
                        `Failed to unsubscribe ${entry.subscriptionId} at ${entry.subscription.host}:${entry.subscription.port}${entry.subscription.eventSub}: ${error}`
                    );
                } else {
                    this.log.error(`Unknown error unsubscribing ${entry.serviceId}`);
                }
                finish();
            });
            entry.subscription.unsubscribe();
        });
    }

    async unsubscribeAll(entries: Iterable<SubscriptionEntry>): Promise<void> {
        await Promise.all(Array.from(entries).map(async (entry) => {
            this.log.info(
                `Unsubscribing ${entry.subscriptionId} (${entry.serviceId}) at ${entry.subscription.host}:${entry.subscription.port}${entry.subscription.eventSub}`
            );
            await this.unsubscribe(entry);
        }));
    }
}
