# 余额栏（dsh-balance-line）

**中文** | [English](./README.en.md)

在 [DSH（DeepSeek Harness）](https://github.com/deepseek-ai/deepseek-harness) 输入框上方显示当前模型供应商的**账户余额**、**Coding Plan 套餐额度**，或显式启用的 **OpenAI 组织本月已报告消费**。支持的来源：DeepSeek（API Key 与账号登录）、OpenRouter、火山引擎、z.ai / GLM、Kimi / Moonshot、OpenCode Zen Go、Sub2API 与 OpenAI（Admin）。

## 功能

- 已识别的供应商默认使用“自动”模式，复用 DSH 已有凭据；每个 provider 配置一次，模型列表仅作参考。
- 显示余额、已用百分比、重置倒计时和 SVG 进度环；默认 `>=80%` 琥珀、`>=95%` 红，可调整阈值和隐藏进度环。
- 火山引擎账户余额（`AvailableBalance` 及现金拆分），AK/SK 支持默认凭据名、环境变量或设置页单独凭据名覆盖。
- OpenRouter 账户 credits 余额（`total_credits − total_usage`，USD，负余额如实显示）与每日免费模型请求次数（已用/上限，UTC 次日 0 点重置）；路由 id 含 `openrouter` 或端点为 `openrouter.ai` 时自动识别。
- 可显式启用 OpenAI Admin 模式，显示整个组织在当前 UTC 月已报告的 USD 消费（不是余额，自动模式不会选它）。
- 凭据边界：自动发现只读取目标供应商在同一 origin 声明的凭据，内置默认凭据名不会发给自定义 origin；签名源固定使用其声明的密钥对。
- 请求安全：所有余额请求拒绝重定向，响应体上限 1 MiB；错误详情不回显响应体片段、服务端 Message 或密钥片段。
- 同一有效身份下请求失败时保留上次成功读数并标记陈旧、年龄和原因；RPC 传输失败也会明确标出旧值。
- 悬停查看数据源、模式、重置时刻及余额构成；中英界面跟随 DSH 语言设置。
- 只显示账户当前读数，不做回合成本归因、价格目录、预算或历史账单。

## 安装

要求 **DSH `^0.4.0-rc.1`**（`package.json` 的 `engines.dsh` 声明）。预构建产物已随包提供，安装时无需在本地执行构建。本包已发布到 npm，推荐从 npm 安装；也可以从 GitHub monorepo 子目录或本地克隆安装。

### 从 npm 安装

Web profile：

```bash
dsh plugin --profile web add dsh-balance-line
```

Desktop（桌面应用）profile：在应用内打开 **插件 → 添加插件（Add plugin）**，输入 `dsh-balance-line` 并按提示安装、启用；安装后完全退出应用（`Cmd+Q`）再重开。

### 从 GitHub monorepo 子目录安装（Web profile）

本插件位于 monorepo 子目录 `dsh-balance-line/`，安装 spec 必须带 `path:` 子目录片段，不能直接填仓库根地址：

```bash
# 方式一：按分支安装（简单直接；浮动分支在应用内不支持一键版本更新）
dsh plugin --profile web add github:enenlhh/dsh-plugins#path:/dsh-balance-line

# 方式二：固定到完整 40 位 commit SHA 安装（支持应用内后续按新 commit 更新；替换 <40位commit>）
dsh plugin --profile web add "git+https://github.com/enenlhh/dsh-plugins.git#<40位commit>&path:/dsh-balance-line"
```

Web profile 安装后重启对应宿主生效。

### Desktop（桌面应用）profile 安装

桌面 profile 由应用独占，不要用 `dsh plugin --profile desktop ...` 命令操作。在应用内打开 **插件 → 添加插件（Add plugin）**，输入下面任一安装 spec 并按提示安装、启用：

```text
github:enenlhh/dsh-plugins#path:/dsh-balance-line
```

或固定 commit 的 `git+https://github.com/enenlhh/dsh-plugins.git#<40位commit>&path:/dsh-balance-line`。安装后完全退出应用（`Cmd+Q`）再重开。

### 从本地克隆目录安装

克隆 `https://github.com/enenlhh/dsh-plugins` 后，使用子目录的**绝对路径**（仓库已提交 `lib/`，可直接安装）：

```bash
dsh plugin --profile web add /绝对路径/dsh-plugins/dsh-balance-line
```

本地开发改源码后必须先在本目录执行 `npm run build` 重建 `lib/`。

完整版本变更见 [更新日志](./CHANGELOG.md)。遇到问题见 [排查指南](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/troubleshooting.md)。

## 快速开始

1. 打开 **插件 → 余额栏 → 配置**（配置面板挂载在该插件行的配置入口）。
2. 每个供应商一行，用下拉菜单选择“自动”、支持的 API Key 余额／账号余额／Coding Plan／隐藏；行内显示检测到的来源与状态，模型清单与高级覆盖默认折叠在“高级”里。
3. 自建 Sub2API：在高级区“数据源”手动选择 `Sub2API`，复用供应商已有接口地址或在高级区填写实例地址。未知的自定义网关不会被自动当作 Sub2API 轮询（避免对不兼容 `/v1/usage` 的中转发错请求）；自动识别不到时会显示无可用数据源，可在设置页手动指定来源。
4. 修改模式、排序、来源、端点、凭据名、刷新策略或显示选项后，点击**保存设置**统一生效；**重置**恢复最新已保存配置，离开页面丢弃未保存草稿。未保存的配置草稿不改变输入框上方状态行。
5. “立即刷新”主动查询**已保存配置**的读数，不保存草稿；失败原因显示在行内及悬停提示中。

**凭据名不是密钥本身。** 格式为 `[A-Za-z_][A-Za-z0-9_]*`（例如 `OAI_USAGE_READONLY`）：首字符只能是英文字母或下划线，后续可含数字，不支持连字符、空格或中文。凭据名不合法时设置页会阻止保存与密钥写入／清除。

**配置与凭据分开保存。** “立即保存密钥／立即清除密钥”直接写入 DSH 凭据库，不随配置“重置”撤回。修改模式、来源、端点或凭据名后，须先保存设置，再保存或清除密钥。

## 数据源

| 来源 | 余额／消费读数 | Coding Plan 读数 | 主要凭据 |
|---|---|---|---|
| DeepSeek 官方 API Key | CNY/USD 余额 | — | `DEEPSEEK_API_KEY` |
| DeepSeek 账号登录 | CNY/USD 充值与赠送余额 | — | Harness 当前登录账号 |
| OpenRouter | 账户 credits 剩余（USD，可为负）；每日免费模型请求次数（已用/上限，重置于 UTC 次日 0 点） | — | `OPENROUTER_API_KEY`（复用 DSH 供应商凭据） |
| 火山引擎（Volcengine） | 账户可用余额（`AvailableBalance` / `CashBalance`），仅余额 | — | 控制台 AK/SK：`VOLC_ACCESS_KEY` / `VOLC_SECRET_KEY`（可用 `apiKeyRef` / `secretKeyRef` 覆盖） |
| OpenAI 官方 | 普通密钥无余额接口；显式 Admin 模式显示组织本月 USD 消费（非余额） | — | 手动独立 `adminKeyRef`；自动不读取密钥 |
| z.ai / 智谱 GLM | — | 5h / 7d 已用 % | `ZAI_API_KEY` 等 |
| Kimi / Moonshot | 人民币余额 | Kimi Code 订阅窗口 | `MOONSHOT_API_KEY` / `KIMI_CODING_API_KEY` |
| OpenCode Zen Go | — | 5h / 7d / 30d 已用 % | `OPENCODE_GO_API_KEY` / `OPENCODE_API_KEY` |
| Sub2API | 余额或 key 配额 | 按实例响应，如 5h / 1d / 7d / 30d | `SUB2API_API_KEY` 及实例地址（路由 id 或显式来源） |

**DeepSeek 账号登录与 API Key**：`deepseek-account` 路由使用 Harness 登录账号读取余额，无需 API Key；`deepseek-official` 路由使用 API Key 余额。两者独立查询和缓存，账号模式不回退使用 `DEEPSEEK_API_KEY`。

**OpenAI 官方**：自动模式和普通 API Key 模式只提示能力限制并提供 [官方账单入口](https://platform.openai.com/settings/organization/billing/overview)，不读取普通密钥。查看组织本月消费需：

1. 由组织 owner 在 [Admin keys](https://platform.openai.com/settings/organization/admin-keys) 创建专用管理密钥，建议只授予只读 Usage 权限。
2. 在供应商行手动选择“组织月消费（Admin Key）”，填写独立 `adminKeyRef` 并保存设置，再粘贴保存密钥。
3. 读数来自官方 Costs API（固定 `https://api.openai.com/v1/organization/costs`，拒绝重定向），表示**整个组织在当前 UTC 日历月已报告的 USD 消费**，不是余额、不是当前项目/会话费用、也不是最终账单；入账可能延迟。

**凭据归属与自定义 origin 安全边界**：自动发现凭据只读取目标 owner 在同一 origin 声明的 `apiKeyEnv`，不聚合同来源其他 provider 的密钥。供应商被改到自定义 origin（非官方默认 origin 及镜像 origin）时，只有用户显式填写的 `apiKeyRef`（或该 provider 自身声明且 origin 匹配的凭据名）会被使用；内置默认环境变量名（如 `DEEPSEEK_API_KEY`）不会发给自定义 origin。AK/SK 等签名源固定使用其声明的密钥对，不会把供应商推理 Key（如 `VOLCES_API_KEY`）当作 AK。

字段与端点细节见 [适配器指南](./docs/adapters.md)。百分比均表示**已用**。

## 火山引擎（Volcengine）配置

火山余额接口鉴权与其他厂商不同：它要求**签名用的 Access Key / Secret Key（AK/SK）对**，而不是推理 API Key。

1. **获取密钥**：到火山引擎控制台 **「访问控制 → 密钥管理」** 创建 Access Key ID 和 Secret Access Key。**不能用方舟推理 Key `VOLCES_API_KEY`**——它只能调模型，查不了余额，插件也不会读取它。
2. **最小权限建议**：建议创建专用子用户并生成 AK/SK，只授予**账单只读权限**（如 `BillingReadOnlyAccess`），不要使用主账号的全权限 AK/SK。
3. **两把必须同账号**：Access Key 与 Secret Key 必须属于同一个火山账号，否则签名鉴权会失败。
4. **填写方式**：
   - **界面方式**：在路由（如 `volces`）行展开“高级”，默认来源会自动识别为 `Volcengine 火山引擎`（也可在“数据源”手动指定）。分别在 `Access Key ID` 和 `Secret Access Key` 输入框粘贴并点“立即保存密钥”，默认写入凭据名 `VOLC_ACCESS_KEY` 与 `VOLC_SECRET_KEY`。
   - **环境变量方式**：也可让宿主进程直接持有环境变量 `VOLC_ACCESS_KEY` 和 `VOLC_SECRET_KEY`（平台凭据服务正常应答时以平台凭据库优先）。
   - **自定义凭据名覆盖**：高级区 AK 对应“凭据名”（`apiKeyRef`，默认 `VOLC_ACCESS_KEY`），SK 对应“Secret Key 凭据名”（`secretKeyRef`，默认 `VOLC_SECRET_KEY`），两者都可改成自定义凭据引用名。**修改任一凭据名后先点“保存设置”，再往对应的凭据输入框粘贴密钥**。改 AK 凭据名时如需换成另一对密钥，请同步检查 SK 凭据名，保证二者同属一个账号。
5. **固定官方端点**：火山余额固定请求 `https://billing.volcengineapi.com`（`Action=QueryBalanceAcct`，`Version=2022-01-01`），因此设置页对火山源**不显示接口地址编辑框**；修改模型端点也不会清空火山余额缓存。
6. **自动识别规则**：只有精确路由 id `volces` / `volcengine`（忽略大小写），或端点主机属于官方火山域名 `*.volces.com` / `*.volcengineapi.com`（如 `ark.cn-beijing.volces.com`）时才自动识别为火山余额。名为 `doubao-relay` 等但指向第三方中转地址的路由**不会**自动绑定你本机的火山官方账户余额。
7. **数据范围与验证状态**：只查询账户余额（不做方舟 Coding Plan / Agent Plan 套餐窗口）。签名实现通过固定已知签名值测试与假 fetch 流程测试；真实账户余额可在设置页点“立即刷新”现场确认。余额接口请求拒绝 HTTP 重定向（`redirect: 'error'`），错误详情只包含白名单错误码，不回显服务端 `Message` 或密钥片段。

## 刷新与凭据存储

宿主默认在回合结束 2 秒后调度刷新，并有 5 分钟兜底定时器；浏览器每 30 秒读取一次 Host 快照。成功请求的最小间隔默认 60 秒，“立即刷新”可绕过；失败的重试不受成功间隔限制。

插件只把归一化读数、候选凭据名与配置状态通过 RPC 发给本机浏览器，不发送密钥值；密钥写入和读取由 DSH 凭据服务负责。平台凭据服务正常应答时完全以平台结果为准（包括“未配置”的回答）；只有平台凭据服务缺失或抛异常时，插件才回退读取宿主进程环境变量（标记来源为 `env (direct)`），不会自行解析 `.credentials.yaml`。

## 已知限制

- **账户范围**：每个 `source+mode` 只保留一个目标，由首个有效供应商拥有；不支持同时并列展示多个独立账号的同一来源。
- **端点与凭据**：非 loopback 的自定义 `http://` 网关会以明文 HTTP 发送 Bearer 凭据（局域网自建 Sub2API 场景由用户自行评估；公网网关请使用 HTTPS）。
- **未验收范围**：火山引擎真实账户读数现场核对、OpenAI Admin 组织总额与官方账单对账，以及部分厂商月额度/多区域真实账户对照仍需用户在自有账号下确认（详见 [待办清单](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/backlog.md)）。
- 不做历史账本、回合成本归因或点击状态行跳转设置。

## 开发与验证

开发要求 Node `>=24.11`（规范 `.node-version` 为 `24.22.2`，运行产物 `engines.node` 为 `>=20`）和 **npm `11.17.0`**（与 `package.json` 的 `packageManager` 精确一致，`verify:metadata` 会核对 `npm --version`）。

在本目录执行：

```bash
npm ci
npm run verify
# 或单独运行离线预构建冒烟：
npm run smoke:runtime
```

`npm run verify` 依次执行 `verify:metadata`、`typecheck`、`build`、`test`、`verify:artifacts`、`verify:package`，全程离线、不联网发布、不调用真实厂商接口。`lib/` 三个预构建文件随源码提交进仓库；`verify:artifacts` 会在临时目录重建并逐字节比对当前 `lib/`，不依赖 `git diff HEAD`。仓库根 CI 同时要求构建后无未提交差异。

其他开发文档：[开发指南](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/development.md)、[架构说明](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/architecture.md)、[平台契约](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/platform-notes.md)。

## 许可与致谢

以 [MIT](./LICENSE) 许可发布。早期代码基于 [takboo/dsh-usage-state](https://github.com/takboo/dsh-usage-state)（takboo，MIT）；MIT 允许修改与再分发，原始版权声明保留在 `LICENSE` 中。数据源行为参考了 [dsh-cost-meter](https://github.com/Han-1413141/dsh-cost-meter)（Han-1413141，MIT）。宿主平台为 DSH，使用其设置、凭据、RPC、插槽和主题 token；界面控件由插件实现。问题与建议请提交到本仓库 [Issues](https://github.com/enenlhh/dsh-plugins/issues)。
