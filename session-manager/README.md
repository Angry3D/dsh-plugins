# 会话管理

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/README.en.md)

一套 Host 例程，两个入口：归档、恢复、永久删除会话——删除时连同从所选会话委派出去的
所有子会话一起删。

- **会话行菜单 —— 永久删除。** 在会话行的「…」菜单里，*已归档*的会话会多出一条破坏性
  操作。普通对话不受影响。
- **设置 → 会话管理。** 一个列出全部会话的整页：按名称、工作空间和状态筛选，对选中的
  多条批量归档、恢复、删除，逐行显示批量进度。

## 删除实际做了什么

只有已归档的会话能删，而且这道检查跑两遍：Client 一次，Host 再一次。有轮次正在跑的
会话会被拒绝；只是从本轮早些时候驻留着的会话照常删除。

删除按子会话优先的顺序移除整棵树，遇到第一个失败就停下，这样父会话和没被碰到的后代
仍然可查，而不是变成孤儿。随后每个被移除的会话会从 Host 解除挂载、丢掉它的投影缓存
检查点、释放它的工作空间账目。确认对话框会列出确切的标题；该操作不可撤销。

## 退役失败之后

一个无法安全退役的驻留会话会把整棵树围起来：在 DSH 重启之前，恢复、模型步骤和进一步
删除都会被拒绝。这是有意的——重试绝不能跳过某个文件已删、但内存里还活着的子会话。
不要通过重载或禁用本插件来绕过这道围栏。

## 开发

在仓库根目录执行，不需要安装任何东西，也不用起服务：

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test session-manager/test/host.test.mjs session-manager/test/client.test.mjs
```

Host 测试跑的是模拟的文件和 registry / Agent 生命周期，从不删除真实会话。与所装 DSH 的
兼容性，包括本插件依赖的私有退役方法，记在
[中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/docs/DETAIL.zh.md)
或 [English guide](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/docs/DETAIL.en.md)
的「限制」一节里。
