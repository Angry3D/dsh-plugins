# 请求读数

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.en.md)

一个 DeepSeek Harness 插件：在输入框下方或对话顶部右侧放一枚读数胶囊，只回答一个
问题——这次模型请求开头有多快？默认仍在输入框下方，两个位置互斥，不会重复显示。

![最近请求面板：首字一列按档位上色，右侧是总用时和输出速度，测不出速度时显示破折号](https://raw.githubusercontent.com/Angry3D/dsh-plugins/dsh-request-meter@0.3.1/request-meter/docs/preview.png)

上图是输入框下方位置的样例；切换位置不改变统计或最近请求面板。

- **请求进行中** —— 先显示首字耗时，再转成累计总用时。
- **重试进行中** —— 显示已经等了多久，从第一次失败算起，而不是从发请求算起。
- **会话空闲时** —— 最近十次请求的中位首字耗时。用中位数而不是平均数，一次特别慢的
  请求不会变成"我平时要等多久"。
- **点击展开** —— 最近十次请求，每条带首字、总用时和 TPS（每秒输出 token）。

不额外发起模型调用，也不写会话日志。统计只在内存中计算和缓存，不另存指标数据；
重载、重连或恢复会话后，从已加载的 Session 事件窗口重建。**位置偏好则由宿主持久化
保存，重启后保留；保存层级遵循宿主已有的配置覆盖规则。**

## 安装

```bash
dsh plugin add @relaxcoder/dsh-request-meter
```

也可以从本地检出安装，开发时就是这么用的：

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/request-meter
```

默认出现在输入框下方停靠行的右端，无需配置即可使用。

## 选择显示位置

正式入口是 **插件管理 → 请求读数详情 → 显示设置**：在 **胶囊位置** 中单选
**输入框下方** 或 **对话顶部右侧**，再点 **保存**。保存成功后切换到所选位置。

也可以点开胶囊，按**最近请求面板标题右侧**的切换按钮（一条顶边加一支箭头，箭头指向
目标位置），一键移到另一个位置；它读写的就是显示设置那一个配置，成功了胶囊当场移动。
配置名是 `position`，
仅接受 `composer`（输入框下方，默认）
或 `header`（对话顶部右侧）。它默认由当前 profile 的会话共享，不随会话分别保存；
保存层级遵循宿主已有的配置覆盖规则，重启后仍保留所选位置。

始终只在选中的位置显示一枚胶囊。选择对话顶部右侧后，如果嵌入视图没有提供 header
slot，该视图不会显示胶囊，也不会自动回退到输入框下方。窄屏可能显示缩略读数；完整
信息仍可通过弹层及无障碍标签（aria）获取。

## 数字是怎么量出来的

| 读数 | 区间 | 说明 |
|---|---|---|
| 首字 | `step/start` → 第一段非空文本、推理或工具参数片段 | 错过实时帧时（重连，或接管一个正在跑的请求），改用可持久化的 assistant 流 |
| 总用时 | `step/start` → `assistant/message` | 一次模型调用。不含工具执行，所以一轮里调几次工具就会产生几条读数 |
| TPS | 输出 token ÷（总用时 − 首字） | 单位写在列头，单元格里只有数字；测不出时显示 `—`（没有用量报告、生成窗口不为正、或商超过 9999） |

两个边界取自宿主自身会话统计所用的同一份折叠。

三档时长给读数上色：10 秒内绿、10–20 秒琥珀、20 秒以上红。圆点永远带档位色，数字
只在离开正常区间时才跟着变色，所以一次普通的请求保持安静。

## 限制

- **中位数取的是面板那十行，不是整个会话。** 面板之外的请求动不了这个数，所以胶囊
  和列表永远一致；加载更早的历史不会改变它。首字没测到的请求会被跳过，而不是按 0
  计入。
- **还没有任何读数时**，底部模式隐藏胶囊但保留原有占位，避免相邻胶囊跳动；顶部
  模式直接不渲染，不保留空白。
- **一直没产出内容的重试会继续计时。** 这是有意的：这个数字是等待时间，不是生成
  时间。
- **一次模型调用一条读数。** 一轮里多次调用工具，显示的是最近那次，不是整轮求和。

## 开发

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/reading.test.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/position.test.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/config.test.mjs
```

读数测试用合成的 Session 事件驱动 client 模块；位置测试检查互斥注册和设置生命周期。
两者都不需要浏览器或 React 渲染器，不是视觉布局实测。配置测试使用真实的 Schema：
优先使用包依赖；在 DSH Desktop 环境中，`DSH_INSTALL_DIR` 指向宿主安装目录时，可借
DSH 自带 Electron 的 ASAR 感知加载读取已安装的 Schema，无需安装临时副本。

本地链接开发时，改源码在插件重载后生效。改 `cordis.patch.yml` 或 `package.json`
需要重新组装插件；新增依赖还需安装依赖。

更完整的说明见[中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.zh.md)，
也有 [English guide](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.en.md)。

## 许可证

MIT。
