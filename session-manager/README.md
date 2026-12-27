# 会话管理

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/session-manager/README.en.md)

在 **设置 → 会话管理** 中按名称、工作空间和归档状态筛选会话，批量归档、取消归档或永久删除，逐条查看进度。也可以通过已归档会话的「…」菜单发起删除。

插件 0.2.1 适用于 DSH `>=0.4.0-rc.1 <1.0.0-0`。从本地安装时，在 **插件 → 添加插件** 中选择本目录。

## 删除前请确认

**永久删除无法撤销。** 只有已归档的会话才能作为删除起点。确认后，DSH 还会一并删除其子代理会话和侧边对话，即使它们未归档。普通分支和回退分支不会随父会话删除。

插件先检查这些会话是否仍在运行；发现活动或无法确认时拒绝删除。通过检查后，插件调用 DSH 的 `workspaceRegistry.deleteSession`，不再直接操作会话目录或缓存。缺少删除能力时仍可筛选、归档和取消归档。

部分失败不会回滚已完成的删除。请刷新并核对剩余会话后再重试。详见[中文详情](docs/DETAIL.zh.md)或 [English guide](docs/DETAIL.en.md)。

## 开发

在仓库根目录执行，不需要安装任何东西，也不用起服务：

```bash
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test session-manager/test/*.mjs
```

测试使用隔离数据，不删除真实会话。
