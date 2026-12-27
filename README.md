# DSH 插件

**中文** · [English](README.en.md)

这是一个不断扩充的 DeepSeek Harness（DSH）插件包集合，所有包放在同一个仓库里，
通过 `link:` 挂进 DSH profile。每个目录就是一个包。

所有包都不需要构建。Harness 直接加载源码或配置，改动在插件重载后生效。

## 包含哪些插件

| 包 | 默认 | 作用 | 文档 |
|---|---|---|---|
| [`session-manager`](session-manager/) | 开 | 设置页：按名称和工作空间筛选全部会话，批量归档、恢复、永久删除已归档会话；会话行菜单里也有一项删除入口 | [EN](session-manager/docs/DETAIL.en.md) · [中文](session-manager/docs/DETAIL.zh.md) |
| [`request-meter`](request-meter/) | 开 | 输入框下方或对话顶部右侧的读数胶囊：显示当前模型请求的首字耗时和总用时，空闲时显示中位首字，点开可看最近十次请求及 TPS | [README](request-meter/README.md) |
| [`trellis-workflow-state`](trellis-workflow-state/) | 开 | 在 `trellis init --dsh` 初始化的工程里，为每轮对话注入 Trellis 工作流状态，并提供 `trellis_dispatch` 角色派发 | [EN](trellis-workflow-state/docs/DETAIL.en.md) · [中文](trellis-workflow-state/docs/DETAIL.zh.md) |
| [`mastergo-mcp`](mastergo-mcp/) | 关 | 接入 MasterGo 设计稿的 MCP 服务，访问令牌从凭据存储读取 | [EN](mastergo-mcp/docs/DETAIL.en.md) · [中文](mastergo-mcp/docs/DETAIL.zh.md) |

`mastergo-mcp` 默认关闭。开启后每次请求约多带 2 万 token 上下文，且对整个 profile
的所有会话生效，因此只在做设计稿相关任务时打开，任务结束就关掉。

`request-meter` 已发布到 npm，包名 `@relaxcoder/dsh-request-meter`；其余包仍为
`private: true`，从本仓库安装。版本号用来记录每个包演进到什么程度，
不参与任何依赖解析。

## 环境要求

- DeepSeek Harness 版本满足目标包的 `engines.dsh`，详见[兼容性](#兼容性)。
- 一个支持安装本地目录的 DSH profile 与插件管理器。
- 本地链接 `request-meter` 前，在该目录运行 `pnpm install --frozen-lockfile` 安装运行时依赖。

## 安装

在 **插件 → 添加插件** 里指向某个包目录，或使用 agent 工具：

```text
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/session-manager
```

profile 会记录一条 `link:` 依赖，因此本仓库始终是唯一源码，之后改文件、插件重载即可生效。
只安装你需要的包即可。

## 开发

只改源码时，重载插件行就能生效。改到 bundle patch（`cordis.patch.yml`）或
manifest 时，需要重装：

```text
plugin_manager  action:remove_bundle   target:@local/<name>
plugin_manager  action:install_bundle  target:/absolute/path/to/dsh-plugins/<dir>
```

重命名包也必须走这一对操作：旧依赖必须先移除，新包才能安装，否则会报 `already-installed`。

测试放在有测试的包的 `test/` 目录下。要用 DSH 自带的 Electron 可执行文件来跑，不能用系统的 `node`：

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/*.mjs request-meter/test/*.mjs session-manager/test/*.mjs trellis-workflow-state/test/*.js
```

部分测试需要从 `app.asar` 内部解析 DSH 的包，普通 Node 运行时读不到这些文件。

## 兼容性

`engines.dsh` 决定是否允许加载，不代表每个版本都经过实测。DSH 匹配预发布版，
所以 `<1.0.0-0` 从第一个 1.0 预发布版起就会阻止加载。

| 包 | DSH 范围 | 升级时关注 |
|---|---|---|
| `request-meter` | `>=0.3.0-rc.1 <1.0.0-0` | 会话事件、显示位置和设置保存 |
| `trellis-workflow-state` | `>=0.3.0-rc.1 <1.0.0-0` | 工作流上下文与子代理派发 |
| `mastergo-mcp` | `>=0.3.0-rc.1` | 内置 MCP 客户端的配置格式 |
| `session-manager` | `>=0.4.0-rc.1 <1.0.0-0` | 检查归档状态和子会话活动，再交给 DSH 官方接口删除。不支持删除时保留筛选、归档和恢复。 |

升级 DSH 时先跑测试，再验证相应功能。范围内的常规升级无需仅为版本号发版；
新版本若改变所需接口，应适配或收紧范围。版本边界测试只检查准入，不会操作真实会话。

## 版本策略

每个包独立版本。版本号是锚点，不是依赖解析的输入，所以只在锚点真正有价值时才动：

- 发布或把包交给别人之前；
- 标记一个值得回退到的版本；
- 改动了你依赖的行为之后。

日常提交不要动 `version`，否则这个字段会变成噪音，每次合并都冲突。因为仓库里有多个包，
发布时用包名打 tag：

```bash
git tag dsh-session-manager@0.2.0
```

从 `0.x` 起步，形态还在变时不要进 `1.0.0`。`1.0.0` 意味着承诺一个稳定的对外接口，
而这里目前没有任何包具备这个条件。

## 目录结构

```text
.
├── session-manager/        # Host 半（index.js）+ Client 半（client.js）
├── request-meter/
├── trellis-workflow-state/ # 只有 Host，另有 roles/ 下的角色简报
└── mastergo-mcp/           # 纯配置 bundle：没有 JavaScript
```

每个包都包含 `package.json`、`cordis.patch.yml` bundle patch、`locale/`、`icon.svg`，
以及中英双语的 `docs/` 详情页。

## 凭据

本仓库不存放任何凭据。`mastergo-mcp` 通过 `${credential:MG_MCP_TOKEN}` 读取令牌，
真实值保存在 `~/.dsh/.credentials.yaml`（权限 `0600`，位于仓库之外），并在诊断信息中脱敏。

## 许可证

MIT，见 [LICENSE](LICENSE)。
