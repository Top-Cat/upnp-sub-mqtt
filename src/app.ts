import mqtt from 'mqtt';

import { program } from 'commander';

import { createLogger, transports, format } from 'winston';
const { combine, timestamp, label, printf } = format;

import pjdata from '../package.json';
import { processQueue, unsubscribeAllDevices } from './devices';
import { ssdp } from './ssdp';

const myFormat = printf(({ level, message, label, timestamp }) => {
    return `${timestamp as string} [${label as string}] ${level}: ${message as string}`;
});

export const log = createLogger({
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
}

program
    .version(pjdata.version)
    .option('-u, --url <url>', 'Set the URI of the broker [mqtt://localhost]')
    .option('-p, --prefix <prefix>', 'Set the MQTT prefix [prefix/{device}/{endpoint}]')
    .option('-U, --user <user>', 'Set the MQTT user')
    .parse(process.argv);

    function handleException(e: Error): void {
    log.error(e.stack);
    unsubscribeAllDevices();
}

process.title = 'upnp-sub-mqtt';

process.stdin.resume(); // so the program will not close instantly

process.on('exit', unsubscribeAllDevices);
process.on('SIGINT', unsubscribeAllDevices);
process.on('uncaughtException', handleException);

const options = program.opts<Options>();
export const mqttPrefix = options.prefix || process.env.MQTT_PREFIX || 'upnp';
export const client = mqtt.connect(
    options.url || process.env.MQTT_HOST || 'mqtt://localhost',
    {
        username: options.user || process.env.MQTT_USER || '',
        password: process.env.MQTT_PASS || ''
    }
);
log.info(`Connecting: ${client.options.host}`);

client.on('connect', (connack) => {
    log.info('Connected');
    if (!connack.sessionPresent) {
        setTimeout(processQueue, 1000);
        ssdp.mSearch();
    }
});

client.on('error', (err) => {
    log.error(`MQTT Client Error: ${err}`);
})
