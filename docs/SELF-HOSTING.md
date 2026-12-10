# 自己部署服务端

部署后，用户不用装 DSH、不用填密钥：在扩展设置里粘贴一行连接链接 `https://你的域名/xiaoan#访问码` 就能用。

## 它做什么

- **服务端 DSH**：每个用户一个独立的 DSH 会话，断开就结束。只有 6 个页面工具（看清单、读、点、填、打开网址、滚动），命令行、文件、联网都关掉，插件再做一道拦截。所以服务端 DSH 只能操作用户面前的网页，动不了用户的电脑。
- **代理**：模型密钥只在服务器上。DSH 只监听 127.0.0.1，令牌每次启动随机生成；访问码只走 Authorization 头；DSH 的 WebSocket 用一次性票据（60 秒）。
- **声音**：扩展只用 AmphionLive 全双工对话，所以服务端要接一种（见下面「全双工接哪一个」）。

## 先在本机试一遍

不用任何密钥：`scripts/e2e-server.mjs` 在本机起服务端，用一个按脚本回答的模型，扩展在单独的 Chrome 里粘贴连接链接、交代一件事，看服务端 DSH 把面前的表填好、提交前先问。用法见脚本开头。

全双工这条主链路（实时语音 → 模型把要办的事委派给服务端 DSH → DSH 操作面前的网页）用 `scripts/e2e-duplex-server.mjs` 验证：需要 AmphionLive 托管服务一个测试账号的 SK（放在文件里），声音是真的（macOS `say` 当麦克风），服务端 DSH 的模型是脚本。加 `SCENARIO=expense` 跑首版验收的报销单场景。接自建模型服务的两条路用 `scripts/e2e-model-direct.mjs` 验证（AmphionLive 的模拟服务代替模型，不用 GPU）。

## 部署

需要 Node 24、一个 OpenAI 兼容的模型（地址、模型名、Key），以及一个 HTTPS 域名。

```bash
pnpm install && pnpm build:all
docker build -f packages/server/Dockerfile -t amphionlive-browser-server .

# 生成访问码和连接链接（每个用户一个，便于单独吊销）
docker run --rm amphionlive-browser-server --new-code https://你的域名/xiaoan

docker run -d -p 127.0.0.1:8790:8790 \
  -e XIAOAN_ACCESS_CODES='访问码1,访问码2' \
  -e MODEL_BASE_URL='https://…/v1' -e MODEL='模型名' -e MODEL_API_KEY='…' \
  amphionlive-browser-server
```

放在 HTTPS 反向代理后面，把 `/xiaoan/` 转发到 8790（包括 WebSocket 升级），并由反向代理**覆盖**写入 `X-Forwarded-For`。不用 Docker 的话见 [packages/server/README.md](../packages/server/README.md)。

把连接链接发给用户：扩展设置 →「账号与连接」粘贴，或在引导页粘贴。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `XIAOAN_ACCESS_CODES` | 访问码，逗号分隔，每个至少 24 位。删掉某个后重启，就吊销了它 |
| `MODEL_BASE_URL`、`MODEL`、`MODEL_API_KEY` | OpenAI 兼容的模型（必填） |
| `MODEL_FALLBACK_BASE_URL`、`MODEL_FALLBACK`、`MODEL_FALLBACK_API_KEY` | 主模型拒绝（限流、余额不足、连不上）时改用的模型，可选 |
| `XIAOAN_MAX_VISITORS` | 同时在线人数，默认 4，其余的人收到「正忙」 |
| `XIAOAN_HOST` | 监听地址，默认 `127.0.0.1`；容器里是 `0.0.0.0` |
| `LIVECODE_GATEWAY`、`LIVECODE_API_KEYS` | 可选，全双工用 AmphionLive 托管服务：`LIVECODE_GATEWAY=https://live.amphiondev.com`，`LIVECODE_API_KEYS` 是在托管服务「设置 → 账号 → API / SK」申请的 SK，逗号分隔，顺序与访问码一致。**每个访问码一个自己的账号**（托管服务按账号保存「记住」的内容和通话记录）。SK 只在服务端，用户拿不到 |
| `XIAOAN_VOICE_RELAY` | 默认 `1`：全双工的语音连接经服务端转发到托管服务（它只认自己列出的浏览器来源，自己构建的扩展不在其中；服务端连过去不带来源）。托管服务已允许你的扩展来源时可以设 `0` 直连，少一跳 |
| `AMPHIONLIVE_MODEL_URL` | 可选，全双工用自建的 AmphionLive-1.0 模型服务：`ws://127.0.0.1:8765` 这样的地址（模型服务在别的机器上时，用 SSH 隧道把它接到本机）。设了它就不用上面两项：服务端自己发一次性票据（60 秒、只能用一次），语音一律经服务端转发。模型服务要加 `--user-asr` 启动 |
| `XIAOAN_MAX_DUPLEX` | 同时进行的全双工通话上限，默认不限；设了 `AMPHIONLIVE_MODEL_URL` 时默认 1（模型服务一次只接一个通话） |

账号：只用访问码就够。这个版本没有统一登录（SSO）和别的应用交来的登录：`XIAOAN_SSO_*`、`XIAOAN_AW_*` 不要设，设了 `XIAOAN_SSO_TENANT_KEY` 服务端会停下并说明原因。

## 全双工接哪一个

| | AmphionLive 托管服务 | 自建 AmphionLive-1.0 模型服务 |
| --- | --- | --- |
| 要准备什么 | 托管服务的账号和 SK（每个访问码一个） | 一台有 GPU 的机器、模型权重，按 AmphionLive 的 `model_serving/README.md` 启动，加 `--user-asr`（中文加 `--asr-language zh-CN`） |
| 服务端变量 | `LIVECODE_GATEWAY`、`LIVECODE_API_KEYS` | `AMPHIONLIVE_MODEL_URL` |
| 同时几个通话 | 看账号额度 | 一个模型服务一个；要更多就在多张卡或多个端口上起多个 |
| 声音和通话记录 | 发到托管服务，按账号保存，以托管服务的说明为准 | 只在你的机器上；默认存进 `--record-dir`，设为空就不存 |

两种都没有时，用户的扩展不能对话（会提示还缺什么）。服务只认访问码（和账号），网页不能直接调用它。各模式数据去向的完整说明见 [PRIVACY.md](PRIVACY.md)。
