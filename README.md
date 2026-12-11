![Docker Image](https://github.com/Top-Cat/upnp-sub-mqtt/actions/workflows/docker.yml/badge.svg)

# upnp-sub-mqtt

Scans for Upnp devices, subscribes to any events and publishes the events to an MQTT broker

## Docker

```
docker run --net=host -e MQTT_HOST=<MQTT_HOST> ghcr.io/top-cat/upnp-sub-mqtt:4.2.0
```

* MQTT_HOST - Defaults to `mqtt://localhost`, set to your mqtt broker. 
* MQTT_USER - Set to your mqtt username. 
* MQTT_PASS - Set to your mqtt password.
* MQTT_PREFIX - Defaults to `upnp`

### Development

The application source is written in TypeScript under `src/`.

```
npm install
npm start
```

### Options

* `-v` Version
* `-u` `--url` URL of broker, defaults to `mqtt://localhost`
* `-U` `--user` MQTT login username
* `-p` `--prefix` MQTT prefix, defaults to `upnp`
* `-i` `--interval` Repeat SSDP discovery every N seconds; defaults to `0` (disabled). An initial search runs at startup.

## Message Output

Upnp events will be published to `${predix}/${usn}/${serviceId}`.
