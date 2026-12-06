# Panel generation (opentype.js, Inter) and SVG to PNG rendering (rsvg-convert); also runs tools/send.mjs.
FROM node:24-alpine
RUN apk add --no-cache rsvg-convert font-dejavu && mkdir -p /opt/panel && cd /opt/panel \
    && npm init -y >/dev/null && npm install --silent opentype.js@1 @fontsource/inter@5
WORKDIR /opt/panel
