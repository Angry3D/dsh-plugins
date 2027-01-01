# 插件管理档案

维护者和 AI 从这里确认发布边界。**仓库版本不等于 npm 版本，市场收录不等于最新版已同步。** 四个插件的源码均随 GitHub 仓库维护。`private: true` 用于防止 npm 发布，不代表源码保密。

## 发布与使用策略

| 目录 | 包名 | 仓库版本 | private | 发布渠道 | npm 已发布 | 市场已收录 | 建议启用 | 风险 |
|---|---|---|---|---|---|---|---|---|
| `request-meter` | `@relaxcoder/dsh-request-meter` | 0.4.1 | 否 | GitHub + npm | 是 | 是 | 常开 | 低：读数、显示偏好 |
| `session-manager` | `@local/dsh-session-manager` | 0.2.1 | 是 | 仅 GitHub | 否 | 否 | 常开 | 高：会话永久删除 |
| `trellis-workflow-state` | `@local/dsh-trellis-workflow-state` | 0.2.0 | 是 | 仅 GitHub | 否 | 否 | 常开 | 中：上下文、任务派发 |
| `mastergo-mcp` | `@local/mastergo-mcp` | 0.1.3 | 是 | 仅 GitHub | 否 | 否 | 按需 | 中：凭据、网络、全局开关 |

**最近一次渠道核查（2027-01-01）：** request-meter 的 [npm `latest`](https://www.npmjs.com/package/@relaxcoder/dsh-request-meter) 已是 [0.4.0](https://www.npmjs.com/package/@relaxcoder/dsh-request-meter/v/0.4.0)。从 npm 下载的正式包与发布前预检包的 SHA-512 一致，包内 18 个文件与 [GitHub 源码 81a2316](https://github.com/Angry3D/dsh-plugins/tree/81a2316193ff7354eb3d8e3be53b076a9e20506c/request-meter) 逐一比对一致。[社区市场索引](https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json) 仍列 0.3.5；[另一市场索引](https://cdn.dsh.so/market/top-rank.json) 未查到 request-meter。这是带日期的记录，不是实时状态。发版前后重新查询，确认可下载的包和市场记录后分别更新。

## 维护与验证

| 插件 | 重点验证 | 专项测试 |
|---|---|---|
| request-meter | DSH 流与统计契约、重试和回放、工具与压缩、TPS 分级和样本隔离、双位置与计时清理；不得写会话日志 | `request-meter/test/*.mjs` |
| session-manager | 只用内存会话和隔离的 DSH 注册表；检查归档、忙碌、连带范围及部分失败 | `session-manager/test/*.mjs` |
| trellis-workflow-state | 临时工程、真实 DSH 接口和消息结构；不得派发真实任务 | `trellis-workflow-state/test/*.js` |
| mastergo-mcp | 仅用模拟凭据离线验证配置和启动行为；不启动上游服务 | `mastergo-mcp/test/*.mjs` |

- 兼容范围及完整测试命令见 [开发说明](README.md#开发)。范围只是加载条件，不是各版本实测记录。插件开关和实际加载状态以当前 DSH 查询为准。
- 新增、改名或调整包版本时同步表格并运行 `node --test test/plugin-status.test.mjs`。该检查不联网；是否上架、同步到哪个版本须另行核实。
- 每个插件独立维护。改变发布策略须先取得明确授权，并同步包清单、此表与一致性测试中的公开发布名单。详见 [AI 工作规范](AGENTS.md)。
