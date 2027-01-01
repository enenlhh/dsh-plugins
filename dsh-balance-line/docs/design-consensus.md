# 设计共识

领域词汇见 [术语表](../CONTEXT.md)，实现见 [架构](architecture.md)，未完成验收见 [待办](backlog.md)。版本变更记录见 [Changelog](../CHANGELOG.md)。

## 范围

显示当前模型供应商路由对应账户的余额、套餐额度，或用户明确关联的OpenAI组织本月已报告消费。配置单元是provider，模型清单仅供参考；账户读数可能包含多个模型、会话与客户端的使用。

只显示当前读数，不做回合成本归因、价格目录、账本、预算或历史面板。状态行只挂载 `conversation.input.dock`，保留原生统计和上下文计量器；不向会话日志追加自有事件。

## 来源与模式

- `api`：以API Key查询账户余额（New API 的 `api` 为当前 Key 额度口径）；`account`：通过Harness当前登录账户查询余额；`coding-plan`：查询套餐窗口；`admin`：管理密钥模式，用显式独立管理凭据查询管理级读数——OpenAI 查询组织级本月已报告消费，MiniMax 查询按量账户余额，New API 查询站点账户钱包。`auto`和`hidden`是配置选择，自动模式永不选择 `admin`。
- DeepSeek `deepseek-account` 自动使用账号余额；`deepseek-official` 使用API Key余额。账号服务负责登录、目的地址、超时与失效；账号模式忽略API Key/端点覆盖，不回退到API Key。
- Kimi Code路由及官方Code端点自动使用套餐模式，Moonshot使用余额模式。其他来源按目录能力选默认模式，显式配置优先。
- 路由 ID 含 Sub2API 时优先识别为网关来源，其中的 Kimi、GLM 等模型厂商名不改变余额来源；路由 id 或已知 Sub2API 域名未命中而来源又未显式指定的未知自定义网关返回无来源（`undefined`），不盲目轮询 Sub2API，需用户在设置页手动选择来源。火山自动识别只认精确路由 id `volces`/`volcengine` 或官方火山域名 `*.volces.com`/`*.volcengineapi.com`，第三方 `doubao-*` 中转名不自动绑定官方账户。火山源内部 `auto` 按端点路径分流套餐（`/api/coding`、`/api/plan`）或余额（`/api/v3`），套餐以 `variant`（`coding`/`agent`）区分实例键。RPC `endpointHints` 只含 scheme+host+pathname（剥离 userinfo/query/hash），保证 Host 与 Client 路径分流一致。实际端点为官方 `api.openai.com` 时只显示其接口限制。手动来源覆盖同样用于凭据发现；设置页显示继承地址。New API 继承端点的 origin 和站点子路径，去掉尾部 `/v1`。其余可编辑来源默认继承 origin。
- OpenAI普通 API Key／自动模式仅显示余额查询能力限制及账单入口，不解析凭据、不轮询或构造零余额。仅显式 `admin` 且有效来源为OpenAI时查询组织本月已报告消费，不替代余额。来源识别使用解析后精确主机名 `api.openai.com`；Admin传输固定官方HTTPS、拒绝重定向，不继承端点覆盖或镜像。第三方兼容平台按实际端点和余额协议识别，不因OpenAI名称或模型视为官方；手动来源选择才可将网关模型关联到官方组织消费。
- 目标按「账户实例」归属：账户实例身份由 `sourceId + mode`、规范化请求基地址（去尾斜杠与末尾 `/vN`，New API 保留站点子路径并仅去除末尾 `/v1`；`fixedBaseUrl` 源取默认官方 origin）与凭据来源标识（显式 `apiKeyRef` / `adminKeyRef` 优先；否则 owner 声明的 `apiKeyEnv` 名；都无声明时归属 provider）共同确定。仅当有效基地址属于官方 origin 且凭据来源就是默认 ref（未显式覆盖、未声明非默认 `apiKeyEnv`）时使用简洁键 `source:mode`（多个路由共享同一默认凭据仍合并）；其余生成带确定性短哈希后缀的实例键。owner 声明的 `apiKeyEnv` ref 名（非密钥）随 RPC `keyEnvs` 传给浏览器，保证 Host 与 Client 的 `resolveProvider` 产出完全相同的实例 key；状态行仍只显示当前模型所属 provider 的实例读数。

## 身份与隐私

