# 数据源适配器

当前注册 13 个数据源：DeepSeek（API Key 与 Harness 账号登录）、z.ai（Coding Plan 与 API Key 余额）、Kimi/Moonshot、OpenCode Zen Go、Sub2API、New API（API Key 额度与访问令牌账户钱包）、OpenAI（普通 API Key 仅说明余额查询限制，显式 `admin` 模式查询组织本月已报告消费，不是余额）、火山引擎（Volcengine）、OpenRouter、SiliconFlow、MiniMax（套餐与 Admin 按量余额）、StepFun（按量与 Step Plan）以及 Xiaomi MiMo（按量与 Token Plan）。用户排查见 [排查指南](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/troubleshooting.md)，代码入口见 [架构](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/architecture.md)，未验证项见 [待办](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/backlog.md)。本文随包分发（相对链接只指向同包文件，其余指向仓库 URL）。

## HTTP 来源契约

[UsageSource](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/sources/types.ts) 定义 `id`、`modes`、`credentialRefs`、可选 `secretRefs`、`defaultBaseUrl`、可选 `officialOrigins`（额外官方区域 origin，与 `defaultBaseUrl`/`fallbackRequests` 的 origin 取并集进入目录 `officialOrigins`）、`request`、可选 `fallbackRequests`、可选 `fixedBaseUrl`、可选 admin 元数据（`adminEditableBaseUrl` / `adminOfficialOrigins` / `adminRequiresUserId`）及 `parse`。`request` 纯构造 `url`/`headers`，`parse` 纯解析；网络请求由 [read.ts](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/read.ts) 统一执行，单请求默认 15 秒超时。

`UsageRequest` 除 `url`/`headers`/`redirect` 外可选 `method`（`GET`/`POST`，缺省 GET）与 `body`（固定非敏感字符串，如火山套餐的 `{}`），由 `read.ts` 统一携带并强制 `redirect: 'error'`。

`RequestInput` 字段除 `mode` / `apiKey` / `secret` / `baseUrl` / `pinnedBaseUrl` / `now` 外，还包括可选 `userId`（非密钥的数字账户用户 ID，配 `admin` 凭据使用）、可选 `variant`（区分同 source+mode 下的不同产品实例，如火山 `coding`/`agent` 套餐）与可选 `requestUrl`（Host 在尝试镜像候选时传入的实际请求 URL；区域镜像币种不同的来源据此判定实际响应站点币种，而非只看初始 `baseUrl`）。

多请求流程（OpenAI Costs 分页、New API 多步读取）通过 `readUsage` 内的共享截止时间 `fetchPage` 通道执行，复用同一套 `redirect: 'error'`、1 MiB 上限、超时与取消检查；最终仍调用纯解析器合并结果。任一步失败或取消都不会把中间字段拼成伪读数。

网络与解析统一规则：

- **重定向**：所有来源请求统一强制 `redirect: 'error'`，不跟随任何 HTTP 重定向。
- **响应体上限**：最大 1 MiB（`1_048_576` 字节）。`Content-Length` 超限时不读取 body 直接抛错；无 `Content-Length` 或声明偏小时按 `arrayBuffer()` 实际字节数校验。超限为 `parse` 类固定文案 `Response body too large`。
- **错误分类**：HTTP 401/403 归 `auth`；HTTP 其他非 2xx 归 `http`；`JSON.parse` 语法错误归 `parse`，详情固定为 `Invalid JSON response`（**不带 V8 原始报错里的响应体片段**）；body 读取中断/超时归 `network`。保留成功值时由刷新层对 AK/SK 做替换脱敏作为第二道保护。
- 仅未固定端点且适配器声明了镜像时才尝试备用请求。无有效金额/窗口抛 `SourceError`，不以伪造零覆盖成功值。金额按官方字段主单位解析。

`requiresApiKey` 字段本身不会增加免密钥读取能力。HTTP 来源仍需完成凭据解析；DeepSeek 账号模式使用下面单独的宿主服务通道。

## 字段语义

New API 两行中的 `{base}` 为实例基础地址（保留子路径前缀如 `/newapi`，去末尾斜杠与末尾 `/v1`，拒绝官方 `api.openai.com`）；其余 `{origin}` 为 scheme+host 或 origin 基地址。

