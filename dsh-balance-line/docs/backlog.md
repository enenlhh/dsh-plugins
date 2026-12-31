# 待办与验证边界

此处只维护尚未完成的事项。已交付变更见 [Changelog](../CHANGELOG.md)。本清单只记录未完成的现场核对事项，不把早期版本的验收当作当前宿主上的验收。

## 需要真实环境补验

| 项目 | 已有证据 | 完成条件 |
|---|---|---|
| OpenAI Admin 本月消费 | 假 Admin Key、注入 UTC 时钟及严格分页 fixture；源码覆盖独立凭据、固定 HTTPS、失败/取消/跨月、RPC 与双语渲染；2026-11-06 用户在本地 Desktop 重载后确认状态行成功读取非零组织月消费 | 读取成功尚不等于总额对账，仍需在用户授权下核对同 UTC 月范围的 Costs/官方账单；另验新 Admin 设置、tooltip、明暗与窄屏。不以查询时间承诺数据已入账或最终账单 |
| 火山引擎账户余额与套餐窗口 | 余额 V4 签名固定已知向量测试、假 fetch 全流程测试；0.1.3 套餐 POST 签名通过 `volc-sdk-golang` 官方已知向量逐字节断言（GetCodingPlanUsage / GetAFPUsage），Coding Plan / Agent Plan 两种字段形态解析、双套餐并存隔离、Host/Client key 一致与缺 SK 零请求测试 | 用真实火山子用户 AK/SK 核对账户余额与控制台一致；用订阅 Coding Plan 与 Agent Plan 的账号分别核对 5h/周/月已用百分比与重置倒计时；实测子账号查询套餐所需的最小 IAM 权限策略名；确认非 `cn-beijing` 区域套餐在 `cn-beijing` 签名下的表现 |
| DeepSeek 账号登录余额 | 0.4.9 使用宿主账号服务；假登录覆盖充值/赠送、无登录、换号、签出、晚响应、非法金额、RPC及渲染 | 早期版本曾在 DSH 0.2.2-rc.3 核对过真实余额（验收归档未保留）。需在本包支持的 DSH `^0.4.0-rc.1` 上复测签出与换号后旧账户余额清除 |
| Kimi Code / Moonshot | 0.4.6 曾对国内 Code 接口读取5h/7d；当前测试覆盖新旧响应与月额度 | 月额度、国际区域及 Moonshot 余额的真实账户对照 |
| Sub2API | 固定源码研究和解析测试 | 指定版本实例的真实响应、金额单位与窗口对照 |
| OpenRouter 账户余额 | 请求/解析测试覆盖 2026-12-31 实测的 `total_credits`/`total_usage` 与 `free_model_daily_requests` 形状、旧拼写兼容、负余额、身份字段不进入读数、补充请求失败隔离与非法载荷；装配链沿用通用来源流程的假 fetch 测试 | 在设置页“立即刷新”读取并与 OpenRouter Credits 页核对；每日免费请求窗口已显示（0.1.1 起，`free-day`，已用/上限，UTC 次日 0 点重置）；真实账户下确认免费请求计数与 OpenRouter 页面一致 |
| New API（0.1.2 新增） | 推理 Key 模式 billing 两端点、`/v1` 404 回退、无上限哨兵、usage 缺失不伪余额测试；账户钱包模式 `/api/status` 严格汇率校准（失败不猜币种、保留旧值）、裸/`Bearer ` 令牌及未登录信封重试、`userId` 数字校验防 header 注入、只解析 `adminKeyRef` 端到端测试 | 在真实 New API 站点分别核对「API Key 额度」（设上限与无上限 Key）和「账户余额（访问令牌）」（CNY 站与 USD 站）与网页后台数字一致；确认不同 fork 的 `Authorization` 格式与 `quota_display_type` 表现 |
| z.ai 余额、SiliconFlow、MiniMax、StepFun、Xiaomi MiMo（0.1.2 新增/扩展） | 各源请求/解析/镜像/错误码脱敏/固定 origin/拒绝按量 Key 查套餐等假 fetch 与 fixture 测试；MiniMax admin 官方白名单隔离测试 | 在自有真实账号下核对读数与控制台一致；重点实测：① z.ai 国际站余额币种（当前非 `bigmodel.cn` 且无 `currency` 字段时暂记 USD）；② StepFun 国际站按量币种（暂按 `.ai` 记 USD）；③ MiniMax 国内账号在 `api.minimaxi.com` 套餐与 `api.minimax.cn` 按量 Admin 余额权限；④ 小米 MiMo `tp-` Token Plan 周期字段 |
| 凭据保存 | React交互覆盖保存、清除、只读、拒绝和pending；0.4.7/0.4.8曾验证平台凭据选择 | 真实DSH服务内完成保存→实际读取→清除，区分宿主优先级与环境遮蔽 |
| OpenCode非零及异常状态 | 历史接口只观察过全0和ok，字段解析有测试 | 实际非零用量和非ok语义的证据 |
| 视觉 | 当前设置页已在 Desktop 0.2.1-rc.5 实测明暗主题、860×1000 窄屏、原生模式下拉及离页草稿丢弃。另有 SSR 与交互测试，0.4.8 曾验证 input.dock 与 1017 标记共存 | 长名、中文设置页及 warn/critical 视觉；自有控件完整的键盘／焦点与 Tooltip 位置复验 |
| 插件内配置与宿主版本 | 本包面向 DSH `^0.4.0-rc.1` 迁移了 `std:timer` 与 `remote:*` 服务键；React 交互与 SSR fixture 覆盖草稿／Save／Reset／冲突 | 在 DSH 0.4.0-rc.1 实机验证插件行配置入口打开、保存后设置与状态行同步、Reset 恢复；后续宿主发布线先验证 tarball 隔离安装与浏览器 RPC 再调整支持声明 |

## 持续集成与分发

本包校验链 `npm run verify` 全程离线；monorepo 根 CI 统一检查各子包测试与预构建产物同步。本包已发布到 npm（包名 `dsh-balance-line`）。

## 暂缓

- 状态行多账户并排罗列：0.1.2 起后台已按账户实例并发隔离查询同源不同网关/凭据，但状态行一次只展示当前模型所属 provider 的实例，不做多账户并列展示。
- 点击状态行打开设置：等待合适的平台公开能力与明确需求。
- 新数据源：按用户需求重新核对官方接口、授权和单位后决定；旧研究矩阵不构成实施计划。

<a id="non-goals"></a>

## 范围

产品范围和排除项统一在 [设计共识](design-consensus.md#范围) 维护。这里的活体和视觉检查与自动CI分开；发布成功不会自动关闭这些事项。
