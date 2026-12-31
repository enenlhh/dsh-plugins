# 数据源适配器

当前支持 DeepSeek（API Key 与 Harness 账号登录）、z.ai、Kimi/Moonshot、OpenCode Zen Go、Sub2API、火山引擎（Volcengine）、OpenRouter 以及 OpenAI（普通 API Key 仅说明余额查询限制，显式 `admin` 模式查询组织本月已报告消费，不是余额）。用户排查见 [排查指南](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/troubleshooting.md)，代码入口见 [架构](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/architecture.md)，未验证项见 [待办](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/backlog.md)。本文随包分发（相对链接只指向同包文件，其余指向仓库 URL）。

## HTTP 来源契约

[UsageSource](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/sources/types.ts) 定义 `id`、`modes`、`credentialRefs`、可选 `secretRefs`、`defaultBaseUrl`、`request`、可选 `fallbackRequests`、可选 `fixedBaseUrl` 及 `parse`。`request` 纯构造 `url`/`headers`，`parse` 纯解析；网络请求由 [read.ts](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/read.ts) 统一执行，单请求默认 15 秒超时。

网络与解析统一规则：

- **重定向**：所有来源请求统一强制 `redirect: 'error'`，不跟随任何 HTTP 重定向。
- **响应体上限**：最大 1 MiB（`1_048_576` 字节）。`Content-Length` 超限时不读取 body 直接抛错；无 `Content-Length` 或声明偏小时按 `arrayBuffer()` 实际字节数校验。超限为 `parse` 类固定文案 `Response body too large`。
- **错误分类**：HTTP 401/403 归 `auth`；HTTP 其他非 2xx 归 `http`；`JSON.parse` 语法错误归 `parse`，详情固定为 `Invalid JSON response`（**不带 V8 原始报错里的响应体片段**）；body 读取中断/超时归 `network`。保留成功值时由刷新层对 AK/SK 做替换脱敏作为第二道保护。
- 仅未固定端点且适配器声明了镜像时才尝试备用请求。无有效金额/窗口抛 `SourceError`，不以伪造零覆盖成功值。金额按官方字段主单位解析。

`requiresApiKey` 字段本身不会增加免密钥读取能力。HTTP 来源仍需完成凭据解析；DeepSeek 账号模式使用下面单独的宿主服务通道。

## 字段语义

| 来源/模式 | 请求与鉴权 | 归一化语义 |
|---|---|---|
| DeepSeek 账号 | `deepseekAccount.getBalance(client)`；不构造 HTTP、不读取 API Key | `value` 为充值钱包，`bonusWallets` 为赠送钱包；同币种求和，保留 `toppedUp`/`granted`，优先有余额/CNY |
| DeepSeek API Key | GET `{base}/user/balance`，Bearer | 多币种 `balance_infos`；优先有余额/CNY，保留赠送/充值拆分；非法 `total` 跳过，无有效行报 `parse` |
| OpenRouter | GET `https://openrouter.ai/api/v1/credits`（主请求）与 `https://openrouter.ai/api/v1/key`（补充请求），Bearer；宿主只传路由端点的 origin（`https://openrouter.ai`），路径自带 `/api/v1`；显式端点覆盖仍带 `/api` 或 `/api/v1` 时先折回 origin 再拼接，路径前缀镜像保留前缀 | 主请求：账户级 credits 剩余 `total_credits − total_usage`，1 credit = 1 USD，单条 `USD` 余额，无赠送拆分；负余额如实保留（账户为负时 OpenRouter 对请求回 402）；兼容旧拼写 `limit_remaining` 或 `limit − usage`，三者皆缺报 `parse`。补充请求只取 `data.free_model_daily_requests.used/limit`，归一为 `free-day` 窗口（原始 `used`/`limit` 计数 + `usedPercent`，`resetsAt` 为下一个 UTC 0 点）；该响应的其余字段（`creator_user_id`、`workspace_id` 等身份字段）在 Host 侧丢弃，不进入读数或 RPC；补充请求失败或无法解析时仅省略该窗口，主余额读数照常保留 |
| 火山引擎（Volcengine） | 固定 GET `https://billing.volcengineapi.com/?Action=QueryBalanceAcct&Version=2022-01-01`，火山 V4 HMAC-SHA256 签名（AK 在 `Authorization` `Credential` 中，SK 只参与 HMAC 派生不进 URL）；`fixedBaseUrl: true` | 只返回账户余额：`AvailableBalance` 优先、缺失回退 `CashBalance`；`CashBalance` 与总额不同时给 `toppedUp`；`Currency` 默认 `CNY`；`windows` 为空 |
| z.ai Coding Plan | `/api/monitor/usage/quota/limit`，Key | 国内/国际端点与错误信封（`msg` 截断至 ≤200 字符）；保留 5h/7d 已用百分比，跳过无效窗口 |
| Kimi Code | GET `https://api.kimi.com/coding/v1/usages`，Bearer；区域镜像 | `usages` 比例池或旧 `usage/limits` 计数；支持 5h/7d/月总/编程月；仅显示实际返回窗口 |
| Moonshot | GET `{base}/v1/users/me/balance`，Bearer | `available_balance` 单位为人民币元，不按数值大小推测分/元 |
| OpenCode Zen Go | GET `{base}/zen/go/usage`，Bearer 及浏览器 UA | `rolling`/`weekly`/`monthly` 归一为 5h/7d/30d；`percent` 已是 0–100 |
| OpenAI Admin | 固定 GET `https://api.openai.com/v1/organization/costs`，独立手动 Admin Bearer，`redirect: 'error'` | 整个组织当前 UTC 月已报告 USD 消费，分页完整成功后才发布；`null` 区别于明确零，非余额 |
| Sub2API | GET `{base}/v1/usage`，Bearer；需实例地址 | Key 配额/余额与实例实际返回的订阅窗口；不把无限值当可用金额 |

