# 请求读数

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.en.md)

DeepSeek Harness 插件。输入框下方或对话顶部右侧的一枚胶囊，告诉你首字等了多久，以及现在是在等模型、执行工具，还是压缩上下文。

![最近请求面板：首字一列按档位上色，右侧是总用时和输出速度，测不出速度时显示破折号](https://raw.githubusercontent.com/Angry3D/dsh-plugins/main/request-meter/docs/preview.png)

上图是早期面板示例。**0.4.1** 移除了面板顶部的样本统计行，首字和 TPS 的计算方式不变。

- **请求中**先显示等待时间，首字到达后同时显示首字和总用时。连续重试从第一次进入重试开始计时。
- **工具和上下文压缩**单独显示阶段时长，不占请求行。步骤之间显示「处理中」。
- **空闲时**显示最近十次已结束请求的中位首字，悬停在胶囊上可查看有效样本数。全部没测到时显示「暂无首字」，仍可点开历史。
- **点击展开**查看失败、取消、中断和重试次数。TPS 的普通数字表示通过检查，`≈` 仅供参考，`—` 表示无法可靠测速。悬停可查看原因。

只使用 DSH 已加载的会话事件，不额外发请求，不另存读数。

## 安装

DSH 版本范围：`>=0.3.0-rc.1 <1.0.0-0`，包括后续 0.x 预发布版。已用 DSH `0.4.0-rc.2` 的模块和隔离数据运行自动化测试。

```bash
dsh plugin add @relaxcoder/dsh-request-meter
```

默认在输入框下方，无需配置即可使用。

## 选择显示位置

**插件管理 → 请求读数详情 → 显示设置** 里选 **输入框下方** 或 **对话顶部右侧**，点 **保存**。
也可以点开胶囊，按面板标题右侧的切换按钮一键换位。

## 更多

数字怎么量、颜色、限制和开发说明见[中文详情](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.zh.md)，
也有 [English guide](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/docs/DETAIL.en.md)。

## 许可证

MIT。