| 来源/模式 | 请求与鉴权 | 归一化语义 |
|---|---|---|
| DeepSeek 账号 | `deepseekAccount.getBalance(client)`；不构造 HTTP、不读取 API Key | `value` 为充值钱包，`bonusWallets` 为赠送钱包；同币种求和，保留 `toppedUp`/`granted`，优先有余额/CNY |
| DeepSeek API Key | GET `{base}/user/balance`，Bearer | 多币种 `balance_infos`；优先有余额/CNY，保留赠送/充值拆分；非法 `total` 跳过，无有效行报 `parse` |
| OpenRouter | GET `https://openrouter.ai/api/v1/credits`（主请求）与 `https://openrouter.ai/api/v1/key`（补充请求），Bearer；宿主只传路由端点的 origin（`https://openrouter.ai`），路径自带 `/api/v1`；显式端点覆盖仍带 `/api` 或 `/api/v1` 时先折回 origin 再拼接，路径前缀镜像保留前缀 | 主请求：账户级 credits 剩余 `total_credits − total_usage`，1 credit = 1 USD，单条 `USD` 余额，无赠送拆分；负余额如实保留（账户为负时 OpenRouter 对请求回 402）；兼容旧拼写 `limit_remaining` 或 `limit − usage`，三者皆缺报 `parse`。补充请求只取 `data.free_model_daily_requests.used/limit`，归一为 `free-day` 窗口（原始 `used`/`limit` 计数 + `usedPercent`，`resetsAt` 为下一个 UTC 0 点）；该响应的其余字段（`creator_user_id`、`workspace_id` 等身份字段）在 Host 侧丢弃，不进入读数或 RPC；补充请求失败或无法解析时仅省略该窗口，主余额读数照常保留 |
| 火山引擎余额（`volcengine: api`） | 固定 GET `https://billing.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01`，火山 V4 HMAC-SHA256 签名（AK 在 `Authorization` `Credential` 中，SK 只参与 HMAC 派生不进 URL）；`fixedBaseUrl: true` | 账户余额：`AvailableBalance` 优先、缺失回退 `CashBalance`；`CashBalance` 与总额不同时给 `toppedUp`；`Currency` 默认 `CNY` |
| 火山方舟套餐（`volcengine: coding-plan`） | 固定 `POST https://open.volcengineapi.com/`（query 为排序后的 `Action=GetCodingPlanUsage` 或 `Action=GetAFPUsage`，及 `Version=2024-01-01`），body 固定 `{}`，`content-type: application/json`；V4 签名 service `ark`、region `cn-beijing`、`SignedHeaders=content-type;host;x-content-sha256;x-date`（已过 `volc-sdk-golang` 官方向量校验），`redirect: 'error'` | 按 `variant` 区分（纳入实例键与缓存身份）：`coding`（默认）读 `Result.QuotaUsage[]`（`Level` `session`/`weekly`/`monthly` → `5h`/`7d`/`30d`，`Percent` 为 0..100 **已用** 直接 `clampPercent` 一位小数，`ResetTimestamp` 为秒转 ms；跳过 `daily` 等未知档）；`agent` 读 `Result` 的 `AFPFiveHour`/`AFPWeekly`/`AFPMonthly`（跳过 `AFPDaily`；`Percent` 优先，否则 `Used/(Quota??Total)` 且分母 >0；重置取 `ResetTime` 回退 `ResetTimestamp`，兼容毫秒/秒/ISO 字符串）。检查 `ResponseMetadata.Error`（兼容顶层 `Error`），只带白名单 `Code` 不回显 `Message`；无有效窗口（如未订阅该套餐）抛 `parse` 不伪造 0 |
| z.ai Coding Plan | `/api/monitor/usage/quota/limit`，Key | 国内/国际端点与错误信封（`msg` 截断至 ≤200 字符）；保留 5h/7d 已用百分比，跳过无效窗口 |
| z.ai API 余额（`api`） | GET `{origin}/api/biz/account/query-customer-account-report`，Bearer Key；未固定端点支持国内/国际镜像 | `availableBalance` 优先，缺失回退 `balance`；`success: false` 走 `errorEnvelope`（code 1000 归 `auth`）；币种按实际响应 origin（`bigmodel.cn` → CNY，`api.z.ai` → USD）或响应 `data.currency`；自动模式仍默认 `coding-plan` |
| Kimi Code | GET `https://api.kimi.com/coding/v1/usages`，Bearer；区域镜像 | `usages` 比例池或旧 `usage/limits` 计数；支持 5h/7d/月总/编程月；仅显示实际返回窗口 |
| Moonshot | GET `{base}/v1/users/me/balance`，Bearer | `available_balance` 单位为人民币元，不按数值大小推测分/元 |
| OpenCode Zen Go | GET `{base}/zen/go/usage`，Bearer 及浏览器 UA | `rolling`/`weekly`/`monthly` 归一为 5h/7d/30d；`percent` 已是 0–100 |
| OpenAI Admin | 固定 GET `https://api.openai.com/v1/organization/costs`，独立手动 Admin Bearer，`redirect: 'error'` | 整个组织当前 UTC 月已报告 USD 消费，分页完整成功后才发布；`null` 区别于明确零，非余额 |
| Sub2API | GET `{base}/v1/usage`，Bearer；需实例地址 | Key 配额/余额与实例实际返回的订阅窗口；不把无限值当可用金额 |
| New API Key 额度（`api`） | 推理 Key Bearer GET `{base}/dashboard/billing/subscription` 与 `/dashboard/billing/usage`；根路径 404 时整对重试 `/v1/dashboard/billing/...`（401/其他错误不换前缀）；`redirect: 'error'` | 剩余 = `hard_limit_usd − total_usage / 100`（USD，负值如实保留）；`hard_limit_usd >= 1e8` 视为 Key 无上限，返回 `tokenUsage` 已用金额而不伪造余额；两个请求缺一不可，不单独把限额当余额 |
| New API 账户钱包（`admin`） | 先公开 GET `{base}/api/status`（失败降级默认单位），再 GET `{base}/api/user/self`（`New-Api-User: userId` + 裸 accessToken，401/403 时以 `Bearer ` 重试一次）；均需纯数字 `userId`（`/^\d{1,20}$/`）与站点 `baseUrl`；官方 `api.openai.com` 硬拒绝 | `amount = quota / quota_per_unit × usdRate`；`quota_display_type === 'CNY'` 时 `currency = CNY`、`usdRate = usd_exchange_rate`（缺省 1），否则 `USD`、`usdRate = 1`；缺 `quota` 或 `userId` 非纯数字不发请求或报 `parse` |
| SiliconFlow（`siliconflow`） | GET `{origin}/v1/user/info`，Bearer Key；`.cn` ↔ `.com` 未固定端点镜像 | `totalBalance` 优先、回退 `balance`（缺失报 `parse`，不伪造 0）；币种按响应 `currency` 或实际请求 origin（`.cn` → CNY，`.com` → USD） |
| MiniMax 套餐（`minimax: coding-plan`） | GET `{base}/v1/api/openplatform/coding_plan/remains`，Bearer（国内 `api.minimaxi.com`，国际 `api.minimax.io`；未固定时镜像） | `sk-api-` 按量 Key 发请求前抛 `config` 拒绝；取 `model_remains` 中 `model_name === 'general'`；5h 为 `100 − current_interval_remaining_percent`，周桶仅 `current_weekly_status` ∈ {1, 2} 时取 `100 − current_weekly_remaining_percent`；`base_resp.status_code ≠ 0` 只带数字码报 `http`，不回显 `status_msg` |
| MiniMax 按量余额（`minimax: admin`） | GET `{officialOrigin}/v1/admin/balance`，Bearer Admin Key，`redirect: 'error'` | `available_amount`（可为负）与 `currency`（缺省按官方 host 定 CNY/USD）；origin 强制限定 `adminOfficialOrigins`（`api.minimax.cn` / `api.minimax.io`）白名单 |
| StepFun 按量（`stepfun: api`） | GET `{origin}/v1/accounts`，Bearer；`.com` ↔ `.ai` 镜像 | `balance` 主金额，`total_cash_balance` / `total_voucher_balance` 映射充值/赠送拆分；币种取响应 `currency` 或按响应 origin（`.com` → CNY，`.ai` → USD，海外币种见待办） |
| StepFun Step Plan（`stepfun: coding-plan`） | GET `{origin}/step_plan/v1/usage`，Bearer（按 origin 拼接，忽略路径前缀重复） | `schema_version` 仅支持 1；`family === 'coding'` 取 `quota.windows` 中 `limited === true` 的 `five_hour`/`weekly`（0..100 `used_percent` → `5h`/`7d`）；`family === 'token'` 聚合 `credit_buckets`（subscription 优先于 topup）为 `credits` 窗口；`none` 或空窗口报 `parse` |
| Xiaomi MiMo（`mimo`） | `fixedBaseUrl: true`：按量固定 `https://api.xiaomimimo.com/v1/platform/balance`，Token Plan 固定 `https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan`，均 Bearer | 按量按 `total_available − (frozen_balance ?? 0)` 解析 `balance_infos` 并优先非零 CNY（不填拆分以免含授信字段失真）；Token Plan 取 `quota.total_credits`（>0）与 `used_credits`（或 `total − remaining_credits`）算 `credits` 窗口百分比，`period.end_at` 无时区串按 UTC 解析；`auto` 对 `token-plan` 官方 origin 选套餐，其余 `api` |