厂商语义优先依 [DeepSeek 官方余额接口](https://api-docs.deepseek.com/api/get-user-balance) 与 [Moonshot 官方余额定义](https://platform.kimi.com/docs/api/balance.md)。Kimi 契约与兼容样本见 [实现](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/src/host/sources/kimi.ts) 和 [源测试](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/tests/sources/kimi.test.ts)；火山签名已知向量与解析测试见 [volcengine.test.ts](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/tests/sources/volcengine.test.ts)。

## 火山引擎签名与凭据规则

- **签名结构**：SignedHeaders 固定为 `host;x-content-sha256;x-date`（GET 无 body，不含 `content-type`），空 body SHA-256 固定参与 `x-content-sha256`；参数按 key 排序并用 RFC 3986 编码（`uriEncode` 只放行 unreserved 字符，空格编为 `%20`，UTF-8 逐字节大写 `%XX`）；Region `cn-north-1`、Service `billing`，派生链 `HMAC-SHA256` → 日期 → Region → Service → `request`。
- **AK/SK 凭据引用**：AK 来自 `credentialRefs`（默认 `VOLC_ACCESS_KEY`）+ 可选 `apiKeyRef` 覆盖；SK 来自 `secretRefs`（默认 `VOLC_SECRET_KEY`）+ 可选 `secretKeyRef` 覆盖。候选顺序为显式 ref 在前、默认 ref 在后。所有取出的值统一 `.trim()` 后判非空；缺任一把钥匙不发起 HTTP 请求。`VOLCES_API_KEY` 推理 Key 永远不进入 AK 候选。
- **就绪状态**：`CredentialDescription.configured` 对签名源只有在 **AK 与 SK 同时配置**时才为 `true`；`secretCandidates` 列出按顺序探测的 SK 候选状态，`secretRef` 是解析到的 SK 引用名，`secretMissing` 表示没有任何 SK 候选配置（客户端高级区据此提示“Secret Key 未配置”）。
- **错误包络**：火山接口业务错误也返回 HTTP 200。只有 `ResponseMetadata.Error` 存在且 `Code` 为非空字符串时才算业务错误；详情只带匹配 `^[A-Za-z0-9._-]{1,64}$` 的 `Code` 本身（不匹配则用 `Error`），不回显 `Message`。`AUTH_CODES` 匹配 `auth`（如 `SignatureDoesNotMatch`、`AccessDenied`、`InvalidAccessKeyId`），其余业务码归 `http`。

## 来源自动识别与自定义网关

`suggestSourceId` 顺序：官方精确 OpenAI 端点（`api.openai.com`）→ 精确火山路由 id（`volces`/`volcengine`）→ 已知 provider id 提示（`sub2api`、`openrouter`、`zai`、`kimi`、`opencode`、`deepseek`；网关提示排在模型厂商之前，`openrouter-deepseek` 之类中转路由归网关）→ 已知官方域名 `HOST_HINTS`（含 Sub2API 已知域名 `sub2api.org`/`pincc.ai`、OpenRouter `openrouter.ai` 与火山 `*.volces.com`/`volcengineapi.com`）→ **`undefined`**。

- 未知自定义 OpenAI 兼容网关返回 `undefined`，不再默认猜成 Sub2API；需要 Sub2API 时在设置页手动选 `Sub2API` 来源（或通过 `sub2api` 路由 id / 已知 Sub2API 域名命中）。
- 火山源不因路由 id 含 `doubao` 自动命中（避免 `doubao-relay` 中转路由显示本机火山官方余额）；官方 `ark.cn-beijing.volces.com` 端点可通过域名提示命中 `volcengine`。手动选择 `volcengine` 来源时，无论模型端点如何都固定查询官方账单地址。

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
