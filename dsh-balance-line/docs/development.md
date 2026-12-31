# 开发指南

本目录位于 monorepo `enenlhh/dsh-plugins` 的子目录 `dsh-balance-line/`，包名为 `dsh-balance-line`。所有命令在本子目录（`dsh-plugins/dsh-balance-line/`）下运行，不是在 monorepo 根目录运行。当前设计见 [设计共识](design-consensus.md)，代码入口见 [架构](architecture.md)。

## 工具链

- 开发 Node 要求 `>=24.11`；规范 `.node-version` 固定为 `24.22.2`。运行产物的 `engines.node` 声明为 `>=20`，二者含义不同。
- npm 必须精确为 `11.17.0`（与 [package.json](../package.json) 的 `packageManager: npm@11.17.0` 一致）。`verify:metadata` 会比较 `npm --version` 与 `packageManager`，不一致会直接失败。
- 使用 `npm ci` 复现锁文件；只有有意修改依赖时才运行 `npm install` 并审查 `package-lock.json` 变化。React 及其类型/renderer 保持 18 线以匹配宿主模块表。

```bash
node --version
npm --version
npm ci
npm run verify:metadata
npm run typecheck
npm run build
npm test
npm run verify:artifacts
npm run verify:package -- --out-dir /tmp/balance-line-verify-pack
```

也可以一次跑 `npm run verify`（`verify:metadata && typecheck && build && test && verify:artifacts && verify:package`，默认把 tarball 打进系统临时目录并做链接与文件清单校验）。离线预构建冒烟用 `npm run smoke:runtime`（无参数时不走 `--tarball` 分支，因此不运行 `npm install`、不联网）。

## 预构建产物契约

- 本包禁止 `prepare` / `prepack` / `install` / `postinstall` 生命周期脚本（`verify:metadata` 强制检查），`lib/` 三个入口（`index.js`、`typert.js`、`client.js`）随源码一起提交。
- 改了 `src/` 后必须运行 `npm run build` 更新 `lib/`，并连同源码一起审阅提交。
- `npm run verify:artifacts` 在系统临时目录用 tsdown CLI 重新构建（带 `--fail-on-warn`）并与工作树 `lib/` 逐字节比对，不依赖 `git diff HEAD`（因此提交前后都能准确发现漏构建）。

## 本地迭代与 profile 边界

- 桌面应用（`desktop` profile）由应用独占：**不要用 `dsh plugin --profile desktop ...`**。本地联调通过桌面应用的 **插件 → 添加插件** 安装本地目录绝对路径，或管理已有链接；改动 Host 代码或 patch 后完全退出应用重开。
- 本地 link 安装读取的是已构建的 `lib/` 与 `client.js`，不是 `src/`。改源码后先 `npm run build`。
- 测试和冒烟只使用假凭据、假 fetch 和注入时钟，不在真实 GUI profile 里自动写入测试密钥，也不调用真实厂商接口。安装新包或做端到端隔离验收时使用显式指定的临时 profile / 临时 `DSH_HOME`。

## 配置页面

- 设置贡献挂载在 `plugins.row.config` 的 `dsh-balance-line#balance-line`（key 前半是包名、后半 `balance-line` 是固定行 id）；`summary` 只输出行内摘要，`page` 由宿主提供标题。配置读写经 `configForms.get('balance-line')`，保存时按路径 `mutate` 并带首次编辑锁定的 revision；失败保留草稿，Reset 采用最新已保存快照。凭据保存/清除独立即时生效，不混入配置草稿。
- 火山源（`fixedBaseUrl`）隐藏 Endpoint 编辑器；普通模式的接口覆盖可编辑/清除；`apiKeyRef` 与 `secretKeyRef` 任一变更都会触发“先保存设置再改密钥”的保护。

## 修改时关注

- 回归覆盖真实调用链：provider 配置 → 目标解析与来源建议 → 凭据候选与配对 → HTTP 请求（假 fetch）→ 解析与缓存身份 → RPC schema/encode → Client 渲染。
- 测试注入时钟、假凭据与假 fetch；厂商 fixture 保留单位/形状来源并去身份信息。
- 修改 RPC 字段时同步 `src/shared/rpc.ts`（或 `display.ts`）、`src/host/typert.ts` zod schema、`src/client/contribution.ts`（mode 与 `typeSymbol` 必须与 Host 一致），并用真实 `service.describeCredentials()` 输出做 schema 往返 `deepEqual` 测试。
- 当前行为写对应职责文档，待验证项写 [Backlog](backlog.md)，待发变更写 `CHANGELOG.md` 的 `Unreleased`；不要在文档里写不存在的脚本或链接。文档导航见 [文档导航](index.md)。
