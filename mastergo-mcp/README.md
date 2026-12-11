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

- 开启后工具会在 **后续轮次** 可用；实际工具呈现由 DSH 的配置与策略决定。
- 粒度是整个 profile：开着时，`desktop` 下其他会话也可以使用这份服务，不只当前对话。

## 使用约定

用户只是偶尔用，所以 agent 开启这个 bundle 时必须遵守：

1. **只为当前任务开启**，不做"先开着备用"。
2. **任务收尾就关**：结果交付完、或用户说不用了，立即 `enabled:false`，并在回复里明确说"已关闭"。
3. **发现即清理**：如果后续对话明显与设计稿无关，而它仍处于开启状态，第一件事就是关掉。
4. 开启时在回复里提醒一句"用完我会关"，让用户知道这是个有始有终的动作。

原因：常驻成本对整个 profile 的所有会话生效，而不只是当前这条对话。

## 常驻成本

以下是此前连接时的观测值，上游工具和 DSH 的按需呈现方式可能影响实际请求；它们不是每次请求固定增加的 token 数：

| 内容 | 字节 |
|---|---|
| server instructions（DSL 工作流说明） | 46,986 |
| 15 个工具的 schema + 描述 | 47,510 |
| **合计** | **~94 KB ≈ 2 万 tokens / 轮** |

其中 `mcp__getDesignSections` 一个工具就占 9,869 字节。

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
- `MG_MCP_TOKEN` 不写在配置里，而是 `'${credential:MG_MCP_TOKEN}'`：配合 `expandTemplates: true`，由 DSH 的 credentials 服务在运行时解析，并在诊断信息里脱敏。值存在 `~/.dsh/.credentials.yaml` 的 `refs:` 下（0600，不在本仓库内）。换账号只改那一处，不用动代码。
- `maxInstructionBytes: 65536`：上游 instructions 是 46,986 字节，超过 DSH 默认的 32,768 会被拒绝连接。这个值不能调回默认。
- `toolCallTimeoutMs: 180000`：大图层 DSL 返回慢。

## 坑

- **单图层 20 MB 上限**：超限返回错误码 10017，此时应改用 `getPageLayers` 拆分，不要重试同一个。
- **冷启动 ~10 秒**：`npx` 解析包 + MCP 握手，之后正常。
- **URL 带 `page_id` 时** 必须先用 `getPageLayers` 枚举顶层图层；带 `layer_id` 才能直接取。
- Codex 里也有一份同样的配置，偶尔用一次直接在 Codex 那边用更省事。
