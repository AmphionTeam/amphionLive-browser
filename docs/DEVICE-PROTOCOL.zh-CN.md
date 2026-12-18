# AmphionLive 设备接入协议 `xiaoan-device/1`

[English](DEVICE-PROTOCOL.md)

桌面机器人、桌面宠物、带屏设备按同一套约定接入 AmphionLive。参考实现在 `packages/device`。
状态：参考实现和测试已完成，用模拟机器人接真实语音模型跑通；桌面宠物（`packages/pet`，0.6.0）是第一个真实接入方。没有接过真实硬件，没有对外开放。

设计的做法：一份自描述清单、一次性配对、工具按风险分级、自动检查通过才算接入；消息用 JSON-RPC 2.0，工具写法同 MCP。

## 1. 最快接入

```bash
cd packages/device
node bin/serve.mjs                                              # 本机接入服务，打印配对码
node bin/simulator.mjs http://127.0.0.1:8795 --code XXXX-XXXX-XXXX   # 模拟机器人
node bin/conformance.mjs                                        # 检查你的设备达到哪一级
```

最小的设备约 25 行，见 `examples/minimal-device.mjs`。接真实语音：`XIAOAN_SERVICE_LINK=… node bin/serve.mjs --brain livecode`。

## 2. 四处可插拔

| 部分 | 换法 | 已有 |
| --- | --- | --- |
| 能力模块 | `host.use({id, offer, attach})`，自定义写成 `x-厂商.名称` | audio、state、express、sensors、tools、confirm |
| 传输 | `{send, sendBinary?, close}` | WebSocket、管道（Chrome 原生消息格式）、进程内 |
| 大脑 | 继承 `Brain` | 脚本（离线测试）、AmphionLive 实时语音 |
| 适配器 | 把已有协议翻成上面的客户端 | 没有，按需写 |

设备和服务端只用双方都有的模块；不认识的模块、通知、状态、字段一律忽略，不认识的请求回 `-32601`。不兼容才升 `xiaoan-device/2`。

## 3. 接入清单

```json
{
  "schema": "xiaoan-device/1",
  "id": "desk-robot-01", "name": "桌面机器人", "description": "…", "owner": "…",
  "modules": {
    "audio": {"up": {"codecs": ["pcm16"]}, "down": {"codecs": ["pcm16"], "rate": 16000}, "aec": false, "wake": "device"},
    "state": {"captions": true},
    "express": {"faces": ["happy"], "gestures": ["nod"]},
    "sensors": {"events": ["tap"]},
    "confirm": {},
    "tools": {"items": [{"name": "lamp_set", "description": "打开或关闭台灯", "risk": "write",
      "inputSchema": {"type": "object", "properties": {"on": {"type": "boolean"}}, "required": ["on"]}}]}
  }
}
```

`risk`：`read` 只读，`write` 会改变东西，`external` 对外有影响。后两种执行前必须由用户在设备上确认。工具名上线后不要改。

## 4. 配对和连接

1. `GET /.well-known/xiaoan-device.json`：服务端说明自己支持什么。
2. 管理员生成 12 位配对码（10 分钟、一次性），设备 `POST /pair {code, manifest}` 换到自己的令牌。服务端只存哈希（0600），可单独撤销。
3. `WS /device`，`Authorization: Bearer <令牌>`，子协议 `xiaoan-device.v1`。带 Origin 的网页一律拒绝。
4. 第一条消息是 `initialize {manifest}`，回复里 `modules` 是谈好的能力，`ignored` 是没用上的和原因。

## 5. 消息

| 方向 | 方法 | 说明 |
| --- | --- | --- |
| 设备→服务 请求 | `initialize`、`ping` | |
| 设备→服务 请求 | `session/wake`、`session/sleep`、`session/text` | 唤醒后才占语音席位 |
| 设备→服务 请求 | `session/stop` | 随时有效：停播、停下、取消 |
| 设备→服务 通知 | `sensors/event {name, value}` | 只收声明过的；`tap` 切换唤醒 |
| 服务→设备 通知 | `state/changed`、`state/caption` | 状态与插件一致 |
| 服务→设备 通知 | `express/play {kind, name, intensity}` | 只说意思，怎么动由设备定 |
| 服务→设备 通知 | `audio/clear` | 被打断，立刻停播 |
| 服务→设备 请求 | `tools/call`、`confirm/ask {id, title, detail}` | 两分钟没答按拒绝 |
| 服务→设备 通知 | `confirm/cancel {id}` | 别处已经回答，或超时：收起这个问题 |
| 双向 | 二进制帧 | PCM16：上行 16 kHz，下行 16/24/48 kHz。没有二进制帧的传输用 `audio/chunk` |

## 6. 服务端替设备把关的

- 没唤醒时不听。没有回声消除（`aec: false`）的设备自动半双工。
- 工具参数按声明转换类型并检查：模型会把 `false` 写成文字 `"false"`，不处理会反着开灯（实测遇到）。不合格的不下发，没声明的参数去掉。
- 没有 `confirm` 模块的设备，写操作一律不执行。

## 7. 设备必须自己做到

- 动作限速、限位、堵转保护在固件里；断线和 `session/stop` 立即停下。
- 收到 `audio/clear` 200 毫秒内停播；在听时有看得见的提示。
- `confirm/ask` 真的由人回答。

## 8. 等级

| 等级 | 模块 | 例子 |
| --- | --- | --- |
| L0 | audio | 音箱 |
| L1 | 加 state、express | 带屏设备 |
| L2 | 加 confirm | 桌面机器人 |
| L3 | 加 tools、sensors | 能控制灯、机械臂的 |

`bin/conformance.mjs` 自动检查，线上看不到的列出来人工看。桌面宠物没有声音模块，按模块检查，不套等级。

## 9. 例子：桌面宠物

设备端 `packages/pet/src/pet.ts`，接入方 `packages/extension/src/pet.ts`，传输是 Chrome 原生消息（管道）。没有配对：Chrome 只让固定 ID 的插件启动它。

- 用了 `state`、`sensors`（`tap`）、`confirm` 和自己的 `x-xiaoan.pet`（形象 `look`、状态 `status`、菜单动作 `action`）。
- 接入它时协议补了三处：`confirm/ask` 带 `id` 并可用 `confirm/cancel` 收回（问题可能在网页上先答了）；对话可以从别处开始（大脑发 `awake`）；待机时 `tap` 是唤醒而不是结束（大脑有 `resume` 时）。都是新增，老设备不受影响。
- 大脑 `end` 可带 `state`，设备能显示「出错」而不只是「结束」。

## 10. 现在没有的

- Opus：网关支持，参考实现只做了 PCM16。
- 机器人派活去操作网页或电脑：`AmphionLiveBrain` 留了 `executor` 接口，没接。
- 设备走账号登录：现在是配对码，通话用服务端的连接码账号，不是用户本人的账号。**多人用之前必须换**，否则「记住」的内容会串。
- 真实硬件、ESP32 / ROS 2 / MQTT 适配器。
- 语音席位共 6 个，与别的业务共用；上线前要定配额。
