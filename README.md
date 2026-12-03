中文 | [English](https://github.com/610la/dsh-notification-center/blob/main/README.en.md)

# DSH 通知中心插件

> ⚠️ 本插件为第三方社区插件，**非 DeepSeek Harness 官方出品**。

> 本仓库是 [610la/dsh-notification-center](https://github.com/610la/dsh-notification-center) 的 fork，
> 改动见下方「本 fork 的改动」。

DSH 的**通知中心**：对话、任务完成后，自动在浏览器弹出**系统通知**并播放**提示音效**——切到别的窗口也不会错过。

## 本 fork 的改动

1. **任意会话完成都会提醒**：页面轮询不再按会话过滤（原版只提醒「当前页面打开的那个会话」）。
2. **页面无法通知时有宿主兜底，且默认所有提醒都弹宿主小窗**：浏览器最小化久了会被冻结/休眠（甚至被丢弃），
   页面 JS 停止运行，浏览器通知和音效都发不出来。为此宿主进程会弹一个**置顶小窗**
   （右下角、10 秒自动关闭、带系统提示音），**不依赖 Windows 通知设置**。
   - 默认策略 `always`：页面开着也弹宿主小窗（更可靠；页面此时只补音效，不再重复弹浏览器通知）
   - 想恢复「页面开着就走浏览器通知、只有页面冻结/关闭才弹宿主小窗」：设环境变量
     `DSH_NOTIFY_POPUP_MODE=auto` 后重启 DSH
   - 不采用 Windows toast：非打包桌面进程在 Windows 11 上发的 toast 不会进入系统通知数据库
     （`%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db`），即根本不会显示。
3. **修复插件重载后通知静默**：内存队列的事件 id 由 0 起步，重载后页面里的 `lastId` 会大于新 id，
   之后的事件全被 `after` 过滤。改为时间戳起步。
4. **等待用户输入/审批都会提醒**：`ask_user_question` 立即提醒；审批走 `approval/request` 瀑布钩子
   （仅当会话策略真的要求用户决策时触发，不会误报）。
5. **诊断/测试端点**：
   - `GET /dsh-notification-center/diag` — 补丁版本、宿主弹窗模式、页面轮询状态、最近事件与入队记录
   - `GET /dsh-notification-center/native-test?title=&body=` — 立刻弹一个宿主置顶窗（直连）
   - `GET /dsh-notification-center/push-test?title=&body=&kind=&reason=` — 走**和真实完成完全相同**的链路
   - 宿主弹窗的 spawn/exit 诊断日志：`%TEMP%\dsh-notify-popup.log`
   　（正常应为 `spawn` 后约 10 秒才出现 `exit`；若 `exit` 立刻返回说明窗口没建起来）

## 功能一览

- 🔔 **浏览器系统通知** + **提示音效**（内置 21 种，全部可换）
- 🖥️ **原生系统通知**：打包成桌面应用（Electron/Tauri）时自动改用宿主进程的原生系统通知，不受壳的权限限制
- 🎚️ **每个事件独立配置**：通知开关、音效类型、自定义音效文件/URL、音量
- 🚫 手动停止/打断生成**默认不通知**；报错、超长、被阻塞会提醒
- ⏰ 模型请求权限/批准时**立即提醒**（不受冷却限制）
- 💾 设置自动保存，刷新不丢失

## 安装（DSH）

一条命令即可（推荐）：

```bash
dsh plugin --profile web add @lyhalal/dsh-notification-center
```

重启 DSH 后生效，浏览器端自动加载，无需其他配置。

> 手动方式（等价）：在 DSH 项目目录 `npm install @lyhalal/dsh-notification-center`，
> 并在 host 的 `cordis.yml` 的 `plugins` 下加一行：
> ```yaml
> plugins:
>   - from: '@lyhalal/dsh-notification-center'
> ```

## 使用

- **输入栏左侧 🔔**：快速开关「浏览器通知 / 完成音效」、授权通知权限、测试
- **设置 → 通知中心**：完整配置
  - **总开关**：浏览器通知、完成音效、通知权限、浏览器通知测试、冷却间隔
  - **事件**：对话完成、子任务完成、Workflow 完成、后台任务完成、等待批准
  - **停止原因**：报错停止、超长截断、被阻塞、其他原因、手动停止/打断
- 每个分类点开后可设置：**音效类型**（21 种内置 / 静音 / 自定义文件 / 自定义 URL）、**音量**、**开关**；选择音效时立即试听

## 系统通知

- 在**浏览器**里使用时，走网页系统通知（首次需在地址栏授权）
- 打包成**桌面应用**（Electron/Tauri）后，自动改用**宿主进程的原生系统通知**（Windows 通知中心 / macOS 通知中心 / Linux notify-send），显示名为 `DeepSeek Harness`，**不依赖浏览器权限**，即使壳禁用了网页通知也能正常弹
- 打包环境下设置里的「通知权限/授权」会自动隐藏（原生通知无需浏览器授权）

## 提示

- 浏览器环境首次使用请**允许通知权限**：点「授权」或点「测试」
- 音效需要页面内有**任意一次点击**后才会响（浏览器自动播放策略）
- 手动停止/打断生成**默认不通知**，需要的话可在「停止原因 → 手动停止/打断」打开

## 卸载

```bash
dsh plugin --profile web remove @lyhalal/dsh-notification-center
```

## 链接

- npm 主页：https://www.npmjs.com/package/@lyhalal/dsh-notification-center
- GitHub 仓库：https://github.com/610la/dsh-notification-center
