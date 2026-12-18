# 服务端

[English](README.md)

在服务器上跑一个受限的 DSH（服务器模式，每个访客一个会话，只有页面工具）和它前面的代理，一起启动。环境变量见 `start.mjs`、`proxy.mjs` 开头和变量旁的注释；自己部署 AmphionLive 模型服务、让扩展连上它，见 [docs/SELF-HOSTING.md](../../docs/SELF-HOSTING.zh-CN.md)。

```bash
mkdir runtime && cp runtime-package.json runtime/package.json && (cd runtime && npm install --omit=dev --legacy-peer-deps)
node start.mjs --new-code https://域名/xiaoan          # 生成访问码和连接链接
XIAOAN_ACCESS_CODES=… MODEL_BASE_URL=… MODEL=… MODEL_API_KEY=… node start.mjs --port 8790
```

## 不用 Docker 的目录布局

```
app/package.json          {"type":"module"}
app/runtime/              runtime-package.json 改名 package.json，npm install
app/plugin/index.js       packages/dsh-plugin/dist/index.js
app/server/               start.mjs、model-relay.mjs、proxy.mjs、sso.mjs（都在 packages/server），以及指向 ../runtime、../plugin 的符号链接
app/node_modules          指向 runtime/node_modules 的符号链接
```

用专门的系统用户跑 `node server/start.mjs`；密钥放只有 root 可读的 0600 环境变量文件。
