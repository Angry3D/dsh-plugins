# MasterGo MCP（按需启用）

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/mastergo-mcp/README.en.md)

一个配置型 bundle：把 MasterGo 的 MCP 服务挂进 DSH 的 `desktop` profile。

[English guide](https://github.com/Angry3D/dsh-plugins/blob/main/mastergo-mcp/docs/DETAIL.en.md) · [中文功能说明](https://github.com/Angry3D/dsh-plugins/blob/main/mastergo-mcp/docs/DETAIL.zh.md)

**使用约定：平时关闭，用时再开。** 常驻工具和服务说明会增加上下文成本；这不是包强制保证的新安装默认状态。当前 patch 没有声明 `disabled: true`，实际启用状态请以侧栏 **插件** 页面为准。

## 开关

```
# 开
plugin_manager  action:set_bundle  target:@local/mastergo-mcp  enabled:true

# 关
plugin_manager  action:set_bundle  target:@local/mastergo-mcp  enabled:false
```

也可以在侧栏的 **插件** 页面里切换；**设置** 中的插件列表只读。开关只影响启用状态，源码保留，凭证仍留在 credentials 存储里。

注意两点：

- **已启用不等于已连接。** 连接成功后才会在后续轮次提供工具；实际工具呈现由 DSH 的配置与策略决定。
- 粒度是整个 profile：开着时，`desktop` 下其他会话也可以使用这份服务，不只当前对话。

## 使用约定

1. 设计任务开始前，先确认开关状态。原本已开启就直接使用，不要在结束时替别人关闭。
2. 原本关闭时，只在当前任务需要且用户授权后临时开启，并说明会影响整个 profile。
3. 只恢复本任务亲自改变的状态。结束前再检查一次；若其他会话仍需使用、用户改过开关或归属不明，先询问，不要自动关闭。报告实际结果，不能凭会话内容推断是否该关。

## 常驻成本

以下是此前连接时的观测值，不是每次请求固定增加的 token 数：

| 内容 | 字节 |
|---|---|
| server instructions（DSL 工作流说明） | 46,986 |
| 15 个工具的 schema + 描述 | 47,510 |
| **合计** | **94,496 字节** |

本包使用 `toolLoading: eager`，仅在需要时开启整个插件。[DSH 0.3.0-rc.1 的 MCP 说明](https://unpkg.com/@deepseek-ai/dsh-mcp-client@0.3.0-rc.1/README.md#known-limitations-and-deferred-work)和 0.4.0-rc.1 均支持按需加载，但按需加载的工具不受继承的 `tools.restrict()` 名单过滤。MasterGo 包含设计稿回写功能，不能为了节省上下文而改变这层限制。按需加载也不会省掉服务指令，实际开销取决于工具、模型与会话策略。

## 工具

读结构：`mcp__getPageLayers`、`mcp__getDesignSections`、`mcp__getDsl`、`mcp__getMeta`
取资源：`mcp__downloadExportAssets`、`mcp__getExportList`、`mcp__extractSvg`、`mcp__renderLayers`
出代码：`mcp__getD2c`、`mcp__applyDesign`、`mcp__getComponentGenerator`、`mcp__getFlutterGenerator`
反向：`mcp__C2d`
杂项：`mcp__getComponentLink`、`version_0_2_26`

上游把工具名本身写成了 `mcp__xxx`，所以接进来是双前缀 `mcp__mastergo__mcp__xxx`，不影响调用。

## 本地 bundle 与联网

本地 `link:` 只说明 bundle 源码来自本机，不代表完全离线。当前入口是 `npx -y @mastergo/magic-mcp@0.2.26 --no-prefix`，首次使用或缓存不足时可能下载上游包和依赖；读取设计稿还需要访问 MasterGo 服务。

如果必须避免下载程序，需要事先准备已安装的服务入口，再审核相应的启动配置。当前 bundle 没有提供该切换项。

## 配置要点

- `command: npx`，`args: ['-y', '@mastergo/magic-mcp@0.2.26', '--no-prefix']`——**锁版本**，避免上游升级改坏工具名。
- 配置只保存 `'${credential:MG_MCP_TOKEN}'`。通过 DSH 凭据服务保存或更新 `MG_MCP_TOKEN`，不要将令牌写入仓库。`expandTemplates: true` 使客户端在运行时解析引用，并在诊断信息中脱敏。
- `failOnStartupError: false`：凭据服务正常但尚未设置令牌时，客户端会保持 `waiting-credentials`，收到对应的凭据更新通知后重新解析并尝试连接。其他初次连接故障也交给 DSH 的重试策略处理；若一直没有工具，请检查连接日志、网络和 `npx`，修复后按需重载。凭据服务本身不可用与缺少令牌是两种不同的故障。
- `maxInstructionBytes: 65536`：上游 instructions 是 46,986 字节，超过 DSH 默认的 32,768 会被拒绝连接。这个值不能调回默认。
- `toolCallTimeoutMs: 180000`：大图层 DSL 返回慢。

## 坑

- **单图层 20 MB 上限**：超限返回错误码 10017，此时应改用 `getPageLayers` 拆分，不要重试同一个。
- **冷启动 ~10 秒**：`npx` 解析包 + MCP 握手，之后正常。
- **URL 带 `page_id` 时** 必须先用 `getPageLayers` 枚举顶层图层；带 `layer_id` 才能直接取。

## 离线测试

从仓库根目录运行以下命令。测试使用内存中的模拟凭据服务，不读取真实令牌，不运行 `npx` 或访问 MasterGo。

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test mastergo-mcp/test/*.mjs
```
