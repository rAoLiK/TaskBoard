# 工程看板

中文 HTML 工程看板。每个接入的 Git 工程在自己的本地 `board/tasks` 分支保存一份 `tasks.jsonl`。桌面按项目、状态、分支汇总，浏览器和命令行的修改直接提交到相应工程。仅在本地保存。运行时只需 Node.js 标准库，无需安装 npm 包或构建前端。

## 启动

Windows 双击 **启动看板.cmd**。再次运行会打开已有实例。关闭浏览器后服务仍在本机运行，双击 **停止看板.cmd** 结束服务。

| 环境 | 用途 |
| --- | --- |
| Node.js 20 或更高版本 | 本机服务与 AI 命令行 |
| Git | 获取分支、提交和工作树。普通目录也可以管理任务 |
| OpenSSH 客户端 | 连接已有免交互登录配置的服务器 |
| 服务器端 Node.js 20+ 和 Git | 通过已有 SSH 连接读取 Git 和更新任务，无需部署常驻程序 |

在 Windows、Linux 和 macOS 的项目根目录也可以运行以下命令。

~~~sh
node board.mjs serve
~~~

前台服务默认监听 `http://127.0.0.1:4178/`。如默认端口被占用，请使用终端输出的实际地址。可用 `--port 4180` 指定其他端口。`open` 会后台启动并打开浏览器，`start` 只启动，`stop` 关闭。仅供本机使用，不要将端口转发到公网。

直接双击 `index.html` 时，若同目录的服务在默认端口运行且浏览器没有离线任务，会进入本机看板。其他情况下使用独立的浏览器离线副本，数据受浏览器存储容量和清理策略影响。离线副本不读取 Git，也不与命令行同步。可以用 JSON 备份在两种模式间迁移。

## 接入工程任务

1. 在 **项目管理** 里添加工程根目录，每个仓库只添加一次。已有的关联工作树共享任务。普通目录和未接入的项目仍使用桌面数据。
2. 选择 **接入任务**。已有 `board/tasks` 时用空项目读取。首次使用可新建任务分支，写入该项目当前的桌面任务。接入前请确认目录，工程已有任务分支时程序拒绝覆盖。
3. 要让开发 AI 主动维护任务，把 [工程协作约定](templates/AGENTS.md) 合并到工作分支根目录的 `AGENTS.md`，保留原说明。在根目录 `CLAUDE.md` 内用 `@AGENTS.md` 引入，或在已有的 `.claude/CLAUDE.md` 内用 `@../AGENTS.md` 引入。独立旧分支也需要这段入口。新会话在工程中工作时按约定读取和更新任务。

桌面命令与网页等效。`--init` 只用于首次创建。已有任务分支时省略它。

~~~sh
node board.mjs project MyProject --path ../MyProject --base main
node board.mjs link --project MyProject --init
node board.mjs sync
~~~

### 工程内数据

`git show board/tasks:tasks.jsonl` 查看所有任务，`git log -p board/tasks -- tasks.jsonl` 查阅变更。各开发分支共用同一条独立历史，切换工作树无需同步多份文件。任务分支不参与开发分支比较。

~~~json
{"id":1,"title":"核对生成器与验证快照","status":"doing","branches":["feature/rtl"],"role":"ai","owner":"Codex"}
~~~

每行一个 UTF-8 JSON 对象，文件上限 2 MiB。只需正整数 `id`、标题 `title`、状态 `status`。状态可填 `todo`、`doing`、`review` 或 `done`。工程内编号保留不变，新增取最大值加一。网页和桌面命令使用跨项目编号，任务详情中的工程任务编号与 `show --json` 的 `repoId` 对应文件内的 `id`。

