import mqtt from 'mqtt';

import { program } from 'commander';

import { createLogger, transports, format } from 'winston';
const { combine, timestamp, label, printf } = format;

import pjdata from '../package.json';
import { DeviceManager } from './device/devices';
import { ssdp } from './discovery/ssdp';
import { closeSubscriptionServer } from './device/subscription';
import SubscriptionManager from './device/subscription-manager';

const myFormat = printf(({ level, message, label, timestamp }) => {
    return `${timestamp as string} [${label as string}] ${level}: ${message as string}`;
});

export const log = createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: combine(
        label({ label: 'upnp-sub-mqtt' }),
        timestamp(),
        myFormat
    ),
    transports: [
        new transports.Console()
    ]
});

interface Options {
  url: string;
  prefix: string;
  user: string;
  interval: number;
}

program
    .version(pjdata.version)
    .option('-u, --url <url>', 'Set the URI of the broker [mqtt://localhost]')
    .option('-p, --prefix <prefix>', 'Set the MQTT prefix [prefix/{device}/{endpoint}]')
    .option('-U, --user <user>', 'Set the MQTT user')
    .option('-i, --interval <time>', 'Set the discovery interval')
    .parse(process.argv);

function handleException(e: Error): void {
    log.error(e.stack);
    void shutdown().finally(() => {
        process.exitCode = 1;
    });
}

process.title = 'upnp-sub-mqtt';

const options = program.opts<Options>();
export const mqttPrefix = options.prefix || process.env.MQTT_PREFIX || 'upnp';
export const client = mqtt.connect(
    options.url || process.env.MQTT_HOST || 'mqtt://localhost',
    {
        username: options.user || process.env.MQTT_USER || '',
        password: process.env.MQTT_PASS || ''
    }
);
const discoveryInterval = options.interval || -1;
const subscriptionManager = new SubscriptionManager(log);
const deviceManager = new DeviceManager(client, mqttPrefix, log, subscriptionManager);

let shutdownStarted = false;

async function shutdown(): Promise<void> {
    if (!shutdownStarted) {
        shutdownStarted = true;
        await deviceManager.shutdown();
        await new Promise<void>((resolve) => ssdp.close(resolve));
        await closeSubscriptionServer();
        await new Promise<void>((resolve) => {
            client.end(false, {}, () => resolve());
        });
    }
}

process.on('SIGINT', () => {
    void shutdown().finally(() => {
        process.exitCode = 0;
    });
});
process.on('SIGTERM', () => {
    void shutdown().finally(() => {
        process.exitCode = 0;
    });
});
process.on('uncaughtException', handleException);

log.info(`Connecting: ${client.options.host}`);

client.on('connect', (connack) => {
    log.info('Connected');
    if (!connack.sessionPresent) {
        setTimeout(() => deviceManager.startDiscoveryQueue(), 1000);
        ssdp.mSearch();
    }
});

client.on('error', (err) => {
    log.error(`MQTT Client Error: ${err}`);
})
