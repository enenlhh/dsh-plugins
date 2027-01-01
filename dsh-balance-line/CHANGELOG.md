# 更新日志（Changelog）

本文件记录 `dsh-balance-line` 的变更。安装与使用见 [README](./README.md)。

格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## [Unreleased]

## [0.1.4] - 2027-01-01

### 修复

- 在合并查询前统一核对供应商地址和凭据来源。供应商缺少地址时仅通过内置默认地址判断同源。另填的自定义地址需要同源凭据或显式绑定。原生 DeepSeek 与其他路由使用不同凭据时分别显示各自余额。
- New API 的继承地址和手填地址保留相同的站点子路径。火山方舟按 AK/SK 引用和套餐种类合并请求，Agent Plan 仅跳过配额数值明确不大于 0 的档位（空/null 容量不影响有效百分比）。
- 原生 DeepSeek（`llm-deepseek`）自定义 `baseURL` 纳入与客户端共享的端点提示并参与同源核对，代理专用 `apiKeyEnv` 只发往其声明的接口地址；供应商未填 `baseURL` 时按已解析模式的默认 origin 判断同源，显式修改模式不会误拒其 `apiKeyEnv` 并退回默认凭据。
- 按流累计响应字节数，超过 1 MiB 时取消读取，即使响应没有提供长度。

## [0.1.3] - 2026-12-31

### 新增
- 火山引擎（`volcengine`）新增 `coding-plan` 套餐额度模式，支持**方舟 Coding Plan**（`GetCodingPlanUsage`）与 **Agent Plan**（`GetAFPUsage`）的 5h / 7d / 30d 已用百分比与重置倒计时，与原有 `api` 账户余额模式并存；同一账号同时订阅两种套餐时各自作为独立实例目标查询和缓存，互不覆盖。
  - 接口：固定控制面网关 `POST https://open.volcengineapi.com/?Action=...&Version=2024-01-01`，火山 V4 HMAC-SHA256 签名（service `ark`，body `"{}"`，content-type `application/json`），签名实现通过 `volc-sdk-golang` 官方已知测试向量逐字节校验；只用控制台 AK/SK，绝不使用推理 API Key，`redirect: 'error'`。
  - 自动与手动模式选择：`auto` 下模型端点路径含 `/api/coding` 或 `/api/plan`（或路由 id 含 `coding`/`agent-plan`/`afp`）自动进入套餐模式；普通 `/api/v3` 或 `volces` 路由仍保持账户余额。套餐种类按端点路径（`/api/plan` → Agent Plan，`/api/coding` → Coding Plan）或路由 id 区分；未订阅对应套餐导致无有效窗口时如实报错，不伪造零百分比。
  - 传输与契约：`UsageRequest` 支持可选 `method`/`body`（POST 固定非敏感 body）；RPC `endpointHints` 改为 origin + pathname（仍剥离 userinfo、query 与 hash），`ProviderResolution`/`UsageTarget`/`RequestInput` 支持可选 `variant` 并纳入实例键与缓存签名。

### 修复
- 设置页固定端点提示原先写死火山余额接口域名（对 `fixedBaseUrl` 的其它源如 MiMo 也会误显），现按当前模式显示真实固定的官方接口地址。

## [0.1.2] - 2026-12-31

### 新增
- 新增 5 个数据源：**New API**（协议级源）、**SiliconFlow**、**MiniMax**、**StepFun**、**Xiaomi MiMo**；内置数据源由 8 个增至 **13 个**，`source+mode` 查询模式由 11 种增至 **21 种**。
- 现有 `zai` 新增 `api` 余额模式（`GET {origin}/api/biz/account/query-customer-account-report`，`availableBalance` 优先，区域镜像与币种跟随实际响应 origin）；`auto` 默认模式保持 `coding-plan` 不变。
- New API 提供两种明确模式：
  - `api`（界面显示「API Key 额度」）：用推理 Key 查询 `/dashboard/billing/subscription` 与 `/dashboard/billing/usage`（根路径 404 时自动尝试 `/v1` 前缀），显示当前 Key 剩余额度；当 Key 无上限（`hard_limit_usd >= 1e8`）时如实显示已用金额而非伪造余额。不会把 `hard_limit_usd` 单独当成余额显示（用量请求失败则整次失败）。
  - `admin`（界面显示「账户余额（访问令牌）」）：使用显式 `adminKeyRef`（系统访问令牌）与纯数字 `userId` 查询 `/api/user/self` 账户钱包；先读公开接口 `/api/status` 校准 `quota_per_unit` 与人民币汇率（`quota_display_type` / `usd_exchange_rate`），严格校准要求：支持 USD 和带有效 `usd_exchange_rate` 的 CNY；校准接口失败、缺汇率或 CUSTOM/TOKENS 等模式时不猜测币种，整次失败并保留同身份上次成功值标陈旧；访问令牌兼容裸写与 `Bearer ` 两种 `Authorization` 格式（HTTP 401/403 或 HTTP 200 未登录类错误信封自动以 `Bearer ` 重试一次）。请求基地址保留子路径前缀、剥离 query/hash，支持子路径部署。