| 可选字段 | 约定 |
| --- | --- |
| `branches`、`commits` | 字符串数组。首个分支为开发分支，提交号只写已验证的 SHA |
| `role`、`owner` | `ai` 或 `human`，可附负责人。默认未分配 |
| `priority`、`due` | 默认 P2，可用 P0 至 P3。日期格式为 YYYY-MM-DD |
| `description`、`blocked`、`result`、`artifacts` | 范围、阻塞、验证结果和工程相对路径 |
| `checks`、`archived` | 验收项为 `{"text":"复核结果","done":false}` 的数组。归档用 `"archived":true`，保留编号和行 |
| `note` | 最新交接备注。以前的版本查 Git，桌面协作记录另行保留 |

开发 AI 按任务和工程证据更新状态。看板不会仅根据提交数认定通过，也不会启动代理或仿真。Agent 离开桌面也可以用临时工作树提交任务，具体步骤见 [协作约定](templates/AGENTS.md)。一次只占用任务分支直到该次修改提交，避免长期检出。桌面写入时核对工程最新提交和任务版本，遇到其他编辑、文件错误或离线会拒绝覆盖。检查 **项目管理** 中的提示，修复后刷新。

## 仓库和分支

1. 在 **项目管理** 中添加本机目录，或先添加 SSH 连接。SSH 目标填写已配置的别名或 `user@host`。非标准端口、密钥和跳板机沿用本机 OpenSSH 配置。连接使用已验证的主机密钥，不接收密码。
2. 服务器项目填写绝对路径。**选择仓库** 默认列出服务器 `~/work` 下的第一层 Git 目录，也可以先填写其他父目录。带有工作树标记的目录通常归属于已有仓库。比较基线可指定为 `main`、产品分支或 `origin/分支名`。**项目协作约定** 中填写入口、验证方法和注意事项，AI 交接时会一并附带。
3. **Git 分支** 显示本地分支、比较基线和有关联任务的远端跟踪分支。搜索或勾选完整列表可查看其他引用。**工作树** 可检查分离 HEAD、未跟踪文件和暂存情况。变更数量按 Git 状态条目统计，未跟踪目录可能计为一项。
4. **比较** 按两个分支包含的提交计算领先和落后，文件统计采用共同祖先到目标分支的差异。相同分支显示最近历史。最多显示 40 条提交和 150 条文件记录。分支页和任务的 **Git 变更** 均能关联提交。
5. 本机仓库的 **新建分支** 经确认后从指定 SHA 创建引用并可关联任务，保留原检出和未提交内容。服务器的 **分支命令** 只生成命令，可选择独立工作树。关联计划分支后，需在服务器执行命令并刷新才能读到真实分支。

服务器的代码分支只读。看板仅在明确接入的路径写入 `board/tasks` 的单个文件，保留原检出和暂存区。任务提交优先使用工程 Git 身份，缺失时该次提交使用 `Engineering Board <board@localhost>`，不修改 Git 配置。程序不会执行 `fetch`、`switch`、`merge` 或 `push`。浏览器前台约每 30 秒更新工程任务和 Git 状态，亦可点 **刷新**。SSH 失败时标明缓存。

## 协作

- **新建任务** 可填写优先级、责任方、截止日、阻塞原因和验收项。优先级从 P0 到 P3 递减。关联分支的首项是开发分支，后续分支用于联调或对照。
- **按状态** 支持拖动。**按分支** 将同一任务显示在所有关联行，同项目内跨行拖动会把来源分支换成目标分支。只更新任务数据。**列表** 可按列排序和直接修改状态。
- **交给 AI** 保存指派并生成交接内容。已接入项目默认交由工程 AI 直接维护对应行。另可选择本机命令行或人工确认的 JSON 回填，后者在 **交付与验收 → 粘贴 AI 回填** 中预览。
- **提交验收** 记录交付结果。人工可追加意见、退回或验收通过。**协作记录** 支持按项目、类型和关键字检索。归档可恢复。
- 按 `N` 新建任务，按 `/` 搜索，按 `Ctrl + Enter` 保存，按 `Esc` 关闭对话框。任务打开时地址中的 `#task-编号` 可在同一台电脑上再次访问。

### 本机 AI 命令行