厂商语义优先依 [DeepSeek 官方余额接口](https://api-docs.deepseek.com/api/get-user-balance) 与 [Moonshot 官方余额定义](https://platform.kimi.com/docs/api/balance.md)。Kimi 契约与兼容样本见 [实现](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/sources/kimi.ts) 和 [源测试](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/tests/sources/kimi.test.ts)；火山签名已知向量与解析测试见 [volcengine.test.ts](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/tests/sources/volcengine.test.ts)。

## 火山引擎签名与凭据规则

- **签名结构**：SignedHeaders 固定为 `host;x-content-sha256;x-date`（GET 无 body，不含 `content-type`），空 body SHA-256 固定参与 `x-content-sha256`；参数按 key 排序并用 RFC 3986 编码（`uriEncode` 只放行 unreserved 字符，空格编为 `%20`，UTF-8 逐字节大写 `%XX`）；Region `cn-north-1`、Service `billing`，派生链 `HMAC-SHA256` → 日期 → Region → Service → `request`。
- **AK/SK 凭据引用**：AK 来自 `credentialRefs`（默认 `VOLC_ACCESS_KEY`）+ 可选 `apiKeyRef` 覆盖；SK 来自 `secretRefs`（默认 `VOLC_SECRET_KEY`）+ 可选 `secretKeyRef` 覆盖。候选顺序为显式 ref 在前、默认 ref 在后。所有取出的值统一 `.trim()` 后判非空；缺任一把钥匙不发起 HTTP 请求。`VOLCES_API_KEY` 推理 Key 永远不进入 AK 候选。
- **就绪状态**：`CredentialDescription.configured` 对签名源只有在 **AK 与 SK 同时配置**时才为 `true`；`secretCandidates` 列出按顺序探测的 SK 候选状态，`secretRef` 是解析到的 SK 引用名，`secretMissing` 表示没有任何 SK 候选配置（客户端高级区据此提示“Secret Key 未配置”）。
- **错误包络**：火山接口业务错误也返回 HTTP 200。只有 `ResponseMetadata.Error` 存在且 `Code` 为非空字符串时才算业务错误；详情只带匹配 `^[A-Za-z0-9._-]{1,64}$` 的 `Code` 本身（不匹配则用 `Error`），不回显 `Message`。`AUTH_CODES` 匹配 `auth`（如 `SignatureDoesNotMatch`、`AccessDenied`、`InvalidAccessKeyId`），其余业务码归 `http`。

## 来源自动识别与自定义网关

`suggestSourceId` 顺序：官方精确 OpenAI 端点（`api.openai.com`）→ 精确路由 id 集合（火山 `volces`/`volcengine`、小米 MiMo 精确 id，以及 SiliconFlow / MiniMax / StepFun 各自的精确官方路由 id 集合，大小写不敏感）→ **已知精确官方域名 `HOST_HINTS`**（含 Sub2API 已知域名、OpenRouter、DeepSeek、z.ai、Kimi/Moonshot、OpenCode、火山、SiliconFlow、MiniMax、StepFun 与小米 `xiaomimimo.com`；优先于非精确子串提示，避免 `glm-4`/`minimax-m2` 路由配在 `openrouter.ai` 时被误抢）→ 非精确 `PROVIDER_HINTS` 子串提示（网关 `sub2api`、`newapi`（匹配 `/new[-_]?api/`，含 `new-api`/`new_api`）、`openrouter` 在前，老源 `zai`、`kimi`、`opencode`、`deepseek` 在后；`sub2api` 等中转名中的模型厂商子串不改变网关归属）→ 仅在未提供 `baseUrl` 时的 `openai`/`openai-official` → **`undefined`**。

- 未知自定义 OpenAI 兼容网关返回 `undefined`，不再默认猜成 Sub2API；需要 Sub2API 时在设置页手动选 `Sub2API` 来源（或通过 `sub2api` 路由 id / 已知 Sub2API 域名命中）。
- New API 同理：没有统一域名可匹配，**不会**自动套到未知自定义网关；需要手动选择 `New API` 来源，或路由 id 明确含 `newapi`/`new-api` 时才自动建议。小米 MiMo 因 `fixedBaseUrl` 固定打官方域名，自动识别只认精确路由 id（`mimo`/`xiaomi-mimo`/`xiaomimimo`/`mimo-token-plan`/`xiaomi-mimo-token-plan`）或官方 `*.xiaomimimo.com` 域名（模糊 `mimo-relay` 不自动绑定），手动选择时固定查官方；`token-plan` 官方 origin 选择 `coding-plan`，其余默认 `api`；`zai` 因套餐与按量共用域名，`auto` 保持 `coding-plan`。

**镜像与凭据归属统一边界**：所有声明了区域镜像的非固定源（`zai`、`siliconflow`、`minimax` 套餐、`stepfun`）只在 `baseUrl` 缺失或属于其官方区域 origin 时允许回退另一官方区域镜像；当 `baseUrl` 是非官方自定义 origin（如第三方中转）时，`fallbackRequests` 一律返回空，**绝不把凭据回退发往官方域名**。此外 Host 组装 `preferredRefs` 时按实际请求 origin（`fixedBaseUrl` 源取其默认官方 origin）与 provider 声明 origin 比对（provider 未声明 `baseURL` 时声明 origin 回退为目标 origin，保留其 `apiKeyEnv`），第三方 origin 声明的 `apiKeyEnv` 不会被借去请求固定官方主机，已声明但缺值的 `apiKeyEnv` 也不会退回默认密钥。
- 火山源不因路由 id 含 `doubao` 自动命中（避免 `doubao-relay` 中转路由显示本机火山官方余额）；官方 `ark.cn-beijing.volces.com` 端点可通过域名提示命中 `volcengine`。火山 `auto` 模式分流：端点 pathname 以 `/api/coding` 或 `/api/plan` 开头（或路由 id 含 `coding`/`agent-plan`/`afp`）选 `coding-plan`，普通 `/api/v3` 选 `api`；套餐 `variant` 由 pathname（`/api/plan` → `agent`，`/api/coding` → `coding`）或路由 id 决定。由于 `variant` 参与实例键哈希，Coding Plan 与 Agent Plan 各自拥有独立实例 target；签名源（`secretRefs` 非空）忽略 profile `apiKeyEnv` 作为实例区分维度，保持 `volcengine:api` 简洁键。手动选择 `volcengine` 来源时固定查询官方接口。

## OpenAI Admin 本月消费

仅 provider 显式 `mode: 'admin'` 且有效来源为 `openai` 时启用；独立 `adminKeyRef` 映射到内部目标，不继承 source/provider 的 `apiKeyRef`、推理环境引用或默认 Admin 名称。普通模式继续不可查询余额。组织 owner 创建 Admin Key，建议最小只读 Usage 权限；403 不触发提权。

固定 GET `https://api.openai.com/v1/organization/costs`、Bearer、`redirect: 'error'`；不接受任何网关、端点、HTTP、端口、镜像或项目过滤。一次读取只捕获一次注入时钟：`start_time` 是当前 UTC 月初秒，`bucket_width=1d`，省略 `end_time` 以免排除当天桶；返回桶仍须符合捕获时钟和月份校验。分页最多 64 页，整次查询受一个总超时约束。

契约依据：[Costs reference](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs.md)、[Admin keys](https://help.openai.com/en/articles/9687866-admin-and-audit-logs-api-for-the-api-platform)。真实组织账单总额对账仍需用户在自有账号下核对，不由 fixture 代替。

## DeepSeek Harness 账号与 API Key

自动识别 `deepseek-account → deepseek:account`、`deepseek-official → deepseek:api`。账号模式忽略 API Key ref 与余额端点覆盖，无服务或无登录时不回退。Host 通过 `getPlatformSession()` 的 issuer/token 摘要隔离身份，原始 token 不进入通用 Key 字段、RPC、配置或错误详情；读取前后复核身份，签出事件清缓存。契约参考 [官方账号服务文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/credentials/deepseek-account-platform/README.md)。

## 增加或修改来源

1. 核对官方接口、鉴权、单位和错误形状；未文档化契约标明来源与不确定性，fixture 去除账户信息。
2. 在 [sources](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/sources/index.ts) 注册（可参考 [模板](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/sources/_template.ts)）；模式必须是来源确实支持的读数。`request` 与 `parse` 返回/抛出错误时避免拼接密钥、服务端 `Message` 或原始 `SyntaxError.message`。
3. 如需自动发现，更新共享 provider/source 规则并测试命名冲突；新模式或新目录字段同步 `src/shared/rpc.ts`/`display.ts` 类型、Host `typert.ts` zod schema 与 Client `contribution.ts`。
4. 覆盖实际装配链、非法字段/真实 0、身份切换与失败；保证凭据描述（`describeCredentials`）和读取（`resolveApiKey`/`resolveSecret`）采用同一候选顺序，并用真实 `service.describeCredentials()` 输出对 `credentialReportSchema` 做往返测试。
5. 按 [开发流程](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/development.md) 执行 `npm run verify` 与 `npm run smoke:runtime`；更新双语 README、当前文档与 Changelog，未做的真实验收写入待办。完整根目录说明见 [README](../README.md)。
