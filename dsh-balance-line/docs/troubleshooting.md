# 用户排查

适用于 `dsh-balance-line`（`0.1.0` 起）适配 DSH `^0.4.0-rc.1` 的版本。先记录插件版本、DSH 版本、安装来源（分支安装还是固定 commit）与当前 provider 路由 id；GitHub 浮动分支与固定 commit 的内容可能不同。安装方式见 [中文 README](../README.md) / [English](../README.en.md)，尚缺验证见 [待办](backlog.md)。

## 先检查

1. 确认装的是 `dsh-balance-line`（包描述里写支持 DSH 0.4、含火山与 OpenRouter 余额）；同类的其他余额插件不在本包支持范围内。
2. DSH 版本满足 `^0.4.0-rc.1`；从 GitHub 安装或修改后已重启对应宿主（桌面端完全退出应用再开）。
3. 当前会话已选择模型，且该 provider 的模式不是“隐藏”。
4. 在 **插件 → 余额栏 → 配置** 中查看路由行显示的检测来源、模式、来源下拉框、高级区凭据名与错误原因。

## DeepSeek 两种身份

| 场景 | 处理 |
|---|---|
| `deepseek-account` | 保持自动或选择账号余额；在 Harness 账号设置中登录。插件读取充值与赠送钱包，不要求 API Key |
| 账号模式仍提示登录 | 确认 Host 提供 `deepseekAccount.getPlatformSession/getBalance` 且已有有效登录；旧宿主缺服务时需升级宿主 |
| `deepseek-official` | 保持自动或选择 API Key 余额；检查对应凭据 ref 和 Key |
| 账号余额与 API Key 余额不同 | 两条路由按不同身份独立查询与缓存；确认比较的是对应的账户 |
| 切换模式后金额变化 | 账号模式与 API Key 模式使用独立缓存；显式选择的模式决定展示身份 |

## 火山引擎（Volcengine）问题

| 症状 | 检查与处理 |
|---|---|
| 提示“缺少密钥或接口地址”（`config`），且没有发出余额请求 | AK 或 SK 其中一把未配置。检查 `VOLC_ACCESS_KEY` 与 `VOLC_SECRET_KEY` 是否都已配置；若高级区填了 `apiKeyRef` / `secretKeyRef` 覆盖，检查对应自定义凭据名是否也已保存密钥，并且修改凭据名后已先“保存设置” |
| 报“密钥无效”（`auth`，详情 `volcengine ...`） | 检查 AK/SK 是否抄错、是否把推理 Key `VOLCES_API_KEY` 当成 AK、或两把钥匙是否属于**同一个火山账号**。签名错误常见码为 `SignatureDoesNotMatch`（SK 不匹配） |
| 路由叫 `doubao` 但没有自动识别成火山 | 设计如此：自动识别只认精确 id `volces`/`volcengine` 或官方火山域名（`*.volces.com` / `*.volcengineapi.com`），避免第三方中转误绑官方余额。在高级区“数据源”手动选择 `Volcengine 火山引擎` 即可 |
| 找不到“接口地址”输入框 | 火山源固定请求 `https://billing.volcengineapi.com`，端点编辑框故意隐藏；修改模型接口地址不会改变火山账单查询地址 |
| 子用户 AK 报权限/访问拒绝 | 确认子用户已授予账单只读权限（如 `BillingReadOnlyAccess`）且 AK/SK 处于启用状态 |

## 其他常见问题

| 症状 | 检查与处理 |
|---|---|
| 自定义网关供应商没有出现在状态行 / 显示无可用数据源 | 未知自定义网关不再自动按 Sub2API 轮询。在设置页高级区“数据源”手动选择 `Sub2API`（或其他匹配来源）并保存设置 |
| 提示缺接口地址 | Sub2API 优先继承供应商已有端点；若供应商本身未声明地址，在高级区填写你的 Sub2API 实例地址 |
| 一直读取中或 remote 挂载失败 | 检查客户端控制台/宿主日志；确认 Client 没有静态 `inject` 自己的 `remote:balanceLine`。维护者按 [平台说明](platform-notes.md) 核对 RPC 贡献与 Typert 注册 |
| OpenAI 官方提示余额查询不可用 | 普通 API Key 的能力限制，不是密钥无效或余额为零；查看官方账单，或显式选择“组织月消费（Admin Key）”并设置独立 `adminKeyRef`。不要把 Admin Key 填进推理密钥栏、或用改成 Sub2API 的方式绕过 |
| 凭据名不合法 | 名称须匹配 `[A-Za-z_][A-Za-z0-9_]*`（如 `VOLC_SECRET_KEY`）；连字符、空格、中文和数字开头均不支持。修正名称后先保存设置再写密钥 |
| 密钥输入框不可编辑（按钮灰置） | 检查宿主返回的 `writable`（环境变量提供的凭据不可在页面写）。若修改了来源/端点/凭据名草稿，先“保存设置”再操作密钥 |
| 修改后状态行未变化 | 配置草稿要点击“保存设置”才生效；“立即刷新”只查询已保存配置 |
| 配置保存失败或冲突（revision） | 若外部页面已改过配置导致 revision 变化，先“重置”再重新修改，避免覆盖他人修改；离开页面丢弃草稿，但不会撤回已保存的密钥 |
| 显示旧值及 ⚠ | 悬停查看上次成功时间和失败原因。同身份同月失败保留旧值；换端点（非固定端点源）、ref、Key 或登录身份会清旧值 |
| RPC 断线后恢复 | 恢复连接后等待下次轮询或点“立即刷新” |

## 凭据来源标签

- 正常来源来自平台凭据服务（如 `store`/`file`/`env` 等宿主报告的标签）。
- `env (direct)` 只在平台凭据服务缺失或抛异常时出现，表示插件直接读了宿主进程环境变量；平台正常返回“未配置”时**不会**出现 `env (direct)` 覆盖。插件从不直接解析 `.credentials.yaml`，也不会把密钥值发到浏览器。

## 卸载与报告问题

卸载请在应用的 **插件** 页面移除 `dsh-balance-line`（Web profile 可用 `dsh plugin --profile web remove dsh-balance-line`；Desktop profile 不要用 CLI）。移除插件不会自动删除 DSH 凭据库里的密钥；如不再使用火山 AK/SK，请在设置页清除或在系统环境变量中移除。

反馈问题请到本仓库 [Issues](https://github.com/enenlhh/dsh-plugins/issues)，附上：插件版本（如 `0.1.0`）、DSH 版本、安装来源（分支或 commit）、provider id、模式、数据源、自定义端点与**已脱敏**的错误文本、复现步骤。账号截图只保留用量区域；密钥、AK/SK、登录 grant、完整凭据文件和带 token 的 URL 留在本机。
