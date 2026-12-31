# 更新日志（Changelog）

本文件记录 `dsh-balance-line` 的变更。安装与使用见 [README](./README.md)。

格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## [Unreleased]

## [0.1.1] - 2026-12-31

### 新增
- OpenRouter 状态行在美元余额之外显示**每日免费模型请求次数**（已用/上限，如 `免费请求 14/1000`，重置倒计时指向 UTC 次日 0 点；窗口 id `free-day`）。数据取自 `GET /api/v1/key` 的 `free_model_daily_requests`，经 Host 只提取计数，响应中的身份字段不进入读数或 RPC。
- 来源契约新增 `supplements`：主读数成功后追加补充请求并合并；补充请求失败或无法解析时保留主读数。

### 修复
- `dsh-balance-line` 在 npm 页面上的 README 旧文案（“尚未发布到 npm”）随本版本更新为 npm 安装方式。

## [0.1.0] - 2026-12-31

首次发布。

### 新增
- 在 DSH 输入框上方显示当前模型供应商的余额、Coding Plan 套餐额度或 OpenAI 组织本月已报告消费。
- 数据源：DeepSeek（API Key 与 Harness 账号登录）、OpenRouter、火山引擎（Volcengine，控制台 AK/SK 的 V4 签名查询）、z.ai / GLM、Kimi / Moonshot、OpenCode Zen Go、Sub2API、OpenAI（Admin 模式显示组织本月已报告 USD 消费，不是余额）。
- 已识别的供应商默认使用“自动”模式，复用 DSH 已有凭据；也可在设置页手动指定来源与模式。
- 显示余额、已用百分比、重置倒计时与 SVG 进度环；阈值默认 `>=80%` 琥珀、`>=95%` 红，可调整或隐藏进度环。
- 同一有效身份下请求失败时保留上次成功读数并标记陈旧、年龄和原因；RPC 传输失败也会明确标出旧值。
- 悬停查看数据源、模式、重置时刻与余额构成；中英界面跟随 DSH 语言设置。
- 凭据边界：自动发现只读取目标供应商在同一 origin 声明的凭据，内置默认凭据名不会发给自定义 origin；签名源固定使用其声明的密钥对。
- 请求安全：所有余额请求拒绝重定向，响应体上限 1 MiB；错误详情不回显响应体片段、服务端 Message 或密钥片段。
- OpenRouter 账户 credits 余额：读取 `GET https://openrouter.ai/api/v1/credits` 的 `total_credits − total_usage`（1 credit = 1 USD，负余额如实显示）；兼容旧拼写 `limit_remaining` 或 `limit − usage`，皆缺按 `parse` 失败而非伪造零；路由 id 含 `openrouter` 或端点为 `openrouter.ai` 时自动识别。

### 限制
- 每个 `source+mode` 只保留一个目标（首个有效供应商），不支持同时并列展示多个独立账号的同一来源。
- 不做回合成本归因、价格目录、预算或历史账单。

[Unreleased]: https://github.com/enenlhh/dsh-plugins/commits/main/dsh-balance-line
[0.1.0]: https://github.com/enenlhh/dsh-plugins/commits/main/dsh-balance-line
[0.1.1]: https://github.com/enenlhh/dsh-plugins/commits/main/dsh-balance-line
