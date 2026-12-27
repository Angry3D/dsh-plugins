# 请求读数

**中文** · [English](https://github.com/Angry3D/dsh-plugins/blob/main/request-meter/README.en.md)

一个 DeepSeek Harness 插件：在输入框下方或对话顶部右侧放一枚读数胶囊，回答一个问题——
这次模型请求开头有多快？

![最近请求面板：首字一列按档位上色，右侧是总用时和输出速度，测不出速度时显示破折号](https://raw.githubusercontent.com/Angry3D/dsh-plugins/main/request-meter/docs/preview.png)

- **请求进行中** —— 先显示首字耗时，再转成累计总用时。
- **重试进行中** —— 显示已经等了多久，从第一次失败算起。
- **会话空闲时** —— 最近十次请求的中位首字耗时。
- **点击展开** —— 最近十次请求，每条带首字、总用时和 TPS。

## 安装

DSH 版本范围：`>=0.3.0-rc.1 <1.0.0-0`，包括后续 0.x 预发布版。已在 DSH `0.4.0-rc.1` 运行自动化测试。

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
