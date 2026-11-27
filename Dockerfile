FROM node:22-slim

ENV MQTT_HOST=mqtt://localhost

WORKDIR /usr/src/app

COPY . /usr/src/app

RUN npm install --quiet && npm run build && npm prune --production --quiet

ENTRYPOINT [ "node", "./dist/app.js" ]
