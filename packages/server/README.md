# Server

[中文](README.zh-CN.md)

Runs a restricted DSH on a server (server mode: one session per visitor, page tools only) together with the proxy in front of it, started as one. Environment variables are described at the top of `start.mjs` and `proxy.mjs` and next to each variable. To deploy the AmphionLive model service yourself and connect the extension to it, see [docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.md).

```bash
mkdir runtime && cp runtime-package.json runtime/package.json && (cd runtime && npm install --omit=dev --legacy-peer-deps)
node start.mjs --new-code https://your-domain/xiaoan   # creates an access code and connection link
XIAOAN_ACCESS_CODES=… MODEL_BASE_URL=… MODEL=… MODEL_API_KEY=… node start.mjs --port 8790
```

## Layout without Docker

```
app/package.json          {"type":"module"}
app/runtime/              runtime-package.json renamed to package.json, then npm install
app/plugin/index.js       packages/dsh-plugin/dist/index.js
app/server/               start.mjs, model-relay.mjs, proxy.mjs, sso.mjs (all in packages/server), plus symlinks to ../runtime and ../plugin
app/node_modules          symlink to runtime/node_modules
```

Run `node server/start.mjs` as a dedicated system user; keep keys in a 0600 environment file readable only by root.