在看板根目录运行，或把 `board.mjs` 换成绝对路径。编号和分支仅用于演示。更多操作见 [AGENTS.md](AGENTS.md) 和 `node board.mjs help`。

~~~sh
node board.mjs projects
node board.mjs list --status todo --json
node board.mjs show 17 --json
node board.mjs take 17 --as Codex --version 1
node board.mjs note 17 --as Codex --text "已核对起点和工作树"
node board.mjs submit 17 --as Codex --result "实际改动、验证命令和结果" --pass 1 --commit abc1234 --artifacts reports/run.md
~~~

任务版本随修改递增。旧窗口遇到冲突时，可用 **核对并合并** 保留双方各自修改的字段，逐项选择有分歧的值，复核草稿后保存。也可下载草稿留存。各任务可以并行处理。本机网页约每 4.5 秒检查任务变化。离线副本适合单窗口使用。

## 备份与迁移

工程任务跟随本地 Git 仓库。迁移时保留 `.git` 和 `board/tasks` 分支，单独复制检出的代码目录或从未推送的上游重新克隆都会缺少本地任务。新电脑添加同一工程后选 **接入任务**。也可在工程目录制作本地 Git 包，下面的 `main` 应替换为实际开发分支。

~~~sh
git bundle create ../project.bundle --branches --tags
git clone -b main ../project.bundle ../project-copy
git -C ../project-copy branch --no-track board/tasks origin/board/tasks
~~~

Git 包只包含已提交的内容，未跟踪文件和本机报告单独保管。目标机上可直接从这些工程重新汇总。需要保留桌面编号、历史记录和设置时再迁移桌面备份。

| 方法 | 内容和用法 |
| --- | --- |
| 完整备份 JSON | 项目路径、任务、验收、协作记录。恢复会替换当前数据，先校验和预览。仅导入可信文件 |
| 迁移包 ZIP | 程序、测试、说明和当前看板数据。可选带上 SSH 目标地址。目标机解压后启动 |
| 复制整个文件夹 | 先停止服务，再复制整个目录，保留 `.git`、`data` 和历史备份 |
| Markdown | 当前筛选的任务报告或单项交接文本，仅供阅读 |

迁移包不收集 SSH 密钥、工程写入授权、服务器源码、项目产物、运行日志、Git 缓存和仓库历史。看板上的路径和交接内容可能含内部信息，请按工程权限保管。目标机需要 SSH 登录条件。未带连接设置时按原名称添加，再在 **项目管理** 中 **重新接入**。恢复桌面备份不会回滚工程任务，刷新时以已接入的仓库为准。

~~~sh
node board.mjs export snapshot.json
node board.mjs pack engineering-board.zip
node board.mjs restore snapshot.json --yes
~~~

`data/` 被本仓库的 Git 忽略。`board.json` 包含本机项目设置、协作记录、任务缓存及未接入的桌面任务。`connections.json` 保存连接别名和地址，`task-access.json` 保存允许读写任务的目标，`git-cache.json` 为状态缓存。默认保留 14 个写入日的首个修改前快照，导入前单独备份。主文件损坏时先停服并保留原文件，再从 `data/backups/` 复制经核对的备份为 `data/board.json`。通过环境变量 `BOARD_DATA` 可指定独立数据目录。

## 维护与验证

`web/model.js` 是浏览器、服务和 CLI 共用的数据校验与状态流转模块。`lib/store.mjs` 负责写锁和原子替换。`lib/git-read.mjs` 可在远端通过标准输入运行。`lib/connections.mjs` 负责连接和缓存。`lib/portable.mjs` 明确列出迁移包内容，新增源文件时同步更新。

~~~sh
npm test
npm ci --ignore-scripts
npm run test:ui
~~~

第一条命令只用 Node.js 和 Git。后两条用于可选的真实浏览器测试，安装的开发依赖只有 `playwright-core`。Windows 默认使用已安装的 Edge，其他系统默认 Chrome，可通过 `BROWSER_PATH` 指定 Chromium 系浏览器可执行文件。测试使用临时数据和临时仓库。
