# 日程模块 · Calendar

看板展示本周，可切到上周和下周。日记读取文件名所指的那一天。会议日程来自办公日历，会议纪要仍由你在日记里记录。同步不会修改日历或新增待办。

## 在已有工作台安装

需要 Windows PowerShell 5.1、完整的 Windows Python 3.9 或更高版本（含 pythonw.exe）、已登录且可在命令行运行的日历 CLI，以及已开启 JavaScript 查询的 Dataview。运行前请保存看板和日记模板。Git 克隆目录与实际办公库应当彼此独立。首次使用工作台时先按[主说明](../README.md)部署基础页面。

在**克隆目录**打开 PowerShell。将示例中的 CLI 名和办公库路径换成实际值。填写包含 `.obsidian` 的库根目录。已通过更新工具配置过办公库时可以省略 `-Vault`。

```powershell
git pull --ff-only origin main
.\calendar\task.ps1 Install -Cli "calendar-cli" -Vault "D:\MyObsidian"
.\calendar\task.ps1 Status
```

若 PowerShell 无法找到 Python，可在 Install 或 Run 后加 `-Python "C:\路径\python.exe"`。如单位限制执行脚本，请按本机批准的方式安装，不需要修改系统执行策略。

Install 会做三件事。

1. 首次生成仅本机使用的 `calendar/config.local.json`，保存程序绝对路径和办公库位置，立即执行一次同步。命令行需要能在当前 Windows 用户下直接返回 UTF-8 JSON。真实日历与配置不要提交到 Git。
2. 备份后在「管理关注」和「待办任务」两个标题前分别插入日程区，安装 `90-系统/组件/calendar.js`。已存在的日程区不会重复插入。找不到唯一标题时停止，请手动检查。安装只处理看板、日记模板和日程组件，已有日期笔记不会改动。全量工作台更新工具会覆盖受管文件，办公端自定义内容请先单独保留。
3. 注册当前用户的 `ObsidianOffice-Calendar` 任务，登录和每 15 分钟运行。系统休眠期间不唤醒，允许错过后补跑。定时运行使用 pythonw，发生重叠时跳过新实例。无需常驻 Agent。电脑离线、退出登录或日历登录失效会影响同步。

重新打开看板和一篇新日记。今天的日记若已经创建，可将下面整个区块复制到「待办任务」之前。

````markdown
## 00　今日日程 · Schedule

```dataviewjs
await dv.view("90-系统/组件/calendar", { mode: "day" })
```
````

## 后续维护

在相同克隆目录运行下列命令。配置已经存在时，更新或重试安装只用 Install，不再传入 -Cli 或 -Vault。

```powershell
.\calendar\task.ps1 Run        # 立即同步
.\calendar\task.ps1 Status     # 任务状态、最近成功时间、错误码
.\calendar\task.ps1 Install    # 更新视图，重新注册任务
.\calendar\task.ps1 Uninstall  # 只移除定时任务
.\calendar\task.ps1 Rollback   # 撤销最近一次有更改的日程视图安装
```

- 修改本机配置中的 `intervalMinutes` 后执行 Install。`pastWeeks` 和 `futureWeeks` 均默认 1，表示保留上、下各一周的同步范围。范围以外的旧文件保持最后一次同步状态。
- 若安装中途失败，已经生成的配置将保留。编辑配置后执行 Install。更换克隆路径前先在原目录执行 Uninstall。
- 备份在 `%LOCALAPPDATA%\ObsidianOffice\calendar-backups` 下按库和时间存放。回退前校验内容，若安装后有编辑，先对照备份手动合并。备份含本地笔记内容，请仅在办公电脑上保管。撤销日程视图不复原同步数据，彻底停用可先 Uninstall 再 Rollback。
- 脚本不记录 CLI 原始输出和会议正文。仅保留一份最新同步状态，含 `ok`、`lastSuccess`、`attempt`、`error` 或 `detailErrors`。日程文件含会议标题、地点和可能带有访问令牌的入会地址。办公库及其备份应排除在外部同步和公开 Git 仓库之外。

## 接口与异常处理

默认参数模板见 [config.example.json](config.example.json)。每个参数独立传递。列表命令按周提供 YYYY-MM-DD，结束参数取下一周周一。按实际时段切分并去重，兼容返回结束日当天的结果。额外查询开始前一天，照顾按开始时间筛选的跨夜会议。若 CLI 只查开始时间，早于该日开始的长会议仍可能遗漏。

- 列表须为数组。`itemId` 和开始时间共同标识会议实例。使用 `subject`、`start`、`end`、`location`、`isAllDay`、`isCancelled`、`legacyFreeBusyStatus`、`changeKey`、`onlineMeetingUrl` 等字段。无时区时间按北京时间处理。只有返回明确拒绝标记时才排除已拒绝会议，不从暂定或空闲状态推断拒绝。
- 列表缺少入会地址时可按实例查询详情，默认每轮最多 30 次，`detailLimit` 设为 0 可关闭。只提取 `onlineMeetingUrl`，不解析正文。相同实例和版本复用补查结果。没有详情链接时标题保持纯文本，有安全的 HTTPS 入会地址时才提供入口。详情补查失败不影响会议展示。列表命令返回了完整数组才可可靠同步，若 CLI 在登录失效时错误返回成功的空数组，无法区分真正空日程。
- 按日保存到 `80-数据/日程/YYYY-MM-DD.json`，包含 `date` 和 `events`。事件包含 `id`、`title`、`start`、`end`、`location`、`allDay`、`status`、`url`、`meetingUrl` 和缓存标记。无会日期保存空数组，未同步和文件异常单独提示。全部列表查询校验通过后才开始写入，各日独立原子替换，未变化的日文件不重写。磁盘写入中断时可能更新了部分日期，排除故障后再执行 Run。
- 视图每 30 秒检查当前范围和状态。会议时长按当天实际覆盖区间累计，冲突会议分别计时。周统计按实例去重。日期边界为北京时间周一零点。超过两个同步周期且超过 30 分钟未成功时显示延迟。
- `cli-failed` 或 `timeout` 时检查 CLI 路径、登录及联网。`invalid-json`、`expected-list` 或 `invalid-event` 表示输出格式和预期不一致。`result-limit` 表示单日查询仍触及上限。`review-section-headings` 表示已有同编号区域或目标标题不唯一。计划任务注册失败时可先用 Run 手动同步。
- 通过 `python tests/test_calendar.py` 及 `node --test tests/calendar.test.cjs tests/project.test.cjs` 验证虚构场景。实际登录、任务注册、休眠恢复及 Obsidian 主题样式需在办公环境验证。
