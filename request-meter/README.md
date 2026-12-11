# 请求读数

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.en.md)

一个 DeepSeek Harness 插件：在输入框下方放一行读数，只回答一个问题——这次模型请求
开头有多快？

![最近请求面板：首字一列按档位上色，右侧是总用时和输出速度，测不出速度时显示破折号](https://cdn.jsdelivr.net/npm/@relaxcoder/dsh-request-meter@0.2.1/docs/preview.png)

- **请求进行中** —— 先显示首字耗时，再转成累计总用时。
- **重试进行中** —— 显示已经等了多久，从第一次失败算起，而不是从发请求算起。
- **会话空闲时** —— 最近十次请求的中位首字耗时。用中位数而不是平均数，一次特别慢的
  请求不会变成"我平时要等多久"。
- **点击展开** —— 最近十次请求，每条带首字、总用时和输出速度。

不写磁盘，也不额外发起模型调用。所有数字都是从 Session 事件窗口里折叠出来的，所以
重载、重连、从历史恢复的会话都能照常显示。

## 安装

```bash
dsh plugin add @relaxcoder/dsh-request-meter
```

也可以从本地检出安装，开发时就是这么用的：

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/request-meter
```

插件出现在输入框下方的停靠行里，靠右一端，不需要任何配置。

## 数字是怎么量出来的

| 读数 | 区间 | 说明 |
|---|---|---|
| 首字 | `step/start` → 第一段非空文本、推理或工具参数片段 | 错过实时帧时（重连，或接管一个正在跑的请求），改用可持久化的 assistant 流 |
| 总用时 | `step/start` → `assistant/message` | 一次模型调用。不含工具执行，所以一轮里调几次工具就会产生几条读数 |
| 速度 | 输出 token ÷（总用时 − 首字） | 没有用量报告、生成窗口不为正、或商超过 9999 时显示 `— tps` |

两个边界取自宿主自身会话统计所用的同一份折叠。

三档时长给读数上色：10 秒内绿、10–20 秒琥珀、20 秒以上红。圆点永远带档位色，数字
只在离开正常区间时才跟着变色，所以一次普通的请求保持安静。

## 限制

- **中位数取的是面板那十行，不是整个会话。** 面板之外的请求动不了这个数，所以胶囊
  和列表永远一致；加载更早的历史不会改变它。首字没测到的请求会被跳过，而不是按 0
  计入。
- **请求完成前不显示读数**，但它占的位置一直留着，相邻的停靠胶囊不会跳动。
- **一直没产出内容的重试会继续计时。** 这是有意的：这个数字是等待时间，不是生成
  时间。
- **一次模型调用一条读数。** 一轮里多次调用工具，显示的是最近那次，不是整轮求和。

## 开发

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/reading.test.mjs
```

测试用合成的 Session 事件驱动包里那个 client 模块，不需要浏览器，也不需要 React
渲染器。它要求用 DSH 自带的 Electron 可执行文件，因为要从 `app.asar` 里解析 DSH
的包。

改源码在插件重载后生效。改 `cordis.patch.yml` 或 `package.json` 需要重新安装。

更完整的说明见[中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.zh.md)，
也有 [English guide](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.en.md)。

## 许可证

MIT。
