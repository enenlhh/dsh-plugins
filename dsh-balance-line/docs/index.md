# 文档导航

本目录属于 monorepo [enenlhh/dsh-plugins](https://github.com/enenlhh/dsh-plugins) 的子包 `dsh-balance-line/`（包名 `dsh-balance-line`）。当前源码版本由 [package.json](../package.json) 定义，变更记录见 [Changelog](../CHANGELOG.md)。本包当前通过 GitHub monorepo 子目录安装（见双语 README）。

## 按任务阅读

| 任务 | 文档 |
|---|---|
| 安装、配置、功能与限制 | [中文 README](../README.md) / [English](../README.en.md) |
| 没有读数、登录或密钥问题 | [用户排查](troubleshooting.md) |
| provider、来源、账户和模式的含义 | [领域术语](../CONTEXT.md) |
| 修改代码、构建与测试 | [开发指南](development.md) |
| 找代码入口、理解身份和刷新流程 | [架构与验证](architecture.md) |
| 产品范围和有效设计决定 | [设计共识](design-consensus.md) |
| 扩展来源、核对金额与字段 | [适配器指南](adapters.md) |
| 宿主契约及版本边界 | [平台说明](platform-notes.md) |
| 尚未验收与暂缓事项 | [待办清单](backlog.md) |

## 维护边界

- 当前文档描述现行行为，开放事项只放待办清单，已交付变更只放 Changelog。验证结果注明环境（fixture/假服务还是真实账户）与实际范围。
- 依赖版本、脚本和支持声明以 `package.json`、`package-lock.json` 和 monorepo 根目录 CI 配置为准。常青文档不保存某次本机安装日志和临时路径。
- `README.md`、`README.en.md`、`CHANGELOG.md` 与 `docs/adapters.md` 随包分发：它们里面的相对链接必须指向同样打进包内的文件，其余链接一律使用仓库完整 https URL。未打包的开发文档在 GitHub 上用相对链接或仓库 URL。
