# MasterGo 设计稿连接

把 MasterGo 的 MCP 服务接进 DSH，agent 就能像读本地文件一样直接读设计稿：拿图层树、取某个区块的 DSL、把图层渲成图，或者把设计师配置的切图拉下来。

## 它做了什么

以 stdio 方式启动 `npx -y @mastergo/magic-mcp@0.2.26 --no-prefix`，并把它声明的工具注册成 `mcp__mastergo__<工具名>`。启用 bundle 且连接成功后，该 profile 下的会话即可调用工具，不需要再手动跑进程。

## 启用与联网

通过侧栏的 **插件** 页面启用或禁用 bundle，**设置** 中的插件列表只读。只为设计任务开启，任务结束后关闭；启用的工具会在后续轮次可用。这个开关影响整个 profile，包括其他会话。

“平时关闭”是本仓库的使用约定。bundle 的 patch 没有强制新安装默认禁用，本文也不代表当前运行中的启用状态。

从本地目录链接 bundle 不代表完全离线：`npx -y` 可能下载锁定版本的上游包及其依赖，首次使用或缓存清空后尤其如此。读取 MasterGo 设计稿也需要连接 MasterGo 服务。如果必须避免下载程序，需要事先准备本地服务入口并审核对应的启动配置；当前 bundle 仍使用 `npx`。

可用的能力分四类：

- **读结构**：`getPageLayers` 列出一个页面或容器下的全部图层；`getDesignSections` 先给分区概览（每个区块的名字、类型、节点数、绝对坐标），再按 `sectionIndex` 取单个区块的完整 DSL；`getDsl` 是同样数据的兜底入口；`getMeta` 用于整站级规划的元信息。
- **取资源**：`downloadExportAssets` 下载设计师配置的切图，`getExportList` 只列配置不下载，`extractSvg` 单独抽某个图层的 SVG，`renderLayers` 把任意图层渲染成 PNG / JPG / WEBP。
- **出图确认**：渲染出来的图会以附件形式回到对话里，可以直接看效果再改代码。
- **生成与回写**：`getD2c` 取 D2C 数据落盘，`applyDesign` 把 `@@SVG:key@@` 占位符替换成真实矢量图标，`C2d` 反向把代码同步回设计稿。

## 怎么用

在会话里直接给 MasterGo 链接即可，例如：

> 用 mastergo 看一下这个文件 `https://mastergo.com/file/xxx?page_id=74%3A10185` 下的「顶部导航栏交互效果」区块

链接里带 `page_id` 时，服务会要求先用 `getPageLayers` 枚举顶层图层，再逐个还原；链接里带具体 `layer_id` 时可以直接取。

## 已知限制

- **需要 token**：服务用 `MG_MCP_TOKEN` 认证。配置里只写 `'${credential:MG_MCP_TOKEN}'`，真实值在 `~/.dsh/.credentials.yaml` 的 `refs:` 下，由 credentials 服务运行时解析；换账号改那一处即可，凭证变更会自动重连。
- **单图层 20 MB 上限**：超限的图层会返回错误码 10017，此时应改用 `getPageLayers` 拆成更小的图层，而不是反复重试同一个。
- **首次调用偏慢**：`npx` 需要解析包并完成握手，冷启动可能要十几秒；服务端 DSL 对大图层的返回也慢，所以单次工具调用超时放宽到了 180 秒。
- **工具名有双前缀**：上游把工具名本身写成了 `mcp__getDesignSections`，接进来后是 `mcp__mastergo__mcp__getDesignSections`，不影响调用。
- **服务端指令较长**：连接成功时会附带一段 DSL 工作流说明，会占用一部分上下文。
