# Trellis 工作流状态

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/trellis-workflow-state/README.en.md)

这个私有 bundle 为每轮父对话注入当前 Trellis 工作流状态，并给活跃的 Trellis 工程提供
一个本地 `trellis_dispatch` 工具，用于 implement、check、research 三种角色派发。

## 生效条件与安全约束

只有 `.trellis/workflow.md` 和 `.dsh/skills/trellis-start/SKILL.md` 同时存在时，bundle
才生效。任务指针在真实的 `.trellis/tasks` 目录下解析；缺失的路径、或软链指向该目录之外
的路径，都会被拒绝。被派发的子会话必须使用与父会话同一个真实 Trellis 根下的已存在
目录，所以嵌套的 Trellis 工程无法悄悄顶替父会话的工作流。

只有存在有效任务且本地 `spawn` 可用的父会话才会看到派发工具。派发前会复查任务，
任务已切换或消失时停止。子会话只在首轮首步接收一次简报，使用派发时绑定的任务；
后续消息不会切换角色。支持新版 DSH 的父会话中继消息和旧版的直接提示。

## 配置

bundle 的默认值：启用、工作流注入上限 4000 字符、角色简报启用、角色上下文预算 12000
字符。状态按原文显示，`{{示例}}` 不会变成模板变量。状态上限包含首尾标签和省略号；
角色预算是软性的：必要时整条清单条目会被省略，但清单里的一行绝不会被从中间切断。

## 本地开发

源码就跟踪在本仓库里。在 profile 的本地 `link:` 方式下，普通的源码改动在插件行重载时
就会生效。清单或 patch 的改动可能需要按运行中的插件管理器所提示的方式重载或重启；本文
不承诺所有 DSH 构建都支持自动热重载。

用 DSH 内置的 Node 跑聚焦测试：

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test trellis-workflow-state/test/plugin.test.js
```

这些测试不需要安装依赖、不需要联网，也不需要改 profile。

更完整的说明见[中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/trellis-workflow-state/docs/DETAIL.zh.md)
或 [English guide](https://github.com/Angry3D/dsh-plugins/blob/main/trellis-workflow-state/docs/DETAIL.en.md)。