API Key 显式 provider 覆盖优先；自动发现只读取目标 owner 在同一 origin 声明的凭据名，不聚合同来源其他 provider 的候选。原生 DeepSeek 与 `llm-pi-ai` 的有效凭据名都在目标去重前确定。省略 `baseURL` 时，使用独立识别的内置默认地址判断同源。仅在 owner 未声明凭据名时，适配器默认凭据名才用于其内建官方 origin/镜像；已声明的 owner 凭据缺值时不再退回默认密钥。自定义 origin 需同一 owner 声明或显式覆盖，且该 owner 声明的 ref 只有在 provider 声明 origin 与实际请求 origin 一致时才会被采用（`fixedBaseUrl` 固定官方源的实际 origin 取默认官方 origin，不会借用第三方 origin 声明的 ref）。所有声明了区域镜像的非固定源（含 `zai`、`siliconflow`、MiniMax 套餐、`stepfun`）在非官方自定义 origin 上都只请求该自定义 origin 本身，不回退官方镜像。火山等签名源要求 AK 与 SK 同时配置才算凭据就绪（`configured`），凭据名支持 `apiKeyRef`/`secretKeyRef` 成对覆盖，默认 ref 分别为 `VOLC_ACCESS_KEY`/`VOLC_SECRET_KEY`。平台凭据服务正常应答（包括“未配置”）时以平台回答为准；只有平台凭据服务缺失或抛异常时才回退读取 `process.env`（`env (direct)`），不读取 `.credentials.yaml`（见 [平台说明](platform-notes.md)）。账号模式只在 Host 中使用登录 grant 的摘要隔离身份，原始 grant 不进入 API Key 字段、RPC、配置和错误详情。`admin` 模式仅解析 provider 显式 `adminKeyRef`，不继承 provider 或数据源默认凭据、普通 `apiKeyRef` 或推理候选，也不发现默认 Admin 名称；声明 `adminOfficialOrigins` 的非 OpenAI `admin` 源（如 MiniMax）把有效 origin 强制收敛在该官方白名单内（非白名单回退默认官方 origin），防止管理密钥被发往第三方网关；New API 的 `admin` 发往用户配置的站点 origin，另需通过 `/^\d{1,20}$/` 校验的纯数字 `userId` 作为 `New-Api-User` 请求头。

端点、ref、有效凭据或登录身份改变后清旧值并取消目标在途HTTP；Admin的UTC月份也属于身份，跨月清缓存并拒绝旧月晚响应。代次检查阻止晚lookup、晚HTTP或旧RPC恢复旧身份。失败只保留同身份同月成功值，并显示年龄和原因。RPC只传归一化读数、来源元数据、origin+pathname提示（剥离userinfo/query/hash）与凭据ref名；秘密和私有身份摘要留在Host。

## 数值与展示

余额使用厂商明确的主单位和币种；非法金额不能冒充零。DeepSeek账号余额为同币种充值与赠送余额之和，赠送/充值拆分保留在提示中。窗口百分比表示已用，只有来源实际返回的窗口才展示。Admin消费另用 `currentMonthSpend`，不放入余额／窗口；完整成功查询无金额行用null、明确零保留0，不应用余额阈值或额度环。提示显示组织范围、实际UTC月份、查询时间及延迟／非最终账单说明。New API 推理 Key 无额度上限时不存在有限余额，通过可选 `tokenUsage` 携带累计已用 USD 并在状态行显示「已用 $X」附无上限说明，既不伪造余额也不停留在读取中。

当前模型决定状态行读数。未选择模型、隐藏或槽位未开放时可不显示。悬浮提示包含来源、模式、余额构成、重置和失败信息；语言随DSH设置。

## 刷新与配置

宿主默认回合结束2秒后刷新、空闲5分钟刷新；成功请求最小间隔60秒，显式force可绕过。浏览器30秒读取镜像，普通轮询只初始化缺失或身份变化的读数；修改idle配置重调timer。

配置由 DSH configForms/volatile 保存，设置页挂载到 `plugins.row.config` 的 `dsh-balance-line#balance-line`，宿主负责页面标题和导航。供应商使用紧凑行与模式下拉，高级覆盖和模型参考默认折叠。

页面仅在保存时按路径操作一次提交草稿，首次编辑锁定 revision；修改不即时改变状态行，离开丢弃。保存失败或 revision 冲突保留草稿，不静默 rebase；重置采用最新已保存配置。配置写权限与凭据写权限分别判断；密钥保存／清除为独立即时操作，不被配置重置撤回。异步拒绝、pending 和失败均需可见。

## 验证与交付

源码、三个预构建入口及包清单一同提交。源码测试、真实registry契约、tarball独立安装、实际浏览器和真实账户是独立证据。本地与 CI 校验遵循 `npm run verify`（见 [开发指南](development.md)），未完成的真实验收保留在待办清单。
