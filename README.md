# DSH Plugins

Honghao Lai 自研与维护的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 插件集合（monorepo）。每个子目录都是可独立安装的 DSH bundle（声明了 `dsh.bundle`），并提交了预构建产物，从 GitHub 安装时无需在本机执行构建脚本。

English summary is provided at the bottom of this file.

## 插件一览

| 子目录（npm 包名） | 功能 | 支持的 DSH 版本 | 许可证与来源 |
|---|---|---|---|
| [`dsh-balance-line/`](./dsh-balance-line) | 余额栏：在输入框上方显示当前供应商余额或套餐窗口用量，数据源含 DeepSeek、z.ai、Kimi/Moonshot、OpenCode、Sub2API、OpenAI（Admin）、火山引擎（需控制台 AK/SK）与 OpenRouter | `^0.4.0-rc.1` | MIT © Honghao Lai、takboo（早期版本衍生自 [`takboo/dsh-usage-state`](https://github.com/takboo/dsh-usage-state)） |
| [`dsh-lite-notify/`](./dsh-lite-notify)（`dsh-lite-notify`） | 极简通知：会话完成、失败或等待批准/提问时发系统通知、提示音与标题闪烁；默认窗口失焦才提醒，事件可过滤、突发自动合并 | `^0.4.0-rc.1` | MIT © Honghao Lai |

## 安装方式

这是一个 monorepo，**根目录没有 `package.json`**，所以不要在安装时只填仓库根地址（`https://github.com/enenlhh/dsh-plugins` 或 `github:enenlhh/dsh-plugins`）——必须带上目标插件的子目录参数 `path:`。

### 方式一：通过 DSH 界面安装

在 **插件（Plugins）→ 添加插件（Add plugin）** 中输入下面任意一个 spec：

- 分支跟踪版（写法简单；更新时按新 spec 重装）：
  ```text
  github:enenlhh/dsh-plugins#path:/dsh-balance-line
  github:enenlhh/dsh-plugins#path:/dsh-lite-notify
  ```
- 固定提交版（将 `<40位commit>` 替换为具体提交 SHA；DSH 可识别其固定来源并支持 `updateBundle` 按新提交更新）：
  ```text
  git+https://github.com/enenlhh/dsh-plugins.git#<40位commit>&path:/dsh-balance-line
  git+https://github.com/enenlhh/dsh-plugins.git#<40位commit>&path:/dsh-lite-notify
  ```

各包都已提交预构建入口（`dsh-balance-line/lib/*.js`、`dsh-lite-notify/lib/*.js`），且不含 Git 安装期 `prepare` 构建脚本，因此安装时不会触发 pnpm 的构建授权（`allowBuilds`）提示。

### 方式二：通过 CLI 安装到非桌面独占 profile

对于未被桌面应用独占的 profile（例如自建的 `web` profile；官方桌面版独占的 `desktop` profile 请使用上方界面方式）：

```sh
dsh plugin --profile <profile名> add "github:enenlhh/dsh-plugins#path:/dsh-balance-line"
```

### 本地开发安装（`link:`）

本地 `link:` 安装直接读取子目录的构建产物，**不会自动编译**。克隆仓库后必须先在对应子目录安装依赖并构建，再链接：

```sh
cd dsh-balance-line    # 或 dsh-lite-notify
npm ci
npm run build
```

然后在 DSH 中添加该子目录的**绝对路径**（例如 `/你的路径/dsh-plugins/dsh-balance-line`）。后续修改 `src/` 后需重新 `npm run build` 并重启或触发重载才会生效。

## 开发与贡献约定

- 各子包独立使用自己的 `package-lock.json` 与 `node_modules`，不依赖根目录工作区安装。
- 修改 `src/` 后必须运行 `npm run build` 并提交更新后的预构建产物（`lib/` 或 `client.js`），仓库根 CI 会检查构建产物与源码是否同步。
- 每个子包提交前运行各自的测试与校验脚本（详见各子包 `package.json` 的 `scripts` 与 `README.md`）：
  - `dsh-balance-line`：`npm run verify:metadata && npm run typecheck && npm run build && npm test && npm run verify:artifacts`（另需 npm 版本与 `packageManager` 字段一致）
  - `dsh-lite-notify`：`npm run verify:metadata && npm run typecheck && npm run build && npm test && npm run verify:artifacts && npm run smoke:runtime`（另需 npm 版本与 `packageManager` 字段一致）

## 许可证说明

本仓库不在根目录放置单一 `LICENSE` 文件，因为各子包版权归属不同，以各子目录内的 `LICENSE`（及 `THIRD_PARTY_NOTICES.md`）为准：

- `dsh-balance-line`：早期代码基于 takboo 的 MIT 项目 `dsh-usage-state`，修改并再分发，保留原始 `Copyright (c) 2026 takboo` 并附加 `Copyright (c) 2026 Honghao Lai`，遵循目录内的 `LICENSE`。
- `dsh-lite-notify`：MIT License，Copyright (c) 2026 Honghao Lai。

---

## English summary

This is a monorepo of DeepSeek Harness (DSH) plugins for DSH `^0.4.0-rc.1`:

- **`dsh-balance-line/` (`dsh-balance-line`)** — Balance Line: provider balance and quota line above the composer (DeepSeek, OpenRouter, Volcengine, z.ai/GLM, Kimi/Moonshot, OpenCode, Sub2API, OpenAI Admin). MIT © Honghao Lai; early code derives from takboo's MIT project `dsh-usage-state` (© takboo).
- **`dsh-lite-notify/` (`dsh-lite-notify`)** — Lite Notify: session reminders via system notification, chime, and title flash when a session finishes, fails, or waits for approval/an answer; silent while the window is focused (unfocused by default). MIT, original copyright Honghao Lai.

**Installing from this monorepo:** the repository root has no `package.json`, so always include the subdirectory `path:` fragment, e.g. `github:enenlhh/dsh-plugins#path:/dsh-balance-line` (branch ref) or `git+https://github.com/enenlhh/dsh-plugins.git#<40-char-commit>&path:/dsh-balance-line` (pinned commit, supports in-app git updates). Prebuilt entry files are committed, so Git installs do not run build scripts. For local `link:` development, run `npm ci && npm run build` inside the package directory first.
