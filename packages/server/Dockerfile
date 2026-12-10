# Build from the repository root after `pnpm build:all`:
#   docker build -f packages/server/Dockerfile -t xiaoan-server .
FROM node:24-bookworm-slim
WORKDIR /opt/xiaoan
COPY packages/server/runtime-package.json runtime/package.json
RUN cd runtime && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund
COPY packages/dsh-plugin/dist/index.js plugin/index.js
COPY packages/server/proxy.mjs packages/server/sso.mjs server/
COPY packages/server/start.mjs server/start.mjs
COPY packages/server/model-relay.mjs server/model-relay.mjs
RUN ln -s /opt/xiaoan/runtime server/runtime && ln -s /opt/xiaoan/plugin server/plugin && ln -s /opt/xiaoan/runtime/node_modules node_modules \
    && printf '{"type":"module"}' > package.json
ENV XIAOAN_HOST=0.0.0.0
USER node
EXPOSE 8790
ENTRYPOINT ["node", "server/start.mjs"]
