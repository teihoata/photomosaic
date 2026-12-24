# Web app and shared-album proxy in one small container. No npm packages.
# Build from the repository root: docker build -f server/Dockerfile -t mosaic .
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8787 STATIC_DIR=/app/web
COPY server/package.json ./server/
COPY server/src ./server/src
COPY web ./web
# The gift links share modules with the web app, which are ES modules too.
COPY server/package.json ./package.json
# Only used with GIFT_LINKS=on: mount a volume here.
RUN mkdir -p /data/gifts && chown node:node /data/gifts
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=4s CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "server/src/node.js"]
