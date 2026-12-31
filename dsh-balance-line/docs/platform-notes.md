# 平台契约与兼容边界

当前支持范围以 [package.json 的 engines 及 peer](../package.json) 为准（`engines.dsh: ^0.4.0-rc.1`）。开发依赖与测试锁文件固定在 `0.4.0-rc.1` 系列；单元与契约测试使用仓库内真实 Typert loader/registry，证明协议契约，不等于每次改动都重新做完整桌面安装或视觉验收。

## RPC与浏览器装配

- Host 清单导出 named `TYPERT` 并通过 package 的 `./typert` 暴露；Typert loader 强制要求参数与 result codec 都是 `strict` 并带 `typeSymbol` 和 `create()` 工厂（zod 是运行依赖）。
- `typertRemote.service` 是服务对象，serviceKey 为注册名 `balanceLine`，namespace 为 `balanceLine`；否则 gateway 拒绝绑定。
- Host result codec 带 `encode`（用 zod v4 schema 校验结果并返回纯 JSON 对象，不附字节附件）；Client `CONTRIBUTION` 的 result codec 使用相同 `mode: 'strict'` 与 `typeSymbol`，并提供恒等 `decode` 原样返回纯 JSON（不额外包一层 envelope）。参数 `force` 声明 `acceptsUndefined` 并始终显式传参（或 undefined）。
- 自己贡献的 remote 命名空间（`remote:balanceLine`）通过 `ctx.get` 读取而不写进 `inject`（避免挂载前等待自身服务造成死锁）；挂载失败展示错误。Client 运行时只使用模块表公开的共享依赖（react、react-dom 等），不导入 Harness Client 包；服务声明使用类型导入，按钮、输入框、开关及 Tooltip（打开时 portal 到 body）由插件实现并复用宿主主题 token。

插件导出 `./locale/en.json` 与 `./locale/zh.json`，以官方 `meta.title` / `meta.description` 提供中英文显示名和说明（包名 `dsh-balance-line`，设置标识仍为 `balance-line`）；并通过 `./icon` 导出原创 SVG，纳入发布白名单，metadata 及实际 tarball 检查覆盖导出、文件、格式包络与 256 KiB 上限。

契约由 [Host 测试](../tests/host/typert.test.ts)、[客户端贡献](../tests/client/contribution.test.ts) 和 [bundle 测试](../tests/build/bundle.test.ts) 使用真实 Typert validator/registry 检查。SSR 桩件检查标记，React 交互检查回调与 effects，实际布局与 Tooltip 位置仍需浏览器验收。

## 凭据服务

每次 resolve/describe 获取当前 `credentials` 服务；启动顺序或重载不能永久缓存“无服务”。平台凭据服务正常返回（包括 `undefined` 或 `configured: false` 的“未配置”）时以其结果为准，不再回退。仅当服务不存在或调用抛异常时，才回退读取 `process.env` 中的同名环境变量（trim 非空，标记来源 `env (direct)`、`writable: false`）；插件从不自行解析 `.credentials.yaml`。写权限由平台描述决定。

OpenAI Admin 模式仅使用 provider 手动填写的 `adminKeyRef`，不发现默认 Admin 名称，不继承普通 `apiKeyRef`、source 默认或推理服务环境引用。resolve/describe 均只处理这个显式名称；仅在服务异常时的 env 回退也只查同一显式名称对应的环境变量。只有精确 `writable === true` 才允许写入。

账号余额路径动态读取 `deepseekAccount`，要求 `getPlatformSession()` 与 `getBalance(client)`。账号服务负责协议、超时、目的地址和登录失效，插件只取Host内身份摘要和安全钱包投影。精确契约及验证边界见 [适配器指南](adapters.md#deepseek-harness-账号与-api-key)。旧宿主缺少此服务时不启用API Key替代。

<a id="module-resolution"></a>

## 依赖解析与安装

共享平台实例按peer+dev声明，独立第三方依赖按runtime声明。link是否能回落到平台依赖取决于宿主版本和安装位置；当前工作树有开发依赖，link成功不能证明tarball可安装。schema真实下界为3.18.3，预构建冒烟可指定该版本，不注入volatile polyfill。

<a id="client-hmr"></a>

## 配置、槽位和热替换

Config 由 loader 提供 volatile 根；`configForms` 写入的 Promise<boolean> 返回 false 意味着拒绝。继续使用 `configForms.get('balance-line')`，不增加并行写入通道。插件内配置使用 `plugins.row.config`，精确 entry key 为 `dsh-balance-line#balance-line`（前半为新包名、后半为固定行 id `balance-line`）；`view: 'summary'` 返回行内摘要，`view: 'page'` 由宿主提供标题与导航。

宿主配置表单提供快照与 `mutate(ops, revision)` 写入接口。页面自行管理草稿并提交窄路径操作，首次编辑固定 revision；dirty 时不因新快照自动 rebase，失败／冲突保留草稿，Reset 采用最新快照，卸载丢弃。凭据独立即时保存，不参与配置撤销。火山固定端点源隐藏 Endpoint 输入框。

状态行唯一槽位仍为 `conversation.input.dock`（注册位置见 [slots](../src/client/slots.ts)）。DSH 0.4 的服务键命名使用冒号形式（`std:timer`、`remote:models`、`remote:credentials`、`remote:balanceLine`），本插件不再兼容 `timer` 或 `remote.models` 等旧服务键。

patch 及 Host 代码在启动时读取。client-hmr 只在活跃传输与实际产物重建时生效；watch 覆盖 Host 和 client 不代表 Host 自动热替换。

## 版本边界与重新核验

本包只声明并测试 `^0.4.0-rc.1`。升级宿主或升级 `engines.dsh` 前，先在临时目录验证实际 tarball 安装、Host 激活、Typert 清单注册、浏览器 `$mount` 贡献装配与真实 RPC 调用，再做视觉与真实账户验收；不要把早期版本（DSH 0.2/0.3 时代）的验收结论直接套用。未完成的现场核对统一见 [Backlog](backlog.md)。
