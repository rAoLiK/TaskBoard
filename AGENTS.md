# 工程看板协作约定

此目录保存桌面汇总程序和本机缓存。已接入项目以各自 Git 仓库的 `board/tasks:tasks.jsonl` 为准。只做本地提交，禁止推送。请先核对项目、工作树以及具体任务的工程内编号。

## 处理任务

在本机执行 `node board.mjs`。位于其他目录时使用本文件同目录下的 `board.mjs` 绝对路径。数据目录由 `BOARD_DATA` 或程序目录下的 `data` 决定。

| 操作 | 命令 |
| --- | --- |
| 项目与连接 | `node board.mjs projects --json`、`node board.mjs connections` |
| 汇总工程任务 | `node board.mjs sync` |
| 筛选 | `node board.mjs list --project "项目名" --status todo --role ai --json` |
| 详情和工作树 | `node board.mjs show 17 --json` |
| 比较分支 | `node board.mjs compare --project "项目名" --branch feat/test --base main` |
| 领取 | `node board.mjs take 17 --as Codex --version 3` |
| 留言 | `node board.mjs note 17 --as Codex --text "检查进展或待确认事项"` |
| 标记阻塞 | `node board.mjs update 17 --blocked "缺少的输入" --version 4` |
| 解除阻塞 | `node board.mjs update 17 --unblock --version 5` |
| 请求验收 | `node board.mjs submit 17 --result "实际结果" --version 6` |

1. 先读取任务和当前版本，核对所属项目、SSH 连接、目标分支、基线及实际检出的工作树。若工作树有变化，保留其他人的改动。远端跟踪分支不等同于已检出目录。
2. 使用实际代理名称替换示例名称，使用最新编号和版本。任务状态为 `todo`、`doing`、`review` 或 `done`。领取仅适用于未阻塞的待处理任务。命令退出码 2 表示冲突，请重新读取并核对。
3. 将执行过程、验证命令、结果及限制记入看板。`--check` 追加验收项，`--pass` 指定从 1 开始且已有证据的验收项编号，`--commit` 追加实际提交号。三者均可重复。`--branch` 会替换整个分支列表，第一项为开发分支。`--artifacts` 保存结果路径。
4. 已接入项目可在工程中按其 `AGENTS.md` 更新任务，使用 `repoId` 对应文件内的 `id`。桌面命令使用全局编号 `id`。两种路径任选其一，避免重复提交。发现缓存或同步冲突先核对工程最新记录。不要直接改 `data/board.json`。
5. 交付后由人工复核。仅当工程无法直接写入时再按交接消息的 JSON 模板回复。保持任务编号、项目编号和版本原值。只报告实际完成的工作，无提交时保留空数组。不要将密钥、令牌、受限源文件或原始数据粘贴进看板。

## 维护此程序

运行时只使用 Node.js 标准库和原生 HTML、CSS、JavaScript。运行 `npm test` 验证模型、Git、持久化和接口。改变界面后按 [README.md](README.md) 运行浏览器测试。测试仓库和数据应放在临时目录。`data/` 保存实际任务和主机映射，不纳入版本管理。
