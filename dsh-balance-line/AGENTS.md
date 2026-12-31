# dsh-balance-line

本目录位于 monorepo `enenlhh/dsh-plugins` 内，目录名是 `dsh-balance-line/`，**npm 包名是 `dsh-balance-line`**（独立维护；早期版本基于 `takboo/dsh-usage-state` 0.4.17 MIT，LICENSE 保留 takboo 版权）。Host 查询账户读数，Client 在输入框上方状态行与插件行配置页展示。只处理当前余额/API Key 额度/套餐窗口或显式管理密钥读数（OpenAI 组织月消费、MiniMax 按量余额、New API 账户钱包），不做回合成本归因、账本或历史统计。领域词汇见 [CONTEXT.md](CONTEXT.md)。

## 标识不变量（改包名时切勿混淆）

- npm 包名：`dsh-balance-line`（`package.json.name`、`cordis.patch.yml` 的 `name`、`TYPERT_PACKAGE`、Client `CONTRIBUTION` 的 package/id、`tsdown.config.ts` 的 `PLUGIN_ID`、`plugins.row.config` key 前半段）。
- 内部不变标识：Cordis 行 `id: balance-line`、设置 namespace `balance-line`（`configForms.get('balance-line')`）、Host 服务与 Typert namespace `balanceLine`（endpoint `balanceLine/getState`、`balanceLine/describeCredentials`）、locale namespace `balance-line`、`plugins.row.config` key 后半段 `balance-line`。CSS 类名前缀 `dsh-balance-line-*` 保留。

## 实现边界

- 配置单元是 provider；目标与快照按「账户实例」归属（`instanceTargetKey`：默认官方基地址且凭据来源为默认 ref 时用 `source:mode`，自定义基地址（含子路径）、显式 ref 或非默认 `apiKeyEnv` 时带确定性哈希后缀；`apiKeyEnv` 名经 RPC `keyEnvs` 同步），同实例合并、不同实例各自隔离查询和缓存；状态行仍只显示当前 provider 的实例。`admin` 为通用管理密钥模式：只读显式 `adminKeyRef`、auto 不选、不继承推理 Key，声明了 `adminOfficialOrigins` 的源强制限定官方白名单。端点与自动发现的凭据必须属于同一 owner；不能把另一个 provider 的密钥或默认密钥发到自定义 origin（非官方默认 origin/镜像 origin 只用显式 `apiKeyRef` 或 owner 声明且 origin 匹配的 `preferredRefs`）。
- 密钥、AK/SK、登录 grant 和私有身份摘要只留在 Host，不得进入 RPC、Client、日志或错误详情。账号模式不回退到 API Key；签名源不用 `VOLCES_API_KEY` 等推理 Key 充当 AK。
- 错误出口不拼接 V8 `SyntaxError.message`（含响应体片段）或火山 `Message` 原文；HTTP 强制 `redirect: 'error'`，响应体限 1 MiB。平台凭据服务正常应答（含“未配置”）时不回退；只在服务缺失/抛错时回退读 `process.env`，绝不自行解析 `.credentials.yaml`。
- 配置/凭据/登录身份变化和 stop 后，旧异步结果不得恢复缓存；HTTP 必须受生命周期取消约束，取消后不得启动镜像/备用请求。失败只保留同身份成功读数。固定端点源（`fixedBaseUrl`）的 `baseUrl` 不进入 target 或身份哈希。
- Typert 契约：Host `result` 必须是 `strict`（loader 强制）并带 zod `encode` 校验；Client `result` 也用 `strict` 与同 `typeSymbol`（纯 JSON 恒等 `decode`），schema 变更必须同步 `rpc.ts`/`display.ts`、`typert.ts` 和测试。
- Client 不运行时导入或加载 Harness Client 包；以类型导入描述宿主服务，自有语义控件使用宿主主题 token。保留模块加载器工厂、slot 归属和订阅清理。自己贡献的 `remote:balanceLine` 通过 `ctx.get('remote:balanceLine')` 读取，**不得**写进 `client/index.tsx` 的 `inject`（会死锁）。
- 改动 Harness Service/Event/Config/Slot 接口前，使用运行时 `cordis_inspect` 和定向查询确认契约；无法检查时说明边界，不把目录缺项当成接口已删除。

## 按任务读取

- 改 Host、RPC、缓存或调度：先看 [架构与验证](docs/architecture.md)；行为取舍看 [设计共识](docs/design-consensus.md)，版本兼容看 [平台说明](docs/platform-notes.md)。
- 新增或修改厂商数据源：看 [适配器指南](docs/adapters.md)，同步来源目录、配置、双语文案与单位/窗口 fixture。
- 改 Client、配置表单或本地迭代：看 [开发指南](docs/development.md)；不要用直接 DOM 操作或绕过 `configForms` 的独立配置写入路径。
- 真实账户、视觉和凭据待验项记录在 [Backlog](docs/backlog.md)。

## 开发与验证

在本目录（`dsh-plugins/dsh-balance-line/`）运行。Node 要求 `>=24.11`（`.node-version` 规范版本 `24.22.2`），npm 必须与 `package.json` 的 `packageManager`（`npm@11.17.0`）一致（`verify:metadata` 会核对）。不要新增 `prepare`/`prepack`/`postinstall` 脚本（预构建安装契约禁止生命周期构建脚本）。

1. 为缺陷先补可复现的回归，使用假凭据、假 fetch、假账号服务与注入时钟；不调用真实余额接口、不使用真实密钥、不修改当前 GUI profile。
2. 修改后执行：

   ```bash
   npm run verify:metadata
   npm run typecheck
   npm run build
   npm test
   npm run verify:artifacts
   npm run verify:package -- --out-dir /tmp/balance-line-verify-pack
   npm run smoke:runtime
   ```

   也可以跑总命令 `npm run verify`（依次执行上面代码块中的前 6 条校验/构建/测试命令：`verify:metadata`、`typecheck`、`build`、`test`、`verify:artifacts`、`verify:package`；其中 `verify:package` 不带参数时默认写入系统临时目录，全程离线）。`npm test` 要求全部通过、0 失败 0 跳过。
3. 三个预构建入口位于 `lib/`，必须从源码统一重建并随源码提交，不能只手改 bundle。`verify:artifacts` 在临时目录重建并逐字节比较 `lib/`（不依赖 `git diff HEAD`），因此提交前后都必须先 `npm run build` 并保证 `lib/` 最新。
4. 发布元数据改动时同步 `package.json` `description` 与 `locale/en.json` 的 `meta.description`（两者必须字符串相等）；打包进 `files` 的 Markdown 中的相对链接必须指向同样打进 `files` 的文件（图片也算链接），其余链接写仓库 https URL。安装、重启宿主、发版及真实账户操作需在用户明确要求的范围内，不因本地测试自动修改当前 GUI profile。
5. 对外文字遵循叙事原则：README、包描述与 docs 不以上游为参照系，不写与上游的对比或共存说明；出处只出现在 README 文末「许可与致谢」与 LICENSE，用「基于 / 衍生」而非「参考」。

## Git 纪律

本目录所在的 monorepo 提交标题与正文使用中文；代码标识符、包名和命令保留原文。不恢复以上游为参照的安装指引、包名对比或 Issue 链接。
