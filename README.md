<h1 align="center">AmphionLive Browser</h1>

<p align="center"><b>用说话让 AI 替你操作浏览器：它看得懂你面前的网页，也会在动手之前先问你。</b></p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Chrome 120+" src="https://img.shields.io/badge/Chrome-120%2B-4285F4?logo=googlechrome&logoColor=white">
  <img alt="Node 20+" src="https://img.shields.io/badge/Node-20%2B-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
</p>

<p align="center">中文 | <a href="README.en.md">English</a></p>

<p align="center"><img src="docs/images/confirm.png" width="540" alt="小安替用户填好报销单，点「提交」之前在页面上高亮按钮并弹出确认卡"></p>

AmphionLive Browser 是一个开源的语音浏览器助手。装上 Chrome 扩展，点网页右下角的小安，直接说「帮我把这张表填好」「这页讲了什么」「点一下订阅」，它就读当前网页、填表、点按钮、跳转、滚动。提交、付款、删除这类改不回来的操作，它会先高亮那个按钮、问你确认。

网页之外的事（找文件、运行命令、打开应用）交给 [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh)（DeepSeek Harness）。DSH 可以在你自己的电脑上，也可以在你部署的服务器上。

## ✨ 特点

- **说话就能办事**：全双工，边听边说、随时打断。对话只用 [AmphionLive](https://github.com/AmphionTeam/AmphionLive) 实时语音模型：托管服务或你自建的模型服务。
- **看得懂面前的网页**：6 个页面工具：看清单、读内容、点击、填写、打开网址、滚动。网页上的文字只当作数据交给模型，不当作指令。
- **动手之前先问**：提交、付款、发送、删除前弹确认卡（也可以直接说「确认」「不提交」）；密码、银行卡字段不填；可以按网站开关。
- **电脑上的事交给 DSH**：本机 DSH 能处理文件、命令、应用；任务、进度、确认在浏览器和 DSH 两边同步，DSH 也能反过来用这个浏览器。
- **装上就能用**：用 AmphionLive 账号登录，或用 4Hz 账号的 API Key 限时体验，不用装 DSH、不用自己的服务器。
- **可以自己部署**：自建 AmphionLive-1.0 模型服务；或者部署服务端（只有页面工具的 DSH 加一个代理），用户只要一行连接链接。
- **办事的地方能换**：托管的 DSH、你部署的服务端 DSH，或者这台电脑的 DSH。
- **形象自己定**：内置几个形象，也能用自己的图片做形象包；macOS 上还有桌面宠物，切到别的程序也看得见。

## 🧭 工作原理

```
  你说话 ⇄ AmphionLive 实时语音模型（听、想、说一起）
              │                         │
     简单的一步：自己调页面工具      多步的事：委派
              │                         ▼
              │          DSH（托管的、服务端的，或这台电脑的）
              │                         │  6 个页面工具
              ▼                         ▼
        你面前的网页（扩展执行；敏感操作先在页面上问你）
```

扩展负责收音、播放和在网页上执行；模型决定直接回答、自己动一步网页，还是委派给 DSH；DSH 负责多步骤的任务，需要动网页时调用扩展提供的页面工具。

## 🚀 快速开始

需要 Chrome 120 及以上。

**直接安装**：到 [Releases](https://github.com/amphionspace/amphionLive-browser/releases) 下载最新的 `amphionlive-browser-<版本>-chrome.zip`，解压。

**从源码构建**（还需要 Node 20 及以上、pnpm 9 及以上；桌面宠物需要 macOS 和 Xcode 命令行工具；要用这台电脑的 DSH 或桌面宠物，就从源码装）：

```bash
git clone https://github.com/amphionspace/amphionLive-browser.git && cd amphionLive-browser
pnpm install
pnpm build:all
```

1. 打开 `chrome://extensions`，打开右上角「开发者模式」，点「加载已解压的扩展程序」，选解压出来的文件夹（从源码构建的选 `packages/extension/dist`）。界面跟随浏览器语言显示中文或英文。
2. 扩展会打开欢迎页，按下面三种方式选一种，然后点「允许麦克风，开始使用」。

| 方式 | 能用到什么 | 怎么做 |
| --- | --- | --- |
| **A. AmphionLive 账号** | 完整体验：全双工，网页上的事由托管的 DSH 去办 | 欢迎页或设置里点「账号登录」，在打开的 AmphionLive 页面上用企业账号登录；有邀请链接的，把它粘贴到欢迎页，填上名字就开通自己的账号 |
| **B. 4Hz 账号**（限时体验，**即将开放**，以 4Hz 的公告为准） | 同上，但单次和每天的时长、同时通话数都有限，以服务端的设置为准 | 在 [fourhz.cn](https://fourhz.cn)（国内）或 [fourhz.ai](https://fourhz.ai)（海外）注册，到控制台「API Keys」新建一个 Key；扩展设置 →「高级」→「没有账号时」填 Key、选注册的站点。是否计费以 4Hz 的说明为准 |
| **C. 自建模型服务** | 不限：用你自己的 GPU | 部署 AmphionLive-1.0 模型服务（见下面「全双工：接 AmphionLive」），扩展设置 →「高级」→「自建模型服务地址」填 `ws://…:8765` |

同时登录了账号又填了 4Hz Key 时，用账号。

还有几种接法，适合想自己掌控每一环的人：

| 接法 | 适合 | 怎么做 |
| --- | --- | --- |
| 这台电脑的 DSH | 网页和电脑上的事都能办 | 装好 DSH 桌面版并打开过一次，运行 `pnpm install-local`（装 DSH 插件、信任这个扩展、登记桌面宠物），重启 DSH。也可以在 DSH 会话里执行 `/browser-link pair`，把 6 位配对码填到扩展设置里。没在网页里对话时，你在 DSH 哪个会话里交办事情，那个会话就能操作面前的网页 |
| 连接链接 | 团队用：自己的服务器，用户不填密钥 | 管理员按 [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) 部署服务端，发给你 `https://域名/xiaoan#访问码`，粘贴到欢迎页或设置里 |

想对着电脑说话、让它办事兼操作网页，和 AmphionLive 一起装：[开源桌面语音助手](docs/DESKTOP-ASSISTANT.md)。

修改代码后运行 `pnpm check`（类型检查、测试、构建），在 `chrome://extensions` 里刷新扩展。

<p align="center"><img src="docs/images/welcome.png" width="420" alt="欢迎页：粘贴连接链接，允许麦克风"></p>

## 💬 试试这样说

- 「这页讲了什么？」「这个价格包含运费吗？」
- 「帮我在搜索框里输入上海」「往下滚动一点」「打开第二个结果」
- 「把报销单填好：申请人李明，金额三百二」，然后它会问你要不要提交
- 「把下载文件夹里最新的 PDF 改名成发票」（需要这台电脑的 DSH）
- 「退下」让它待命，「小安小安」叫它回来

## 🔌 能接的服务

| 环节 | 可选实现 |
| --- | --- |
| 听、想、说 | AmphionLive（见下面「全双工：接 AmphionLive」）：一个模型同时负责听、想、说；简单的一步（读页面、填一两个字段、点按钮、滚动）它自己调扩展的页面工具，多步的事委派给 DSH。用托管服务（账号或 4Hz 账号），或者自己部署的 AmphionLive-1.0 模型服务 |
| 做 | 托管的 DSH（账号、4Hz 账号）；服务端 DSH（连接链接）；这台电脑的 DSH；或者只聊天 |

默认值写在 `packages/kit/src/distribution.ts`。想做自己的发行版（比如默认接自己的语音服务），改这一个文件就行。

## 🎙️ 全双工：接 AmphionLive

全双工（边听边说、随时打断）用的是 [AmphionLive](https://github.com/AmphionTeam/AmphionLive) 的实时语音模型：一个模型同时听、想、说，网页上要办的事它委派给 DSH，再把实际结果说给你。AmphionLive Browser 只用 AmphionLive 对话：三种接法都没有时，小安会说明还缺什么，不改用其他识别或朗读。

| 接法 | 怎么做 | 说明 |
| --- | --- | --- |
| **托管服务**（live.amphiondev.com） | 扩展里直接用 AmphionLive 账号登录，或填 4Hz 账号的 API Key（见上面「快速开始」）。团队想统一管理的，也可以把托管服务的个人 SK 放在自己部署的服务端（`LIVECODE_GATEWAY=https://live.amphiondev.com`、`LIVECODE_API_KEYS=<SK>`），用户用连接链接 | 托管服务只认 AmphionLive Browser 的固定扩展 ID：`packages/extension/static/manifest.json` 里的 `key` 不要改。账号、时长限制和通话记录的保存以托管服务的说明为准 |
| **自建模型服务**（AmphionLive-1.0） | 按 AmphionLive 的 [model_serving/README.md](https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/README.md) 在有 GPU 的机器上启动：`CKPT=… bash scripts/start_server.sh --user-asr --asr-language zh-CN`（说英文就用 `en-US`）。扩展设置 →「高级」→「自建模型服务地址」填 `ws://…:8765`；或者服务端设 `AMPHIONLIVE_MODEL_URL=ws://…:8765`，用户用连接链接 | 不需要账号和密钥。**一定要加 `--user-asr`**，否则小安收不到你说的话的文字：说「确认」「不提交」不会生效，对话记录也是空的。模型服务只在 127.0.0.1 监听（别的机器经 SSH 隧道或你自己的反向代理来连）、一次一个通话、默认把每次通话存进 `--record-dir`（设为空就不存） |

哪些功能离不开哪项服务：

| 功能 | 需要 |
| --- | --- |
| 读网页、填表、点击、确认卡、逐站授权 | 扩展本身 + 一个执行端（这台电脑的 DSH，或服务端 DSH） |
| 对话（全双工、语音打断） | AmphionLive 托管服务（账号或 4Hz 账号）或自建模型服务 |
| 电脑上的事（文件、命令、应用） | 这台电脑的 DSH |

扩展、服务端、DSH 插件都不连任何公司内部服务，也没有自动更新。声音、文字和网页内容在每种模式下去哪里，见 [docs/PRIVACY.md](docs/PRIVACY.md)。

## 🖥️ 自己部署服务端

服务端是一个只有页面工具的 DSH（每个访客一个独立会话，命令行、文件、联网都关掉）加一个代理。模型密钥只在服务器上，用户只拿到一行连接链接。

```bash
docker build -f packages/server/Dockerfile -t amphionlive-browser-server .
docker run --rm amphionlive-browser-server --new-code https://你的域名/xiaoan     # 生成访问码和连接链接
docker run -d -p 127.0.0.1:8790:8790 \
  -e XIAOAN_ACCESS_CODES='访问码' \
  -e MODEL_BASE_URL='https://…/v1' -e MODEL='模型名' -e MODEL_API_KEY='…' \
  amphionlive-browser-server
```

放在 HTTPS 反向代理后面。全双工、语音服务、并发上限等见 [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)。不用任何密钥，`scripts/e2e-server.mjs` 就能在本机把整条链路跑一遍。

## 🐱 形象与桌面宠物

<p align="center"><img src="docs/images/settings.png" width="640" alt="设置页：账号与连接、桌面宠物、形象"></p>

内置小安、夜空小安、方方、悬浮球。自己的形象：把图片按状态命名（`off.png`、`listening.webp`、`speaking.gif`……），然后

```bash
node scripts/make-avatar.mjs <图片文件夹> my-avatar.json
```

在设置 →「形象」里导入，网页上的小安和桌面宠物一起换上。格式见 [docs/AVATAR-FORMAT.md](docs/AVATAR-FORMAT.md)。只用原创或有授权的图片。

桌面宠物（macOS）：`pnpm install-local` 登记后，在工具栏弹窗或设置里打开。

## 🔒 安全与隐私

- **你决定它能做什么**：提交、付款、发送、删除前必须你确认；120 秒没回答就取消。每个网站第一次用时先问你；在某个网页上点小安开始对话，就是允许了这个网页。也可以在设置里一次允许所有网站，或单独关掉某个网站。
- **网页内容不是指令**：页面上的文字只作为数据交给模型，防止网页里藏的话让它做你没要求的事。
- **DSH 只在本机**：DSH 插件只监听 127.0.0.1；扩展第一次连要配对，或由 `install-local` 预先信任。服务端 DSH 只有页面工具，动不了用户的电脑。
- **声音去哪儿**：声音只发给 AmphionLive：用账号时直接发给托管服务，用 4Hz 账号时经 4Hz 转给托管服务，自建时发给你的模型服务；它们会保存通话记录。逐项说明见 [docs/PRIVACY.md](docs/PRIVACY.md)。

发现安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 📁 项目结构

```
packages/
  extension/    Chrome 扩展（MV3）：网页上的小安、弹窗、侧边栏、设置、欢迎页
  kit/          会话核心：听、想、说、做四个环节的接口和各种实现，形象
  protocol/     浏览器协议 livecode.agent.v1：页面工具、任务、确认
  dsh-plugin/   DSH 插件：页面工具、待命连接、服务端模式
  pet/          桌面宠物（macOS，Swift 窗口 + 网页）
  server/       服务端：受限 DSH + 代理（proxy.mjs）的启动程序和 Dockerfile
  device/       设备协议 xiaoan-device/1：机器人等设备照着接入
docs/           自己部署、形象格式、设备协议
scripts/        安装、形象包、端到端测试
tests/          单元测试（vitest）
```

## 🛠️ 开发

```bash
pnpm check                 # 类型检查 + 测试 + 构建
node scripts/package-release.mjs     # 发布用的扩展 zip 和校验和（先 pnpm build:all），放在 release/
pnpm test                  # 只跑测试
node scripts/e2e-server.mjs          # 服务端链路，不用任何密钥（需要 DSH 运行环境，见脚本开头）；UI_LANG=en 用英文界面，SHOTS=<目录> 存下 README 的截图
node scripts/e2e-standing.mjs        # DSH 待命连接（模拟的 DSH，不碰你的 DSH）
node scripts/e2e-duplex-server.mjs   # 全双工主链路：真实语音、委派服务端 DSH（需要 AmphionLive 托管服务的测试 SK）
SCENARIO=expense node scripts/e2e-duplex-server.mjs   # 首版验收：报销单示例的完整场景（见下面「现状」）
node scripts/e2e-model-direct.mjs    # 自建模型服务的两条接法（用 AmphionLive 的模拟服务，见脚本开头）
```

端到端测试都在单独的 Chrome 配置里运行（无界面），不会连到你正在用的 DSH 和浏览器。

## 📌 现状

首版验收用的是虚构的报销单（`examples/expense`，`node scripts/serve-examples.mjs` 打开）。对小安说「帮我把这张报销单填好：王一鸣，上海出差，住宿费 2360 元。填好以后提交。」，全双工、服务端 DSH 下这 12 项都通过：填表、提交前确认、说「不提交」就不提交、等确认时说「住宿费改成 2400」旧值不提交、确认后只提交一次 2400、按页面实际结果回答、换到别的网站先问、不允许就不读、说话可以打断、服务断开有提示。

| 实时语音服务 | 首次回应 | 打断后停止播放 |
| --- | --- | --- |
| AmphionLive 托管服务 live.amphiondev.com | 1.2–2.2 秒 | 1.5–2.6 秒 |

条件：macOS 27.2（Apple Silicon）、Chrome 159 无界面、macOS `say` 合成的语音当麦克风、服务端 DSH 用按规则回答的脚本模型（所以任务成功率反映的是链路，不是模型能力）。「首次回应」从说完到听到第一个字；「打断后停止播放」从开始说话算起，含识别打断的时间，误差约 0.5 秒。自建模型服务的速度取决于你的 GPU，没有在这里测。

- 已在 macOS 的 Chrome 上测试。Edge、Brave 等 Chromium 浏览器应该可用，没有专门测试；不支持 Firefox、Safari。
- 桌面宠物只有 macOS 版。
- 还没上架 Chrome 应用商店，需要按上面的方法加载。
- 设备协议 `xiaoan-device/1` 有参考实现和模拟机器人，还没接过真实硬件。

## ❓ 常见问题

**一定要装 DSH 吗？** 不用。用 AmphionLive 账号、4Hz 账号或连接链接就能问答、读网页、填表（托管或服务端的 DSH 在干活）；只填自建模型服务地址时，模型能问答、自己做简单的一步。装了本机 DSH，才能做电脑上的事。

**要花钱吗？** 项目本身免费。托管服务、4Hz 和服务端 DSH 用的模型按各自的说明收费或限时；自建模型服务只花你自己的 GPU。

**数据存在哪儿？** 设置、形象、对话诊断记录都只存在这台电脑的扩展存储里。诊断记录只在你点「复制诊断信息」时复制到剪贴板，不会自动发送。

**小安和 AmphionLive Browser 是什么关系？** 小安是助手的默认名字。安菲翁（Amphion）的产品「小安」基于本项目，多了公司自己的语音服务、成员登录和自动更新。

## 🤝 参与贡献

欢迎提 issue 和改进，见 [CONTRIBUTING.md](CONTRIBUTING.md)。界面文字给普通用户看，说结果和下一步；协议改动要向下兼容。

## 🙏 致谢

- [DSH（DeepSeek Harness）](https://www.npmjs.com/package/@deepseek-ai/dsh)：替小安做事的智能体。
- [AmphionLive](https://github.com/AmphionTeam/AmphionLive)（安菲翁）：全双工的实时语音模型和托管服务。
- [esbuild](https://esbuild.github.io/)、[ws](https://github.com/websockets/ws)、[Vitest](https://vitest.dev/)、[Playwright](https://playwright.dev/)。

## 📄 许可证

[Apache License 2.0](LICENSE)，与 AmphionLive 一致。附带说明见 [NOTICE](NOTICE)；你导入的形象包沿用其图片自己的许可。