- MiniMax 支持套餐窗口（`coding-plan`，5h / 7d，自动过滤无周限额与 `general` 以外的模型桶）与按量余额（`admin`，`/v1/admin/balance`）；套餐模式遇到按量 Key（`sk-api-` 前缀）在发请求前直接拒绝，避免「剩余 100%」假读数。
- StepFun 支持按量余额（`/v1/accounts`）与 Step Plan 套餐（`/step_plan/v1/usage`，兼容 coding 5h/7d 窗口与 token 积分桶）。
- Xiaomi MiMo 支持按量余额（固定 `api.xiaomimimo.com/v1/platform/balance`）与 Token Plan 积分窗口（固定 `token-plan-cn.xiaomimimo.com/v1/platform/token_plan`，周期结束时间按 UTC 解析）；固定官方 origin，忽略自定义端点。

### 变更
- `admin` 模式从 OpenAI 专用泛化为通用的「管理密钥模式」：只解析显式 `adminKeyRef`、自动模式永不选择、不继承推理 Key；OpenAI 仍固定官方 `api.openai.com` 查组织月消费，MiniMax 限定官方域名白名单（`api.minimax.cn` / `api.minimax.io`）查按量余额，New API 发往用户指定的站点 origin。
- 目标与快照的归属单位由「数据源 + 模式」升级为「账户实例」：默认官方 origin 且凭据来源为默认 ref 时仍使用 `source:mode` 键；自定义基地址（含子路径）、显式凭据 ref 或供应商声明了非默认 `apiKeyEnv` 时使用带确定性短哈希后缀的实例键（`keyEnvs` 凭据名以纯 ref 字符串随 RPC 同步给浏览器用于一致性计算，不含密钥值）。

### 修复
- 修复多个指向同一 `source+mode` 的不同网关（或同网关不同凭据）合并成一个目标后互相串读余额、串报凭据状态的问题：不同中转站现在各自查询、各自缓存，切换到哪个 provider 的模型就显示哪个账户的读数；同一 origin 同一凭据来源仍合并为一个目标。
- 修复路由 id 含模型厂商子串（如 `glm-4`、`minimax-m2`）配在 OpenRouter 等已知官方域名上时被模糊 id 子串抢判的问题：已知精确官方端点域名 `HOST_HINTS` 优先于非精确路由子串提示；新接入的 SiliconFlow、MiniMax、StepFun、MiMo 采用精确官方路由 id 集合识别。
- 修复 z.ai 等镜像来源在第三方自定义 origin 失败后把 owner 的 Key 回退发往官方镜像站的风险：所有带区域镜像的非固定源在非官方自定义 origin 上只请求该 origin 本身、不再回退官方镜像；Host 组装 owner 凭据候选时按实际请求 origin 与 provider 声明 origin 严格比对（profile 省略 `baseURL` 时回退目标 origin），第三方 origin 声明的凭据名不会借给固定官方主机。
- `targetSignature` 补上此前遗漏的 `secretKeyRef` 与新增 `userId` 比较；UTC 月份失效只作用于 OpenAI 组织月消费，不再让 MiniMax/New API 钱包在跨月时丢失旧读数。
- 修复 StepFun Step Plan 多积分桶聚合误用首桶百分比的问题；MiniMax `admin` 将国内套餐默认域名 `api.minimaxi.com` 映射到国内按量接口 `api.minimax.cn` 而非国际站；设置页 `userId` 非数字校验仅在 `userId` 输入框可见时阻止保存（切走模式后隐藏草稿不再锁死全局保存）；`userId` 兼容设置文件中的整数字面量。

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
[0.1.2]: https://github.com/enenlhh/dsh-plugins/commits/main/dsh-balance-line
[0.1.3]: https://github.com/enenlhh/dsh-plugins/commits/main/dsh-balance-line
[0.1.4]: https://github.com/enenlhh/dsh-plugins/commits/main/dsh-balance-line
