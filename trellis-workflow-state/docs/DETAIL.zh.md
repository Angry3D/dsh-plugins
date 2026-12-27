# Trellis 工作流状态

一个机器级 DeepSeek Harness 插件，把两项 Trellis 行为做得更接近 Codex 体验：每轮用户输入的工作流状态快照，以及显式的 Trellis 角色派发。它只在用 `trellis init --dsh` 初始化过的工程里生效。

## 它做什么

| 能力 | 工作方式 |
| --- | --- |
| 工作流状态 | 在每个顶层轮次的第一个模型步骤读取一次 `.trellis/workflow.md`，然后通过 DSH 的动态运行时上下文快照暴露该轮状态。工具续跑复用同一份快照。 |
| Trellis 派发 | 增加 `trellis_dispatch` 工具，支持 `implement`、`check`、`research` 三种角色。它使用本地 DSH `spawn`，把当前任务路径和角色简报交给子会话，并把递归限制在一层。 |
| 普通子智能体 | 现有 `subagent` 工具保持不变，用于非 Trellis 派发。未标记的子会话不会收到 Trellis 角色简报。 |

## 工程门槛

从会话 cwd 向上找到的最近工程根目录里，必须同时存在：

- `.trellis/workflow.md`
- `.dsh/skills/trellis-start/SKILL.md`

工程查找从会话目录的真实位置开始。任务目录的真实位置必须在真实的 `.trellis/tasks` 目录下，而且任务容器本身也必须留在真实工程内。不存在的路径和指向外部任务的链接会被拒绝。任务自己的 `task.json` 和角色清单也必须位于该任务内。保持在这些边界内的链接可以正常使用。

只为 Codex 初始化的 Trellis 工程不会被改动。插件安装在本地 DSH profile 中；工程文件本身不会让 DSH 加载或执行插件代码。

## 工作流状态行为

每个顶层轮次的第一个 pre-step 会读取任务指针、`task.json` 和 `workflow.md`。插件会把结果缓存到该轮结束。DSH 的运行时上下文快照机制会避免重复发送未变化的内容，并在压缩后重新发送当前快照。后续轮次会读取最新的任务状态。

展示文本来自 `.trellis/workflow.md` 里的 `[workflow-state:<status>]` 块；插件不复制提示词文本。没有活动任务时使用 `no_task`；活动任务不可读时使用 `task_error`；找不到匹配的状态块时，用一段简短的通用兜底指向 `workflow.md`。

用户直接输入中包含配置的独立跳过关键词时，只会抑制该轮的 Trellis 状态。关键词通过 DSH 的 `js-yaml` 依赖从 `.trellis/config.yaml` → `prompt_injection.skip_keyword` 读取，默认是 `no-trellis`。

工作流状态按原文注入，`{{task_name}}` 等示例不会触发 DSH 的变量替换。`maxChars` 是硬上限，包含首尾标签和省略号。如果预算连带省略号的完整标签都放不下，本轮不注入状态。

## Trellis 角色派发

需要以 Trellis 角色执行的工作使用 `trellis_dispatch`：

- `implement` —— 完成限定范围内的任务修改，并运行相关检查。
- `check` —— 对照任务及其要求审查已完成的修改。
- `research` —— 调研并沉淀结论，不修改代码。

模型只在父会话有有效任务、且本地 `spawn` 可用时看到该工具。DSH 0.4 通过 `tools.include` 按 Agent 查询，在首个模型步骤之前就能判断。只读取工程标志和大小受限的任务元数据；同一会话序列的查询最多复用 100 毫秒。工具目录仍可列出名称供预设配置。旧接口使用 `when` 条件。真正派发时重新检查任务、目录和派发能力，不依赖显示缓存；检查期间切换或移除任务会中止派发。

派发正文的首行为 `trellis-role: <role>`，第二行为 `trellis-task: <任务真实路径>`。新版 DSH 中，插件核对中继消息的发送者是父会话，只解析实际任务文本，不在引用或后续消息中搜索标记。旧版 `prepareContinuable` 还支持直接提示和早期未绑定的角色标记。子会话只在首轮首步收到一次 `roles/<role>.md`、任务路径和适用的精选 JSONL 清单。派发后即使父会话切换或移除当前任务指针，已绑定的子会话仍使用原任务；绑定失效时不会改用另一个任务。

子会话工作目录必须存在，且属于与父会话相同的真实 Trellis 工程。普通子目录和工程内的目录链接可以使用；指向工程外的链接和嵌套 Trellis 工程会在启动子会话前被拒绝。`research` 有意不接收 `implement` 或 `check` 的清单。清单过大时只会省略完整条目；核心角色规则和任务路径会保留。

普通独立派发仍可使用通用 `subagent` 工具。不要把 Trellis 角色交给外部 Codex/Claude 子智能体 provider，因为那些子会话不会运行本 DSH 插件。

## 配置

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | Trellis 工作流上下文和角色简报的总开关。 |
| `maxChars` | `4000` | 工作流状态渲染后的最大字符数。 |
| `briefDispatchedRoles` | `true` | 是否为显式标记的子会话生成角色简报。 |
| `roleBudgetChars` | `12000` | 子会话角色简报的目标预算；角色规则和任务路径永远不会被截断。 |

## 本地源码与验证

源码由本仓库的 Git 管理。profile 已通过 `link:` 链接到该目录时，普通源码修改会在插件重新加载后生效，无需发布包。本地链接本身不保证实时热更新；修改 manifest 或 patch 时，以运行中的插件管理器返回的加载结果为准。包更名或移除可能使原有链接失效。

在仓库根目录运行回归测试：

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test trellis-workflow-state/test/plugin.test.js
```

测试使用临时工程和独立 Cordis 实例，核对 DSH 0.4 的真实工具注册表、模型步骤、内置 `spawn` 能力和上下文渲染器；旧版接口和中继消息用对应结构的测试数据。实际启动调用由测试替身接收，不启动真实子代理，也不安装 bundle。

## 限制

- 只在用 `trellis init --dsh` 初始化过的工程里生效；只为 Codex 初始化的 Trellis 工程不受影响。
- `trellis_dispatch` 需要活动 Trellis 任务和本地 `spawn` 子智能体 provider。
- 递归限制在一层。
- 文件或配置解析失败永远不会拒绝 Agent 轮次；此时派发器保持不可用，工作流状态行为和普通 DSH 工具继续工作。
