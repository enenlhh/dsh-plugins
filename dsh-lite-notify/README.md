# Lite Notify（`dsh-lite-notify`）

[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 的会话提醒插件：任意会话**完成任务、失败、或等待你批准/回答**时，通过系统通知、提示音和标题闪烁提醒你；窗口聚焦时默认不打扰（等待你处理的事件会在你离开窗口的那一刻补发）。

English summary is provided at the bottom of this file.

## 它解决什么问题

让 agent 长时间跑任务时走开，是最常见的浪费时间的场景：任务结束了没人知道，或者 agent 卡在"等你确认权限"上干等。本插件为 DSH 的 Web GUI 补上会话级提醒能力。

## 通知的事件

| 事件 | 触发时机 | 优先级 | 默认 |
|---|---|---|---|
| 等待批准 | 工具权限确认等待你操作（approval） | 高 | 开 |
| 提问 / 计划确认 | `ask_user_question`、计划评审、或其他待交互请求 | 高 | 开 |
| 任务失败 | 会话真正停下来，且最新未读回合以执行错误结束 | 高 | 开 |
| 任务完成 | 会话真正停下来且没人读过（含"人不在时完成"） | 低 | 开 |

「真正停下来」的含义：会话没有在运行、收件箱没有排队输入、没有已启用自动续行的活跃 goal，并且整棵子代理树都已空闲。某个回合结束但对话还会自动往下走时，完成/失败提醒先挂起，等最终静默后再发一条，正文取最后一个已完成回合；子代理的子会话不单独发完成通知，它们发起的审批/提问仍会提醒。

数据源是 DSH Web 客户端的 `uiSession:sessionStatus` 状态表（运行状态、最高优先级待交互、完成未读、失败标记），由官方 `dsh-client-ui-session-status` 提供；排队输入、goal 阶段和子代理父子关系读取客户端会话列表的投影，goal 的进程内续行开关在存在 goal 插件时通过其 Remote 读取（goal 插件缺失时没有自动续行可等）。会话名和回复预览都在本地处理。仅在启用 AI 总结且需要投递完成或失败的系统通知时，插件才会请求所选模型。

## 防打扰设计

- **失焦才通知**（默认）：`document.visibilityState` + `window.hasFocus()` 判定；可在设置中改为"总是"。
- **合并去重**：同一波事件只发一条通知，等待你的事件优先于完成事件。
- **等待事件不丢**：审批/提问在你盯着窗口时到达不会消失——你离开窗口的那一刻补发，通知正文注明"另有 N 个会话在等待处理"。
- **结束才提醒**：完成/失败事件先按"整棵树静默"复核；运行中、有排队输入、goal 会在下一轮自动继续、或仍有子代理在跑都不算结束，事件继续挂起，回到窗口会取消挂起的提醒。
- **重试风暴冷却**：同一会话的等待提醒有 60 秒冷却，审批被反复触发不会轰炸；冷却结束后，同一请求仍在等待时会再提醒一次。已处理的请求会从待发队列移除。
- **事件过滤**：四类事件可独立开关。
- **短防抖**：800ms 内的事件合并为一个突发再投递，连续回合与批量收尾不会轰炸。
- **点击通知跳回窗口**：点击系统通知直接聚焦 DSH 窗口。

## 提醒渠道

1. **系统通知**：Web Notification API（桌面 App 与浏览器都支持）。首次使用需在插件设置里点"启用系统通知"授权；标题为事件类型，正文按"通知内容"设置生成。**点击通知直接打开产生事件的那个会话**（并聚焦窗口）。
2. **提示音**：WebAudio 合成的双音提示，无需音频资源文件。"任务完成"是上升音对，"需要你处理"是区别明显的双短鸣，靠音色即可分辨事件类型。音频上下文被浏览器挂起时跳过当次提示音（不积压、不爆音），系统通知与标题闪烁不受影响。
3. **标题闪烁**：`🔔 N · 原标题` 与原标题交替闪烁，N 是需要你处理的会话数。会话被读掉后自动停止并恢复原标题；应用自己改标题时闪烁基线自动跟随。

## 通知内容（正文方案）

在设置里三选一：

| 方案 | 通知正文 | 代价 |
|---|---|---|
| 会话名 | 会话名 · 工作区名 | 无 |
| **回复预览**（默认） | 平台提供的回复开头约 120 字，缺少预览时显示会话名 | 无 |
| AI 总结 | 由你选择的模型把最新回复压缩成一句话摘要（默认 ≤20 字，提示词可自定义） | 完成类通知延迟数秒；消耗所选模型的 token |

- **AI 总结按需生成。** 提醒开关、相应事件、窗口状态和系统通知权限均允许发送时，客户端按会话和回合编号请求摘要。宿主只向所选模型发送该回合可见回复中的最多 4000 字。多个客户端对同一回合的请求共用一次生成。
- 系统通知最多等待 6 秒。超时、生成失败或回合不匹配时，使用本轮回复预览或会话名。等待期间已读、关闭提醒或卸载插件会取消这条通知。
- **总结提示词可自由编辑**（设置里 AI 总结模式下）：内置默认 / 中文·English 两种风格一键填入，也可以自己写——语气、长度、语言偏好都在提示词里控制；留空即用默认。默认提示词对用户本人说话（第二人称、≤20 字），不是客观转述。
- **审批和提问**在合并提醒后直接发送，始终使用本地内容。
- 如需让回复内容留在本地，可选择「会话名」或「回复预览」。关闭提醒会阻止后续摘要调用，已经发送给模型的内容无法撤回。

## 设置

在 **插件 → Lite Notify → 配置** 中调整（设置实时保存，无需另点保存）：

- 总开关「启用提醒」（关闭后同时停用 AI 总结）
- 四类事件的开关
- 提醒条件：仅失焦时（默认）/ 总是
- 提示音开关、标题闪烁开关
- 通知内容：会话名 / 回复预览（默认）/ AI 总结；AI 总结下可选择总结模型（来自当前模型目录）
- AI 总结下还有总结提示词：可编辑文本框 + 内置风格（默认 / English·中文），失焦保存，预设按钮一键填入
- 系统通知授权状态与"测试提醒"按钮

配置存储在 profile 的 `lite-notify` 命名空间，手改 patch 文档也有效（结构见 `src/shared/config.ts` 的 `NotifierConfig`，解析永远不会抛错，坏字段回退默认值；`0/1` 与 `'true'/'false'` 也是合法布尔写法）。

## 已知边界

- **失焦判定是窗口级的**：完成/失败类事件在窗口聚焦期间发生则直接跳过，不会在你离开后补发。侧边栏的未读标记仍然会显示这些会话。
- **"标记为未读"也会触发"任务完成"通知**：状态表不区分手动标记与真实完成，手动标记属于低频操作，文案按最常见的真实完成设计。
- **完成判定的订阅范围**：排队输入来自 `inbox` 投影，goal 续行开关来自 goal 插件的进程内激活状态，子代理树来自会话列表的 `origin`/`parentId`。缺少这些服务的 profile 会退化为只看会话运行状态；子代理的完成计数不单独提醒，标题闪烁同样只统计根会话。
- **回复预览的覆盖范围**：预览来自平台投影，只覆盖本连接覆盖过的会话；冷会话自动回退到"会话名"。
- **AI 总结的边界**：未配置模型、模型调用失败或超时会自动回退；宿主会在内存中暂存本轮可见回复的开头。回复按「会话 + 回合」暂存，回合结束后最多保留 60 秒；连续紧接的下一回合不会提前清掉刚完成轮的摘要或本轮预览。手动中止、达到最大输出长度等非 `error` 结束按平台状态表规则归入「任务完成」提醒。
- **面板遮挡**：设置等面板盖住会话视图时，平台照常确认已读，该次完成不会提醒（平台确认机制的限制）。
- **卸载会话的未读残留**：已关闭/卸载会话的未读记录会持续计入标题闪烁计数，直到宿主重启或插件重载（平台限制）。
- **浏览器拒绝通知权限时**，提示音与标题闪烁不受影响。
- **系统级通知关闭无法检测**：若在系统设置中关闭了本应用的通知，通知会被系统静默丢弃，插件无法感知；提示音与标题闪烁不受影响。
- **桌面端点击通知的原生聚焦**：点击通知会尝试切换到对应会话并聚焦窗口；桌面壳是否把应用窗口带到前台取决于宿主对通知点击的处理，请以实测为准（浏览器场景由系统处理）。
- **提示音依赖页面曾有过用户交互**（浏览器自动播放策略）；日常使用中你操作过页面即可，必要时用"测试提醒"按钮激活音频上下文。
- **标题闪烁的后台节流**：窗口长时间后台后，浏览器可能把闪烁降级为约每分钟一次（系统通知是主通道）。
- **依赖缺失时静默停用**：客户端服务缺失或改名时，插件按平台约定静默停用（无错误提示）；设置服务缺失只影响配置界面，提醒核心仍工作。
- **Windows 通知**：依赖宿主对 Windows 通知 AppUserModelID 的配置，本插件无法补救宿主层缺陷；Windows 投递未经实测。
- **手机推送（ntfy/Bark）尚未包含**：规划为本插件的 v1.1（需增加 Host 半部）；当前版本只做本地渠道。
- 提醒状态只在本机客户端内存中，Host 重启或页面刷新后，"页面加载时已在等待的批准/提问"仍会提醒一次（窗口失焦时），但更早的完成事件不会重放。
- 设置页的"测试提醒"会逐渠道回报结果（通知是否已发送、提示音是否被浏览器挂起），"试听等待音"可预听等待类事件的音色。

## 安装

已发布到 npm，推荐从 npm 安装：

```bash
dsh plugin --profile web add dsh-lite-notify
```

Desktop（桌面应用）profile：在应用内打开 **插件 → 添加插件（Add plugin）**，输入 `dsh-lite-notify` 并按提示安装、启用；安装后完全退出应用（`Cmd+Q`）再重开。

也可以从 GitHub monorepo 子目录安装（这是 monorepo 中的一个子目录，安装 spec 必须带 `path:`）：

```text
github:enenlhh/dsh-plugins#path:/dsh-lite-notify
```

在 **插件（Plugins）→ 添加插件（Add plugin）** 中输入上面的 spec。本地开发用 `link:` 安装前需先 `npm ci && npm run build`。完整版本变更见 [更新日志](./CHANGELOG.md)。

## 开发与校验

```sh
npm run verify:metadata   # 包元数据、lockfile、npm 版本 pin、files 清单
npm run typecheck         # tsc --noEmit
npm run build             # 重建 lib/（必须随源码提交）
npm test                  # 离线测试（node --test，无浏览器、无 profile 写入）
npm run verify:artifacts  # 临时目录重建并逐字节比较 lib/
npm run smoke:runtime     # 在 node:vm 里加载预构建 client.js 并用假上下文跑通 apply/dispose
```

`lib/index.js` 与 `lib/client.js` 是提交的预构建产物；修改 `src/` 后必须重新 `npm run build`（仓库 CI 会校验产物与源码同步）。

## 许可证

MIT License，Copyright (c) 2026 Honghao Lai，见 [LICENSE](./LICENSE)。

---

## English summary

**Lite Notify (`dsh-lite-notify`)** reminds you when any DSH session finishes, fails, or waits for your approval or answer — via system notification, a synthesized chime (distinct tones for done vs. needs-you), and a flashing `🔔 N · title` document title. A completion counts only once the conversation is truly quiescent: not running, empty inbox, no armed active goal, and its whole subagent tree idle; subagent children never notify on their own. Silent while the window is visible and focused (default `unfocused` condition); waiting-for-you events stay sticky and surface the moment you leave. Per-event toggles, burst merging with waiting-for-you priority, a per-session cooldown against approval retry storms, and click-to-focus notifications. Session names and previews stay local. Optional AI summaries send up to 4,000 characters of the matching reply to your chosen model only for eligible completion or failure notifications. Disabling reminders stops new summary calls. Events (completed/failed/approval/question), condition, and channels are configurable in the plugin row settings. Install with `github:enenlhh/dsh-plugins#path:/dsh-lite-notify`. MIT © Honghao Lai.
