# 架构与契约地图

维护原则：目录迁移同时更新本文。外部名称和持久化字段保持原样；模块名称可以更清楚，协议不能跟着内部变量重命名。验证入口见 [测试说明](testing.md)。

## 运行与依赖

主窗口侧栏的「官方社区」（`navigate_app` 的 `community` 页）仅嵌入 NovelAI Explore 人工审核的公开图库和作品详情。访客会话在内存中隔离，页面跳转和作品图片来源使用白名单，禁止子框架与视频。应用顶栏提示用户右键点击作品图片，选择「导入到提示词」。

作品图片的原生右键菜单「导入到提示词」从已校验的官方缩略图或详情图 URL 提取作品 ID，匿名请求 Explore 的 `GET /post/{id}` JSON 记录。主进程核对记录 ID 和公开审核状态，从 `image.nai_metadata` 还原生成配置，通过 `community:image-prompt` 通知获取记录、解析和导入结果。导入按现有载入偏好打开生图创作，无需额外获取图片文件。

Electron 主进程是唯一应用宿主，窗口和 MCP 客户端共享服务、任务与数据。独立 Node MCP 代理只负责 stdio 与宿主桥接，不持有另一份业务状态。开发数据为 novel-prompt-dev；安装版使用 Electron userData。显式 NOVELPROMPT_USER_DATA 覆盖能力保留，开发版拒绝安装版目录及其父子目录；当前验收按用户约定直接连接现有开发实例，不使用独立 profile。

依赖方向为 app 装配 adapters 与 modules，adapters 调用 modules，modules 使用 providers / infrastructure。renderer 的 app 组合 features，功能使用 renderer/shared；src/shared 只能包含平台无关的模型、契约和规则。preload 只桥接明确授权的接口。

画布入口位于主窗口顶栏右侧，复用同一 Electron 主进程中的独立窗口；词库检索除侧栏悬浮面板外也支持弹出为独立游离窗口（支持置顶与位置记忆）。主窗口、画布与独立词库窗口分别加载 `index.html`、`canvas.html` 和 `tags.html`。主窗口采用自定义顶栏承载多标签页（`TopbarTabs`：生图创作 / 图片精修 / 画师调试，各标签记住独立的 V4.5 / V5 模型版本）、画布入口、全局模型切换、任务中心与自定义窗口控制，侧栏下方挂载悬浮式 `TagSearchPopover` 词库面板、`SkillPicker` 与 V5 免费额度卡片。画布 preload 提供图库、图集和收藏方案读取与变更通知，也可以切回主窗口或打开独立词库窗口。经典工作台、前台 Agent 与费用确认继续由主窗口承接。画布每个标签维护独立文档，项目文件可恢复布局、图片和节点。

画布编辑相机支持 25%～400% 缩放。滚轮、缩放按钮、项目写入和 MCP 相机契约共用倍率范围 0.25～4。读取旧版 `.npcanvas` 或恢复标签时，有限且大于零的越界倍率取最近边界，按新旧倍率比例换算相机偏移以保留视口中心的画布坐标。无法表示的极端中心坐标取最近可表示值。文件格式仍为版本 1。左下角工具栏提供非模态悬浮实时小地图（`CanvasOverview`），按「当前视口 + 全部节点」并集实时缩放投影，支持点击定位、按住视口框连续拖拽平移与滚轮缩放。右键菜单与前台 MCP 动作 `fit_all` 共用适配居中入口，沿用活动标签和版本检查；项目超出最低编辑倍率可覆盖的范围时，保留当前视角并展开悬浮小地图辅助定位。`get_infinite_canvas_context` 的 `document.camera` 返回相对视口中心的屏幕像素偏移 `x`、`y` 和倍率 `zoom`（1 表示 100%）。视角变化更新标签版本及恢复记录，不产生内容改动或撤销步骤。

画布底栏「排列对照」与前台 MCP `arrange_cards` 共用同一编辑事务，仅适用于至少两张独立文生图卡，带素材、底图、参考或其他节点的项目保持原有布局。相同固定种子相邻，随机种子独立，根据视口选择列数，只写卡片坐标并定位全部，原数组、尺寸、参数和输出不动。使用 `undo`、`redo` 恢复或重做位置变化。重复执行相同布局不增加历史步骤。

画布 AI 回复与经典工作台共用 `MarkdownText`。助手回复可显示 Markdown，用户输入按原文展示；回复中的图片只显示替代文本。点击 HTTP(S) 链接经画布 preload 的 `openWebUrl` 调用既有 `web:open` 校验后在外部浏览器打开。

新建的生图节点（含图生图）采用 V5，其他节点采用 V4.5。`shared/canvas-project.ts` 的 `defaultCanvasVersion` 供画布、内置 AI 和前台 MCP 共用。从收藏或图片配方创建的节点继承配方模型，打开 `.npcanvas` 时沿用已保存的模型。配置编辑立即同步到当前节点，点击「完成」返回画布；节点工具栏的「执行」触发已有生成流程，最新结果显示在操作卡内，历次输出保留在节点历史中。从历史中提取为独立图片时保留工作台和版本编号。没有底图时，节点面仅显示图像占位和规格，提示词可在配置中查看；素材面板支持悬停预览浮层（`CanvasMaterialPreview`），工作流连线常显并支持 `Alt+点击` 剪断。

画布的 MCP 入口为前台组的 `get_infinite_canvas_context`（外部工具名保持不变以兼容既有客户端）。窗口按请求从现有标签读取，返回标签、revision、selectedId，以及文档的分页图片、节点、引用关系和结果版本。省略 tab_id 读取活动标签；指定 tab_id 不切换可见标签。关闭窗口时返回 open=false。按 node_id 可读一个节点，配合 output_id 补读特定版本。像素通过 `read_image` 的 name 或 favorite_id 读取。

画布 AI 按时间顺序处理尚未覆盖的消息，长文本与文档分批送入摘要；全部分批成功后才推进边界。旧版未记录完整覆盖的摘要从本地原消息重新建立。画布 AI 的会话、草稿和待采纳建议随已打开的项目标签保留。收起抽屉、切换标签时，`ai:canvas-ask` 仍向原会话返回结果，`CanvasAiRequest.requestId` 对应任务的 `targetId`。同一用户的数据目录自动记住打开的标签、活动标签、视口、选择、会话、草稿与待采纳建议；显式关闭标签会将该标签从下次恢复列表移除。引用以节点编号和当时显示的输出编号或底图编号定位，读取历史结果时复用画布的版本信息。编辑建议在用户点击「应用到画布」时统一检查涉及的节点、底图和运行状态，应用到原标签。卡片执行继续使用现有运行入口与费用确认。

前台工具 `ui_infinite_canvas` 保留同一调用名和扁平参数。ask_ai 省略 mode 时可回答问题或提出待采纳的编辑建议，显式 chat 保留外部调用方的只读约束。窗口与视图动作包括 open_window、close_window、new_tab、switch_tab、fit_all、set_camera、select_node 和 set_ai_drawer。`set_camera(camera)` 复用 `document.camera` 和相同缩放限制，只更新当前视角。`set_ai_drawer(open:true,message_id)` 仅定位当前对话中的指定消息，不切换对话或改写草稿。素材与编辑动作包括 place_image、nudge_node、add_mask_strokes、undo、redo、add_ai_reference、propose_edit、propose_prompt_variant 和 apply_proposal。ask_ai 和 run_operation 属于单独授权执行的动作，须提供 confirm:true 并通过现有 Agent 权限检查。工具描述从与运行校验共用的动作字段表生成，问号表示可选。每次调用先生成 operation_id；除 open_window 外须带活动 tab_id 与 expected_revision，step_delay_ms 默认 300。`close_window` 在全部标签和草稿写入本机恢复记录后关闭窗口。正在编辑或执行任务、恢复记忆暂停或写入失败时，窗口会保留。`extract_output` 提取指定或当前结果。指定 `node_id` 与 `output_offset`、`output_limit` 可按时间顺序列出历史版本，按 `nextOutputOffset` 续读。待采纳消息提供 `edit`、`differences` 和 `references`。执行回执通过 `outputs` 返回本次全部已保存结果，通过 `latestExecution` 提供来源版本、完成与计费状态。`get_app_state.infiniteCanvasVisibility` 和 `get_infinite_canvas_context.visibility` 由主进程提供 `closed`、`hidden`、`minimized` 或 `visible`。`infiniteCanvasOpen` 和 `open` 只表示窗口存在。前台命令在派发时和显示步骤之后复核窗口状态。只读截图不恢复窗口。`ui_capture_infinite_canvas` 等待抽屉过渡和新绘制帧并校验前后状态，返回 `tabId`、`revision`、`selectedId`。运行票据绑定窗口主 frame、动作和唯一新建工作台，主进程按 Agent 来源执行共享任务。

画布 AI 的本地 PNG、JPEG、WebP 附图复用参考图库导入与哈希去重；Markdown、TXT 作为 UTF-8 正文随对话与本机会话记忆保存。外部附件与显式画布引用每条消息合计最多 6 项，每份文档最多 16,384 个字符，当前请求文档正文预算为 48,000 个字符。前台拖放、粘贴与文件选择使用同一入口。发送后图片经现有视觉路由，文档作为用户引用资料随消息传递。附件只参与讨论。只读 `get_infinite_canvas_context` 的 `chat.draftReferences`、`draftAttachments` 与 `message.attachments` 返回各自归属的引用。附图以 `read_image(name=imageName)` 查看；`include_attachment_text=true` 读取待发送文档，加上 `message_id` 则读取指定消息的文档。

画布通过 `canvas:session-save`、`canvas:session-restore` 在当前数据目录的 `data/canvas-recovery` 保存会话。索引原子记录每个标签的原始 CanvasSession、聊天、修订号和项目关联。图片使用既有 `.npcanvas` 读写器生成私有恢复副本，来源与内容未变时与上次检查点共用；平移、编辑文本和输入 AI 草稿只更新索引。成功切换索引后回收已无标签引用的旧恢复包。返回原文件继续保存时核对原有修改时间；文件移走或发生变化时保留本地恢复版本、提示另存为。会话提交失败时窗口保留。

画布撤销与重做按标签保存于内存，使用同一文档中的节点差异恢复一次编辑。平移、缩放与选择不占用撤销步数，拖拽、调整尺寸或采纳一整份 AI 方案各算一步。前台 MCP 的 `undo`、`redo` 使用人工编辑的同一入口，读取文档时 `canUndo`、`canRedo` 指示当前历史状态。精确参考和 Vibe 连线记录具体图片节点身份，旧版项目仍可按既有图片名称读取。重做仅恢复已经存在的结果。

项目文件与恢复包沿用 `NPCANVAS1`，逐张处理并按内容去重。单个项目可超过 256 MiB，单图连同配方上限为 256 MiB，清单上限为 24 MiB。活动恢复索引最多 64 MiB。项目包含布局、节点配置、遮罩、参考图和结果，对话与草稿随本机标签记忆保留。读取错误时，恢复流程先在 `canvas-recovery/quarantine` 保全原始索引及资源，再恢复健康标签；仅对话损坏时保留画布。无法保全或写入本机记忆时，前台可重试或选择仅使用项目文件。打开经过整包校验的项目时，可修复本机同名损坏图片并保留异常原件。

聊天图片可从消息或草稿直接放到原画布并加入引用。内置 AI 与 MCP 共用结构化方案规则，在采纳前展示实际节点、字段变化和连接关系。不能识别的来源和互斥的参考配置会被拒绝。读取消息可查看 `proposalStatus` 和可选的 `proposalIssue`；状态包括 pending、unchanged、stale、unavailable 和 applied。仅当本轮明确引用重绘卡当前底图时，向内置 AI 补充最长边 256 像素的黑白遮罩。Vibe 素材在采纳阶段固化，实际生图仍须另行执行。

## 领域入口与持久化

| 领域   | 当前入口                                                                        | 数据与约束                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作台 | main/modules/workspace/service.ts、discussion.ts、execution.ts                  | userData/data/page-workspaces/<UUID>.json，schema=2；读取现有 schema=1 的迁移逻辑保留。revision、编辑锁和讨论快照必须保留；删除移入 removed。 |
| 生成   | main/modules/generation/service.ts、inpaint.ts；main/providers/novelai/         | 先校验额度，再逐张请求、合成和落库，最后核对两类 Anlas；取消等待当前图片保存，不重试未知写入。                                                |
| 图片   | main/modules/images/library.ts；workspace/image-references.ts、image-cleanup.ts | userData/image-library 下 saved、temporary、workspaces；保留旧 images 读取。图片旁 JSON 记录 schema=1 的实际生成请求；共享引用阻止误删。      |
| 规则   | main/modules/skills/service.ts                                                  | 安装包 skills 只读；userData/skills/user 保存单文件规则或含 SKILL.md 的目录包；设置保存选择，讨论记录冻结 snapshot。                          |
| 任务   | main/modules/tasks/task-manager.ts；main/adapters/ipc/tasks.ts                  | 内存状态；资源互斥、进度、取消模式、目标和 Agent 归属。IPC/MCP 不能各自另建生图队列。                                                         |
| 设置   | main/modules/settings/service.ts                                                | userData/data/settings.json；原子写入、损坏隔离与备份恢复。                                                                                   |
| 收藏   | main/modules/images/recipes.ts                                                  | userData/data/recipes/<UUID>.json 与 recipes/images/<UUID>.png；收藏保存独立原图副本，删除收藏不影响来源图片。                                |

## 核心调用链

人工操作或 MCP 前台命令 → 工作台明确动作 → preload API → 领域 IPC → 工作台用例 → 存储及图片服务。前台命令保留 token、窗口可见步骤、草稿与编辑归属保护。后台 MCP 工具经过权限和输入校验调用同一业务规则，不伪装成人工界面操作。

提交需求 → 创建讨论快照/冻结规则 → 内部 AI 或外部 Agent 回复 → 保存待审核 proposal → 采纳时核对 revision/contextKey → 更新草稿 → 明确生成或重绘 → 保存实际图片和参数 → 浏览/对比候选。viewedVersion 是浏览对象，discussionVersion 是讨论对象，currentVersionId 是采用稿，也是下一次执行底图；三者不能混同。

工作台消息的可选 `event` 使用 `shared/workspace/events.ts` 统一契约。一次生成或画布修图持久化一条 execution，记录来源、全部候选、执行时采用稿、完成/部分完成/失败及独立费用观测；`known` 仅表示余额差可观测，不是供应商逐请求账单。`unknown` 不得按零处理，`not-run` 仅用于尚未进入生成服务。MCP 摘要与桌面状态保留结构化 `latestExecution`，包含原消息编号和观测时间，不代表实时余额或再次消费授权。

聊天主线展示用户需求、Agent 判断、方案及执行结果；正常费用放在结果详情，常规操作放在可展开记录，异常继续显式展示。旧消息只按严格的已知程序格式分类，不改写存储、不猜测其费用归属。任务面板的内存记录不能替代持久化执行记录。模型历史在截取窗口前筛掉可确认冗余的回执，并单记 `filteredRoutineCount`；失败、费用未知、候选、底稿变更和关键决定继续保留。冻结输入记录最近执行与费用的历史观测，旧冻结输入不重算。

画布项目采用 `.npcanvas` v1。文件由签名、长度、JSON 清单和按 SHA-256 去重的原始 PNG 组成，遮罩笔迹、元素位置、配置、来源和视口属于各自文档。保存经原子替换，打开时先核对资源再恢复共享图片缓存。每个操作通过现有 pages 接口建立执行记录及版本，结果作为独立图片加入发起标签。每个标签只获得用户通过原生对话框选中的文件。

## IPC 注册清单

参数、返回值和事件载荷的权威类型是 `src/shared/contracts/api.ts` 中的 Api、IpcContract、AppEvents 与 RendererMessages；桌面命令使用 `contracts/desktop.ts`。主进程 typed handle、preload bridge 和 renderer 依赖同一契约。领域模型位于 shared 对应目录。

| 通道                                                                                                                                          | 注册来源                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canvas:close-ready`、`canvas:close-decision`                                                                                                 | `src/main/adapters/ipc/application.ts`                                                                                                             |
| `canvas:command-reply`、`canvas:command-check`、`canvas:agent-create`、`canvas:agent-generate`、`canvas:agent-image-tool`、`canvas:agent-ask`、`canvas:agent-compact` | `src/main/adapters/ipc/canvas-project.ts`                                                                                                          |
| `canvas:review-prompts`、`canvas:context-reply`、`canvas:output-draft`                                                                         | `src/main/adapters/ipc/canvas-project.ts`                                                                                                          |
| `canvas:session-save`、`canvas:session-restore`                                                                                               | `src/main/adapters/ipc/canvas-project.ts`                                                                                                          |
| `canvas:project-open`、`canvas:project-save`、`canvas:project-close`、`canvas:favorite-image`                                                 | `src/main/adapters/ipc/canvas-project.ts`                                                                                                          |
| `agents:list`                                                                                                                                 | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `ai:canvas-ask`、`ai:canvas-compact`                                                                                                          | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/prompts/task-actions.ts`                                                                      |
| `ai:inpaint-plan-cancel`                                                                                                                      | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/prompts/task-actions.ts`                                                                      |
| `ai:inpaint-plan`                                                                                                                             | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/prompts/task-actions.ts`                                                                      |
| `ai:optimize`                                                                                                                                 | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/prompts/task-actions.ts`                                                                      |
| `ai:preview`                                                                                                                                  | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/prompts/task-actions.ts`                                                                      |
| `ai:test-connection`、`ai:vision-test`、`ai:list-models`                                                                                                            | `src/main/adapters/ipc/settings.ts`                                                                                                                |
| `ai:session-state`、`ai:session-restore` | `src/main/adapters/ipc/settings.ts` |
| `clipboard:read`                                                                                                                              | `src/main/adapters/ipc/application.ts`                                                                                                             |
| `clipboard:write`                                                                                                                             | `src/main/adapters/ipc/application.ts`                                                                                                             |
| `images:scan-reference-cleanup`                                                                                                               | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `images:recycle-references`                                                                                                                   | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:vibe-statuses`                                                                                                                           | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:vibe-reset`                                                                                                                              | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:vibe-encode`                                                                                                                             | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `images:import`                                                                                                                               | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `collections:list`、`collections:create`、`collections:rename`、`collections:delete`、`collections:assign`                                    | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `confirmations:reply`                                                                                                                         | `src/main/adapters/ipc/settings.ts` → `src/main/adapters/desktop/confirmations.ts`                                                                 |
| `db:aiTranslate`                                                                                                                              | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tags/task-actions.ts`                                                                         |
| `db:implications`                                                                                                                             | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tags/task-actions.ts`                                                                         |
| `db:status`                                                                                                                                   | `src/main/adapters/ipc/tags.ts`                                                                                                                    |
| `db:update`                                                                                                                                   | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tags/task-actions.ts`                                                                         |
| `desktop:cancel-frontend`                                                                                                                     | `src/main/adapters/desktop/bridge.ts`                                                                                                              |
| `desktop:reply`                                                                                                                               | `src/main/adapters/desktop/bridge.ts`                                                                                                              |
| `desktop:state`                                                                                                                               | `src/main/adapters/desktop/bridge.ts`                                                                                                              |
| `images:cleanup-retry`                                                                                                                        | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `images:cleanup-status`                                                                                                                       | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `mcp:info`                                                                                                                                    | `src/main/adapters/ipc/application.ts`                                                                                                             |
| `nai:cancel`                                                                                                                                  | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/generation/task-actions.ts`                                                                   |
| `nai:copyImage`                                                                                                                               | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:delete`                                                                                                                                  | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:freeCheck`                                                                                                                               | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:generate`                                                                                                                                | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/generation/task-actions.ts`                                                                   |
| `nai:inpaint`                                                                                                                                 | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/generation/task-actions.ts`                                                                   |
| `artists:catalog`                                                                                                                             | `src/main/adapters/ipc/images.ts` → `modules/artists/catalog.ts` → `providers/quicktagcloud.ts` / `providers/nax.ts`（默认法典，按来源与模型缓存） |
| `nai:list`                                                                                                                                    | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:readImage`                                                                                                                               | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:import-reference`                                                                                                                        | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:recipe`                                                                                                                                  | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:retain`                                                                                                                                  | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:reveal`                                                                                                                                  | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:saveAs`                                                                                                                                  | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `nai:subscription`                                                                                                                            | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `pages:agent`                                                                                                                                 | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `pages:cancel`                                                                                                                                | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `pages:chat`                                                                                                                                  | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `pages:cleanup-removed-images`                                                                                                                | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:clear-image`                                                                                                                           | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:create`                                                                                                                                | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:delete`                                                                                                                                | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:edit`                                                                                                                                  | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:external-cancel`                                                                                                                       | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `pages:external-reply`                                                                                                                        | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `pages:generate`                                                                                                                              | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `pages:image-tool`                                                                                                                            | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/workspace/task-actions.ts`                                                                    |
| `pages:import-dropped`                                                                                                                        | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:import`                                                                                                                                | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:list`                                                                                                                                  | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:read`                                                                                                                                  | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:recover-image`                                                                                                                         | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:removed`                                                                                                                               | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `pages:restore`                                                                                                                               | `src/main/adapters/ipc/workspace.ts`                                                                                                               |
| `prompt:analyze`                                                                                                                              | `src/main/adapters/ipc/tags.ts`                                                                                                                    |
| `recipes:config`                                                                                                                              | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `recipes:create`                                                                                                                              | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `recipes:delete`                                                                                                                              | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `recipes:export`                                                                                                                              | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `recipes:list`                                                                                                                                | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `recipes:update`                                                                                                                              | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `recipes:workspace`                                                                                                                           | `src/main/adapters/ipc/images.ts`                                                                                                                  |
| `reverse:status`、`reverse:install`、`reverse:import`、`reverse:cancel`、`reverse:remove`、`reverse:analyze`、`reverse:score`                 | `src/main/adapters/ipc/reverse.ts`                                                                                                                 |
| `settings:get`                                                                                                                                | `src/main/adapters/ipc/settings.ts`                                                                                                                |
| `settings:save`、`settings:select-ai-profile`                                                                                                 | `src/main/adapters/ipc/settings.ts`                                                                                                                |
| `skills:core`                                                                                                                                 | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:create`                                                                                                                               | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:delete`                                                                                                                               | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:duplicate`                                                                                                                            | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:get`                                                                                                                                  | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:compare`                                                                                                                              | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:merge`                                                                                                                                | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:import`                                                                                                                               | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:import-directory`、`skills:export`                                                                                                    | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:list`                                                                                                                                 | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:reveal`                                                                                                                               | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:setConfig`                                                                                                                            | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `skills:update`                                                                                                                               | `src/main/adapters/ipc/skills.ts`                                                                                                                  |
| `snippets:list`、`snippets:save`、`snippets:delete`                                                                                           | `src/main/adapters/ipc/settings.ts`                                                                                                                |
| `statistics:get`、`statistics:clear`                                                                                                          | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tasks/task-actions.ts`                                                                        |
| `storage:info`、`storage:choose`、`storage:schedule`、`storage:cancel`、`storage:open`                                                        | `src/main/adapters/ipc/settings.ts`                                                                                                                |
| `tag:complete`                                                                                                                                | `src/main/adapters/ipc/tags.ts`                                                                                                                    |
| `tag:search`                                                                                                                                  | `src/main/adapters/ipc/tags.ts`                                                                                                                    |
| `tag:setZh`                                                                                                                                   | `src/main/adapters/ipc/tags.ts`                                                                                                                    |
| `task:cancel`                                                                                                                                 | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tags/task-actions.ts`                                                                         |
| `tasks:cancel`                                                                                                                                | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tasks/task-actions.ts`                                                                        |
| `tasks:clear`                                                                                                                                 | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tasks/task-actions.ts`                                                                        |
| `tasks:list`                                                                                                                                  | `src/main/adapters/ipc/tasks.ts` → `src/main/modules/tasks/task-actions.ts`                                                                        |
| `update:check`                                                                                                                                | `src/main/adapters/ipc/updates.ts`                                                                                                                 |
| `update:download`                                                                                                                             | `src/main/adapters/ipc/updates.ts`                                                                                                                 |
| `update:install`                                                                                                                              | `src/main/adapters/ipc/updates.ts`                                                                                                                 |
| `update:open`                                                                                                                                 | `src/main/adapters/ipc/updates.ts`                                                                                                                 |
| `update:state`                                                                                                                                | `src/main/adapters/ipc/updates.ts`                                                                                                                 |
| `web:open`                                                                                                                                    | `src/main/adapters/ipc/application.ts`                                                                                                             |
| `window:image-preview`                                                                                                                        | `src/main/adapters/ipc/application.ts`                                                                                                             |
| `window:main-action`、`window:open-canvas`、`window:open-tags`、`window:focus-classic`、`window:canvas-action`、`window:tags-action`、`window:tags-pin` | `src/main/adapters/ipc/application.ts` |

## 事件与窗口契约

画布 preload 复用经典窗口的事件桥。两个窗口都接收 `ai:session-changed`、`ai:step`、`nai:account-read`、`nai:step`、`settings:changed`、`snippets:changed`、`skills:changed`、`gallery:changed` 和 `favorites:changed`。经典窗口接收完整的 `tasks:changed` 快照。画布接收活动的画布 AI 任务，最后一项结束时收到同一修订号的空快照。

画布在挂载时订阅 `canvas:close-request`，初次恢复结束后通过 `canvas:close-ready` 启用关闭保护。普通退出和安装更新都等待画布实际关闭，`canvas:close-decision` 拒绝或最终卸载被否决时取消退出。

DesktopCommand.type 包含 snapshot、capture-prepare、capture-end、navigate、apply-prompt、workspace-lock、workspace-release、show-image、frontend。FrontendRequest.action 与 DesktopState 见 shared/contracts/desktop.ts；修改要同时核对主进程桥和渲染命令执行器。

| 事件/桥接通道                                                    | 来源                             |
| ---------------------------------------------------------------- | -------------------------------- |
| `gallery:changed`                                                | `src/preload/api/application.ts` |
| `skills:changed`                                                 | `src/preload/api/application.ts` |
| `settings:changed`                                               | `src/preload/api/application.ts` |
| `tasks:changed`                                                  | `src/preload/api/application.ts` |
| `agents:changed`                                                 | `src/preload/api/application.ts` |
| `ai:session-changed` | `src/preload/api/application.ts` |
| `nai:account-read` | `src/preload/api/generation.ts` |
| `confirmations:changed`、`favorites:changed`、`snippets:changed` | `src/preload/api/application.ts` |
| `community:image-prompt`                                         | `src/preload/api/application.ts` |
| `nai:step`                                                       | `src/preload/api/application.ts` |
| `update:state`                                                   | `src/preload/api/application.ts` |
| `progress`                                                       | `src/preload/api/application.ts` |
| `ai:step`                                                        | `src/preload/api/application.ts` |
| `ai:canvas-stream`                                               | `src/preload/canvas.ts`          |
| `desktop:state`                                                  | `src/preload/api/desktop.ts`     |
| `desktop:reply`                                                  | `src/preload/api/desktop.ts`     |
| `canvas:command`、`canvas:command-cancel`                        | `src/preload/canvas.ts`          |
| `canvas:close-request`                                           | `src/preload/canvas.ts`          |
| `canvas:context-request`                                         | `src/preload/canvas.ts`          |
| `desktop:command`                                                | `src/preload/api/desktop.ts`     |
| `desktop:cancel-frontend`                                        | `src/preload/api/desktop.ts`     |
| `desktop:frontend-cancel`                                        | `src/preload/api/desktop.ts`     |

## MCP 工具名称清单

按源码静态工具定义记录。最终目录由 buildTools、desktopTools、frontendTools 和会话管理工具合成；分组、权限、输入输出模式分别以 tool-groups、contract、output-schemas 和各工具定义为准。注册或迁移时核对完整目录与实际会话初始化结果。

未显式指定 NOVELPROMPT_MCP_GROUPS 或握手 toolGroups 时，首次目录为 core（指南、状态、任务、工具开关及操作查询）和 tags（查词、提示词检查、片段），共 14 个工具。显式 all 返回下表全部 98 个工具；显式分组列表总是附带 core。configure_tools(groups) 替换本连接可见分组，groups:[] 仅保留 core，变更后收到 notifications/tools/list_changed 须重读 tools/list。workspace 提供后台工作台，frontend 提供前台及画布，images 提供图库、收藏、反推及重绘，skills 提供规则，ai 提供应用 AI 分析和当前连接的模型接管。设置页生成的全量配置显式传 all。「画布与 AI 接管」预设传 frontend,images,skills,tags,ai。工具发现与执行授权分开，选择预设不自动接管模型或开启权限。

MCP 文件导入接受本机绝对路径。PNG、JPEG、WebP 按各入口的格式检查扩展名与签名，每个文件最多 40 MiB；Markdown 导入限 2 MiB。读取对照真实路径、常规文件与打开后的文件身份并限长。图库以名称、收藏以编号定位；read_image 的 preview_path 只接受 inpaint-previews 下生成的 UUID 目录内的 mask.png 或 preview.png。

启动及写入时回收临时文件。剪贴板只回收 NovelPrompt-clipboard 中的 SHA-256 命名 PNG，保留有效期 24 小时内的最近 20 份、总量 64 MiB，当前剪贴板快照受保护。重绘预览保留 24 小时内最近使用的 30 组，读取预览刷新期限；仅清理含已知常规文件的 UUID 目录。占用、链接及未知文件跳过。

| 工具名                                                                                                                                     | 定义来源                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| `add_workspace_region`                                                                                                                     | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `agent_guide`                                                                                                                              | `src/main/adapters/mcp/tools/guides.ts`             |
| `analyze_prompt`                                                                                                                           | `src/main/adapters/mcp/tools/prompts.ts`            |
| `apply_app_prompt`                                                                                                                         | `src/main/adapters/mcp/tools/desktop.ts`            |
| `apply_workspace_action`                                                                                                                   | `src/main/adapters/mcp/tools/desktop.ts`            |
| `cancel_task`                                                                                                                              | `src/main/adapters/mcp/tools/desktop.ts`            |
| `cancel_workspace_request`                                                                                                                 | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `compare_workspace_versions`                                                                                                               | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `configure_tools`                                                                                                                          | `src/main/adapters/mcp/server.ts`                   |
| `create_skill`                                                                                                                             | `src/main/adapters/mcp/tools/skills.ts`             |
| `create_workspace`                                                                                                                         | `src/main/adapters/mcp/tools/desktop.ts`            |
| `delete_image`                                                                                                                             | `src/main/adapters/mcp/tools/management.ts`         |
| `delete_favorite`                                                                                                                          | `src/main/adapters/mcp/tools/library.ts`            |
| `delete_snippet`                                                                                                                           | `src/main/adapters/mcp/tools/library.ts`            |
| `delete_skill`                                                                                                                             | `src/main/adapters/mcp/tools/skills.ts`             |
| `delete_workspace`                                                                                                                         | `src/main/adapters/mcp/tools/management.ts`         |
| `delete_workspace_image`                                                                                                                   | `src/main/adapters/mcp/tools/management.ts`         |
| `generate_image`                                                                                                                           | `src/main/adapters/mcp/tools/images.ts`             |
| `generate_workspace`                                                                                                                       | `src/main/adapters/mcp/tools/desktop.ts`            |
| `ui_infinite_canvas`                                                                                                                       | `src/main/adapters/mcp/tools/canvas-command.ts`     |
| `ui_capture_infinite_canvas`                                                                                                               | `src/main/adapters/mcp/tools/canvas-capture.ts`     |
| `get_infinite_canvas_context`                                                                                                              | `src/main/adapters/mcp/tools/infinite-canvas.ts`    |
| `get_app_state`                                                                                                                            | `src/main/adapters/mcp/tools/desktop.ts`            |
| `get_favorite`                                                                                                                             | `src/main/adapters/mcp/tools/library.ts`            |
| `get_operation`                                                                                                                            | `src/main/adapters/mcp/server.ts`                   |
| `get_skill`                                                                                                                                | `src/main/adapters/mcp/tools/skills.ts`             |
| `get_workspace`                                                                                                                            | `src/main/adapters/mcp/tools/desktop.ts`            |
| `get_workspace_context`                                                                                                                    | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `inpaint_guide`                                                                                                                            | `src/main/adapters/mcp/tools/inpaint.ts`            |
| `inpaint_image`                                                                                                                            | `src/main/adapters/mcp/tools/inpaint.ts`            |
| `list_images`                                                                                                                              | `src/main/adapters/mcp/tools/images.ts`             |
| `list_favorites`、`list_snippets`                                                                                                          | `src/main/adapters/mcp/tools/library.ts`            |
| `list_skills`                                                                                                                              | `src/main/adapters/mcp/tools/skills.ts`             |
| `list_tasks`                                                                                                                               | `src/main/adapters/mcp/tools/desktop.ts`            |
| `list_workspace_requests`                                                                                                                  | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `list_workspaces`                                                                                                                          | `src/main/adapters/mcp/tools/desktop.ts`            |
| `nai_subscription`                                                                                                                         | `src/main/adapters/mcp/tools/images.ts`             |
| `navigate_app`                                                                                                                             | `src/main/adapters/mcp/tools/desktop.ts`            |
| `optimize_prompt`                                                                                                                          | `src/main/adapters/mcp/tools/prompts.ts`            |
| `set_ai_session` | `src/main/adapters/mcp/tools/model-session.ts` |
| `read_ai_request` | `src/main/adapters/mcp/tools/model-session.ts` |
| `answer_ai_request` | `src/main/adapters/mcp/tools/model-session.ts` |
| `plan_inpaint`                                                                                                                             | `src/main/adapters/mcp/tools/inpaint.ts`            |
| `prepare_inpaint`                                                                                                                          | `src/main/adapters/mcp/tools/inpaint.ts`            |
| `preview_tag_translations` | `src/main/adapters/mcp/tools/prompts.ts` |
| `preview_prompt`                                                                                                                           | `src/main/adapters/mcp/tools/prompts.ts`            |
| `prompt_guide`                                                                                                                             | `src/main/adapters/mcp/tools/prompts.ts`            |
| `propose_workspace_edit`                                                                                                                   | `src/main/adapters/mcp/tools/desktop.ts`            |
| `read_image`                                                                                                                               | `src/main/adapters/mcp/tools/desktop.ts`            |
| `read_image_prompt`                                                                                                                        | `src/main/adapters/mcp/tools/images.ts`             |
| `related_tags`                                                                                                                             | `src/main/adapters/mcp/tools/tags.ts`               |
| `reply_workspace_request`                                                                                                                  | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `report_workspace_progress`                                                                                                                | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `reverse_image`                                                                                                                            | `src/main/adapters/mcp/tools/library.ts`            |
| `run_workspace_image_tool`                                                                                                                 | `src/main/adapters/mcp/tools/desktop.ts`            |
| `save_favorite`、`save_snippet`                                                                                                            | `src/main/adapters/mcp/tools/library.ts`            |
| `search_tags`                                                                                                                              | `src/main/adapters/mcp/tools/tags.ts`               |
| `set_skill_config`                                                                                                                         | `src/main/adapters/mcp/tools/skills.ts`             |
| `set_workspace_agent`                                                                                                                      | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `submit_workspace_request`                                                                                                                 | `src/main/adapters/mcp/tools/external-workspace.ts` |
| `tag_wiki`                                                                                                                                 | `src/main/adapters/mcp/tools/tags.ts`               |
| `ui_add_workspace_region`                                                                                                                  | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_cancel_workspace_request`                                                                                                              | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_capture_app`                                                                                                                           | `src/main/adapters/mcp/tools/desktop.ts`            |
| `ui_compare_skill`                                                                                                                         | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_configure_creation_ai`、`ui_run_creation_ai`、`ui_propose_creation_edit`、`ui_review_creation_ai`                                       | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_load_reverse_image`、`ui_compose_reverse_prompt`、`ui_propose_reverse_prompt`、`ui_adopt_reverse_prompt`、`ui_transfer_reverse_prompt` | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_create_workspace`                                                                                                                      | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_creation_config`                                                                                                                       | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_delete_workspace`                                                                                                                      | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_delete_workspace_image`                                                                                                                | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_delete_workspace_region`                                                                                                               | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_edit_workspace_config`                                                                                                                 | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_generate_workspace`                                                                                                                    | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_inpaint_creation_image`                                                                                                                | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_open_workspace`                                                                                                                        | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_rename_workspace`                                                                                                                      | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_reply_workspace_request`                                                                                                               | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_review_workspace`                                                                                                                      | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_send_workspace_message`                                                                                                                | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_set_workspace_agent`                                                                                                                   | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_set_workspace_input`                                                                                                                   | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_update_workspace_region`                                                                                                               | `src/main/adapters/mcp/tools/frontend.ts`           |
| `ui_view_workspace`                                                                                                                        | `src/main/adapters/mcp/tools/frontend.ts`           |
| `update_skill`                                                                                                                             | `src/main/adapters/mcp/tools/skills.ts`             |
| `update_favorite`                                                                                                                          | `src/main/adapters/mcp/tools/library.ts`            |
| `update_workspace`                                                                                                                         | `src/main/adapters/mcp/tools/management.ts`         |
| `update_workspace_region`                                                                                                                  | `src/main/adapters/mcp/tools/management.ts`         |
| `validate_tags`                                                                                                                            | `src/main/adapters/mcp/tools/tags.ts`               |

## 代码职责定位

- 主进程入口只调用 app/bootstrap；app 装配窗口、协议、任务服务和领域 IPC。任务执行用例位于对应 modules/*/task-actions.ts。
- `app/identity.ts` 统一开发版与打包版图标路径、AppUserModelID 和 Windows 重启属性；开发窗口显示前绑定软件图标及重启命令，避免任务栏回落为 Electron 图标。
- 工作台 repository 负责读写与已有 schema 迁移；index-cache/queries 负责有容量上限的轻量查询及外部文件变化检测。service 统一 revision、锁和保存；editor-actions、proposals、versions 处理相应状态变更；validation 校验平台输入，共享 model/config 提供纯规则。
- discussion 编排内部 AI，external-collaboration 处理外部需求，execution 执行生成。snapshot 记录冻结上下文。图片模块提供导入暂存、保存、恢复和删除操作，工作台决定所有权与时机；共享引用扫描不修改项目。
- generation/service 编排费用保护、取消与保存；providers/novelai 负责 HTTP、供应商参数和响应解包。聊天 provider 接收配置，避免反向读取应用设置。
- MCP bridge/runtime 负责宿主连接，stdio 读取传输，server 管理会话/分组/去重；operations 是写入去重日志唯一入口。tools/ 按领域注册，workspace-read/result、connection-state、skills-cache 负责投影与连接缓存。前台命令依然经过真实界面。
- PageWorkspace 组合版本侧栏、画布、候选、讨论、方案、配置和执行栏；use-version-browser、use-config-editor、use-autosave、use-discussion-composer、use-agent-state 分担状态。commands 复用人工动作；工作台自动保存只有一个调度入口。
- 工作台左侧标签仅浏览当前查看版本的画布、只读生成记录、修改对比与候选；「编辑配置」入口独立位于左侧工具栏右端，编辑仍在左侧，右侧始终保留 AI 对话。编辑沿用 use-config-editor 的同一份草稿与保存动作。版本侧栏默认展开，开合独立于编辑状态；人工点击历史版本时先保存草稿再浏览，不切换采用稿。候选缩略图沿用图集的方形 contain 展示，完整保留画幅，收藏和删除仅悬停/聚焦显示（触屏保留可发现入口）。生成记录展示冻结请求，起始稿明确不代表导入图片实际参数；角色布局及位置变化复用 prompts 公共位置对比组件，自动位置不伪装为已知坐标。位置对比通过 beforeReference / afterReference 接收两侧独立底图及画幅，未提供时保留共用 reference 的兼容行为；工作台按对比来源与正在查看版本传图，图片和坐标使用相同比例，缺失或加载失败时保留网格与位置记录。
- InpaintEditor 组合 canvas-engine、history、use-mask-interaction、use-analysis、generation 与批注弹窗；canvas、URL、监听器和订阅由所属生命周期释放。
- Generate 使用 use-gallery 与 GenerationResult；Settings 使用 AgentSettings/use-mcp-settings 和 UpdateSettings/use-update-settings。业务状态归属对应 feature；renderer/shared/state 只保留跨页 shell/tasks。
- src/shared 不使用 Vue/Electron/文件存储/浏览器全局。PNG 文本解析注入 inflate；main 使用 zlib，renderer 使用 DecompressionStream。模型、采样器、调度与 UC 枚举由 shared/generation/types 同时供类型、校验和 MCP schema 使用。
- style.css 仅组织导入；共享基础样式、app 布局和功能样式分别归属。ThemeSelect 是唯一 Less 试点，保留 CSS 主题变量与 scoped，嵌套只用于一级 active 状态。

## 验证

统一入口与当前本机开发验收规则见 testing.md。验收关注行为与保护约束，不以文件数或文件行数判断成功。

Skill 目录包由 modules/skills/package-files.ts 校验和整体写入；入口与 Markdown 参考资料分别冻结到 PageSkillSnapshot 的分段索引，resourcePath 标记按需资源。内置 AI 通过 prompts/chat.ts 的受限读取工具补读当前快照，MCP 通过 skills_ids 补读。图片保留在包内供界面预览，不注入模型上下文。新增 IPC：skills:import-directory（预览）、skills:export（整包导出）。

## 资源归属与模块边界

- `features/creation/CreationLayout.vue` 提供可对比的新「创作实验」布局。App 仅装配一套 Compare/Ai/Preview/Generate 实例，通过 `shared/lib/page-presentation.ts` 注入展示方式、当前面板、导航和编辑器引用；切换新旧入口不重建控制器、不重复注册任务订阅。原入口全部保留，默认仍进入提示词比对。
- 新布局的提示词使用既有共享草稿与历史，词条检查跟随编辑焦点，生成控件通过 Teleport 移至底部。`prompts/partial-adoption.ts` 根据请求前快照生成精确文字改动，`adoption-text.ts` 按完整 Tag 和相邻分隔符构建可逆项，共享权重与引号组不拆分。执行补丁保留逗号和换行以便精确撤销，展示描述按词条内容与出现次数判断新增 / 删除 / 替换，忽略随插入变化的分隔符，不把保留的相邻 Tag 标记为删除；`shared/prompts/character-alignment.ts` 用唯一、完整匹配的角色作锚点，中间插入/删除不推移后续角色。重排、重复角色或无法对应的结构变化整组采纳，角色新增/删除和位置改动作为完整项；`use-partial-adoption.ts` 管理逐项采纳、取消及历史，`AiChangePicker.vue` 只负责显示和点击。应用时核对受影响字段，角色操作核对整个角色列表；遇到后续手动编辑拒绝覆盖，其他字段的手动编辑保留。新布局的结果导航只切换面板，不隐式采纳剩余建议。图片浏览不改写草稿，恢复原图配置继续走既有导入与撤销动作。这里不引入第二套 IPC、生成队列或存储格式。
- 生成控件只占左栏底部，右栏结果延伸到底；生成设置向上浮动，不改变编辑器尺寸。`generation/use-settings-popover.ts` 管理外部点击、焦点离开、Esc 和切页关闭，并识别属于浮层的下拉菜单；参数仍由原状态持有，关闭不撤销设置。原生图预览继续使用内嵌配置。
- 生成栏仅保留设置图标、图集、自动留存、简短费用状态与单行生成按钮。图集与自动留存相邻靠左，费用状态作为按钮外的灰色标记；模型、尺寸、步数等参数留在侧栏或设置浮层。免费资格复用现有检查，异步回复按版本过滤，实际提交仍经过原有费用保护。创作实验的出图结果不再显示推测与实际对照，原生图预览保留该功能。
- 创作实验的 `PromptPresetControl` 将内置质量词 / UC 放在主、负面输入框底部，与收藏 / 复制共用预留区；它直接使用已有 `promptState.params`，不把预设写入编辑正文。`GenerationParameters` 在这个布局中隐藏重复控件。
- 自动留存作为生成底栏的独立开关，复用设置保存和失败回滚，浮层不重复展示。AI 结果通过 `AiReviewOverview` 显示一次概述，不再附加重复正文的悬浮提示；`AiScopedReview` 按提示词分区显示完整前后对比，局部采纳按钮与对应说明紧随其后，没有单独的修改说明页签。`review-explanations.ts` 根据说明的 scope 和可选角色字段定位信息分配解释；新增角色使用输出列表序号，删除角色使用输入列表序号，经角色匹配关系关联。旧结果缺少定位且存在多处候选时作为一般说明保留，不猜测归属。后端过滤空角色时同步转换说明索引，防止错位。可选修改要求默认折叠；缺少提示词、需要画面描述时展开。新布局按请求前真实草稿生成对比（包括按描述重建），采纳不会改写对比基准；未通过校验、遗漏和文字保真问题仍直接显示。
- 词条检查中的卡片只定位提示词，词库翻译通过单独入口进入搜索页编辑。`shared/prompts/remove-tokens.ts` 按解析位置删除指定词条，清理因此删空的权重作用域及相邻分隔符，保留其他词的权重、引号、转义与 Text 块。批量删除使用同一份快照一次处理。`prompts/prompt-keyboard.ts` 仅接管精确选中完整词条时的 Backspace / Delete，并保留原生撤销；普通字符删除、组合键、输入法和只读输入不受影响。
- `ResolutionPicker` 使用 `shared/generation/resolutions.ts` 的 Normal / Large / Wallpaper / Small 分档，另有 Custom。V4.5 / V5 数值于 2026-11-02 核对 NovelAI 官方 image 页公开前端（`22evx8_5gmu-c.js`）：Normal 832×1216 / 1216×832 / 1024²；Large 1024×1536 / 1536×1024 / 1472²；Wallpaper 1088×1920 / 1920×1088；Small 512×768 / 768×512 / 640²。Wallpaper 不提供方图。尺寸选取仅更新原有宽高，不绕过费用校验。
- `shared/prompts/structure.ts` 与 `parser.ts` 按原文偏移解析权重和段落，删除、整理格式与逐项采纳共用组边界。`artist-protection.ts` 保留显式画师、本地画师及别名、疑似短名和共用权重的整组原文。按字段比较内容、次序、分段和共同保留的词在画师串哪一侧。引号和 Text 块不作为标签。绝对值超过 10 是本地风险复核阈值，不是模型限制。
- `ai:optimize` 的 `AiOptimizeRequest.allowArtistChanges` 以及 MCP `optimize_prompt`、`ui_run_creation_ai` 和 `ui_propose_creation_edit` 的 `allow_artist_changes` 为可选布尔值。已有稿缺省保护画师，显式放开只作用于本轮，仍复核新权重风险。按描述从零生成时，从明确标注的画师行或独立标签串提取原文，再检查输出是否完整。冲突时没有可回退的主词，故不提供可采纳稿。采纳时允许保留或撤销到旧稿，替换主词时按整串复查。图片反推单独检查权重和重复画师风险。主进程按本地词库生成清单，内部优化撤回冲突字段（角色列表作为一个整体），外部建议在写入前拒绝冲突。结果 `protectedArtists`（MCP `protected_artists`）为原始词数组，风险见 `warnings` 和 `stabilized`。渲染端按同一清单复核每次采纳或撤销拼出的实际提示词。复查指纹区分画师修改权限。
- `validate_tags` 按解析后的词数应用 80 项上限，允许整段数值权重，画师前缀与普通词同名时不会当普通词确认。`analyze_prompt` 给出具体权重提示，词条检查结果可带 `artistRole` 和 `weightWarnings`。
- AI 优化可选 `promptPresets` 从界面传递质量词及 UC；`modules/prompts/preset-context.ts` 复用实际生成使用的预设常量、拼接函数，分别呈现编辑内容与实际输入，要求避免重复添加并说明预设冲突。质量词保留兼容的 `qualityTags` 开关，新增可选 `qualityMode=standard|light`（旧数据默认为 standard），关闭始终优先。V5 按官方质量词文档使用 Standard / Light / None，V4.5 不显示 Light，实际请求也回退到标准档；生成、优化与推测复用相同的有效预设。优化结果不直接改变设置；结果返回后模型或预设变化会提示重新优化。外部 MCP 的 `optimize_prompt` 同时提供 `quality_tags` 和 `uc_preset` 时使用该上下文，省略时明确状态未知。预期分析原已读取相同设置，本次补强推测时的冲突解释，不增加改写功能。
- 主进程 TaskManager 为每个任务保留实际进度步骤、相对时间所需的时间戳和最终状态，相邻重复步骤合并计数，每任务最多 200 条，完成任务保留本次启动最近 20 个。快照独立复制步骤，TaskCenter 的 `TaskSteps.vue` 折叠展示执行记录；创作实验不再在内容区重复铺开链路，旧页面仍保留原进度展示。
- 创作实验的预期分析通过可选 `forecastOnly` 请求仅推测当前画面，忽略期望并清空差距及修改建议字段；界面及复制结果也排除旧版结果中的这些字段。旧版画面推测与 MCP 调用省略此标记时保留完整评估。修改要求及改写操作集中在 AI 修改建议面板。

- `resources/skills/builtin/` 是只读内置规则，`resources/skills/user-seeds/` 是首次复制的用户规则，`resources/default-data/` 是词库。打包分别映射到原有 `skills/`、`skill-templates/`、`default-data/`，不改变安装版或用户数据路径。
- Skill 对外入口为 `modules/skills/service.ts`；catalog 定义清单及历史指纹，metadata 解析元信息，repository 管理文件，initialization/migrations 处理初始化及历史兼容，composition 构造冻结上下文。基础设施 paths 仅处理通用数据目录。
- 提示词优化通过 tag-tools 复用查询工具；MCP 与工作台讨论直接使用该能力，不再依赖优化器。preview-review 负责本地检查和报告，preview-response 负责响应规整，previewer 只编排 AI 请求。工具预算、重试与协议行为保持原样。
- MCP 工具定义统一在 `adapters/mcp/tools/`；宿主连接、会话、契约、缓存与投影保留在上层。generation/index 只导出生图服务和费用规则，不转导出图片路径或供应商实现。
- 前端收藏业务位于 `features/favorites/`；外部通过 public 使用动作和收藏按钮，app 负责装配收藏页。generation/public 提供只读的顶层状态视图与明确的修改动作。现有 prompt 参数导入和撤销都通过 applyGenerationParams 更新生图参数。
- 工作台 use-remote-workspace 负责远程占用及释放后的状态同步；重绘 commands 负责可见的远程区域操作，use-editor-persistence 负责快照、保存调度和恢复；反推 use-model-manager 管理模型操作与状态轮询。页面继续拥有展示状态，各入口复用原有动作。
- 边界检查强制上述已整理模块的入口。其余功能仍允许现有依赖；后续按实际职责逐个收紧，不以一个汇总文件转导出所有内部实现。

## 本地使用统计

- 主窗口、画布与 MCP `nai_subscription` 主动查询共用 `generation/account-observation.ts`。结果通过 `nai:account-read` 发送给已打开的两个界面。IPC `nai:subscription` 在订阅字段上补充 `observedAt`（完成时间，毫秒）和 `queryId`（当前进程内的递增请求号），MCP 在信封上返回这两个字段。切换账户后丢弃迟到读数，旧序号不能覆盖较新的成功读数。窗口使用同一份展示逻辑。账户刷新只提示余额增减，生成及图片处理的批次计费仍按自己独立的前后读数记录。
- 任务卡中的 AI 用量独立折叠，位于执行记录下方。Anlas 按每张生图前后的订阅、购买余额分别核对负向变化，无法核对时记为未知；这不是供应商账单，官网并行使用、充值可能影响余额差。旧统计缺失的新积分字段补零，不丢弃原 Token 历史。
- `features/prompts/components/AiScopedReview.vue` 按主提示词、角色字段筛选完整前后对比，平铺呈现，不重复字段标题或提供展开开关；`AiFieldAdoption.vue` 直接排列整段切换与短 Tag 局部选项。旧页面保持原展示。采纳仍复用同一份不可变快照、可逆补丁和手动编辑保护。角色映射不明确时逐字段展示、整组应用，不把展示位置当作可靠的角色身份。

- `shared/statistics/model.ts` 统一接口用量口径：输入、输出、总量、缓存命中和思考量；缓存属于输入、思考属于输出，不能重复叠加。接口未完整返回用量的请求单独计数，不估算历史或未知消耗。
- `infrastructure/usage-context.ts` 用 AsyncLocalStorage 将实际请求归属到当前任务；提供给供应商层的记录通道不依赖业务模块。`providers/chat/client.ts` 每次请求尝试仅记录一次，工具循环、失败重试、取消和不可解析结果保留已知用量；任务快照独立复制用量，避免并行任务串账。
- `modules/statistics/service.ts` 按本地日期聚合到数据目录 `statistics.json`，原子写入，只保存计数、模型名和接口来源域名，不保存提示词、工具正文和凭据。没有旧统计时从本次启用开始；文件损坏另存备份，保存失败不丢弃已返回的 AI 结果。
- 图片在 NovelAI 成功返回后逐张计数，包含生成、重绘、工作台候选及临时图片；失败与取消批次已经完成的图片仍计数，导入或重新查看图片不计数。功能使用次数按结束任务计数，区分完成、失败与取消。
- 设置的「使用统计」提供累计概览、7 / 30 / 90 天趋势、每日明细、功能次数和模型累计用量；模型接口页显示累计 Token 快捷入口。清空统计使用独立 IPC 和确认框，不影响图片、设置、提示词或任务历史；清除任务历史也不清空统计。外部 Agent 自己调用模型的 Token 不纳入本软件统计。

## 图库与图集

- 独立入口 `features/gallery/` 复用现有 `modules/images/library.ts`、图片协议、生成记录和留存规则。`collections.ts` 管理逻辑分组，索引保存在 `data/image-collections.json`，只记录图集及文件名归属，不移动图片，也不修改 PNG 内的生成记录。
- 老图和无选择的生成结果归入不可删除的默认图集。删除自建图集只撤销分类归属，图片回到默认图集。工作台的归属与引用保护独立于图集分类；临时图片不会因为选择图集而自动留存。
- 生图栏选择保存在本地界面偏好，请求开始时冻结 `collectionId`，这个字段不发送给 NovelAI。若图集在生成期间被删除，结果回到默认图集。
- 图库位于侧边栏收藏上方。设置图标、图集、自动留存和生成按钮处于同一紧凑底栏行，不再在底栏展示模型、尺寸或步数，参数从设置图标展开。滚动条按需出现，不预留空槽。
- 生成图片和配方写盘成功后，图集索引写入失败仅记录警告，返回图片并归默认图集；不能让已完成的付费生成因辅助分类失败而丢失返回结果。手动图集修改仍报告写入错误。

## 画师调试与图鉴

- `features/artists/studio.ts` 管理按模型隔离的草稿、画师串、底稿和候选比较；`blueprints.ts` 从创作标签、图库配置构造独立快照。生成复用反推试图控制器和已有生成任务，不建立第二套供应商调用或费用策略。
- `ArtistStudio.vue` 组合方案和结果，`ArtistBlueprintPicker.vue` 处理底稿选择，`ArtistCatalog.vue` 处理图鉴浏览。图鉴默认法典，可切换 NAX；`ArtistCatalogQuery.source` 省略时兼容法典，响应标明来源。`modules/artists/catalog.ts` 按来源和模型校验、筛选、分页并缓存一小时，最多四组目录；切换来源重置分页并丢弃迟到响应，搜索条件、全局模型、画师收藏与画师串共用。
- `providers/quicktagcloud.ts` 下载法典公开索引并校验 SHA-256；`providers/nax.ts` 下载公开 ZIP 索引并限制大小、校验 CRC，两个模型共用一次 NAX 导出下载。NAX 例图保留作者、CC BY 4.0 链接与索引日期，法典保留原来源说明，不混用许可及测试参数。两者均可跳转当前模型的原站，TAGs Gallery 仅提供外链。未收录的收藏不删除。原站公布的测试条件只作参考展示，不写入用户生图参数。

## 2026-11-06 架构审查

- 主进程的 app / adapters / modules / providers / infrastructure、跨进程 shared、preload 与 renderer 分层仍成立；目录名与实际职责基本一致。运行时循环和既定入口由 `boundaries:check` 检查，不能据此推断所有模块已经完成职责拆分。
- 文档清单此前落后于实现，漏记图集、数据迁移、反推、片段、统计及部分 MCP 工具；本次按实际注册与共享契约补齐。后续新增接口应同时维护本表和对应测试登记。
- 前端仍有集中职责：`PageWorkspace.vue` 同时保留多类异步操作和布局；`InpaintEditor.vue` 保留图片处理、区域交互和视图装配；`App.vue` 还包含桌面状态及命令装配。优先按操作编排和生命周期继续提取，保留人工操作与前台 MCP 共用动作；不以行数为硬性门槛，也不把整页迁入一个大 composable。
- 跨 feature 依赖目前仅对 generation 的可变状态和 favorites 公共入口做强约束，其他领域仍可直连内部模块。后续围绕 creation/prompts/artists 的真实复用边界逐步定义入口；不能将当前检查通过表述为所有 feature 已隔离。
- 仓库根目录的 `skills/`、`skill-templates/` 是空的旧目录，实际资源源头为 `resources/skills/`；本次未迁移或删除本地非源码目录。`out/`、`release/` 为忽略的构建产物，不应作为源码职责的依据。
- MCP 性能基准发现两项后续优化点：约 35 MB 的合成工作台只取一条消息，仍整读、投影和计算指纹，中位耗时约 218 ms；200 个项目的列表命中缓存后仍需同步验证元数据与历史图片，中位耗时约 148 ms。可优先做按文件签名失效且有容量上限的查询投影、按需筛选，以及分离纯路径解析与目录初始化。保留外部修改和遮罩变化检测，不能以缓存加速牺牲正确性。
- 上述数据来自优化前 `mcp:performance` 输出的 `performance-results.json`，是源码加载器下的历史合成基准，当时与其他回归并行运行，不含浏览器和 stdio 端到端耗时，未清 OS 缓存或强制 GC；不能视为生产性能或内存峰值。后续优化与新的真实测试规则见下节。

## 2026-11-06 优化落地

- `modules/workspace/read-cache.ts` 保存深冻结的只读快照，最多 8 个项目、按序列化源文件计算的 64 MiB 预算；这不是 V8 堆内存上限。`readPageSnapshot` 供查询投影使用，写操作经 `readPage` 获取独立克隆。读取前后复核文件签名，保存或删除主动失效，不用时间窗口容忍旧状态。
- `adapters/mcp/workspace-read.ts` 的指定消息/版本查询先选中目标再投影，不为未请求的历史和遮罩计算指纹。普通增量查询复用已确认不可变的投影；返回数据与缓存分离，保留连接作用域的 revision 和遮罩变化识别。
- 工作台列表在一次扫描内复用图片路径和签名；图片访问将纯路径解析与目录初始化分离。图片内容哈希按文件身份、大小和修改/变更时间失效，最多 256 项，不保留图片字节；同名图片替换后不会继续相信旧持久化哈希。
- `app/desktop/` 分别管理桌面快照与 token、前台动作及取消、截图隐私租约、IPC 命令连接。`App.vue` 负责装配和页面呈现，桌面命令仍调用视图已暴露的动作。启动等待期间卸载时不再补注册监听和计时器。
- 工作台新增 `use-discussion-actions`、`use-proposal-actions`、`use-execution-actions`，分别管理讨论、方案审核与生成/修图；共用 `action-context` 的操作锁、autosave/revision 链和动态前台上下文。`PageWorkspace.vue` 保留布局、焦点、导航和选区显示。
- 重绘编辑器由 `use-source-image` 管理图片解码、元数据和 URL 生命周期，`use-mask-raster` 管理显示/命中/导出的同一遮罩栅格与缓存。它们与已有交互、持久化、分析模块协作；手动操作和前台 MCP 不维护第二套遮罩或草稿。
- prompts 公共接口按草稿观察、编辑动作、导入导出、审阅及组件拆分；creation 区分标签导航和标签会话；artists 提供页面装配入口。公共观察视图复用原状态，恢复标签、修改焦点/参数通过明确动作。边界检查拒绝跨 feature 直连内部实现和公共入口的通配转导出。
- `scripts/check-cases.mjs` 区分当前验收与历史 fixture。静态 IPC/事件及实际 MCP 目录核对文档，测试登记检查跟踪执行导入并防止 npm 脚本重新直启历史夹具。新接口、新测试及目录迁移必须同步维护这些检查。
- 用户已要求后续全部直接使用当前本机开发实例、配置与现有数据。`quick` 为静态检查加当前宿主只读核对，`full` 加真实计费灰度；不启动隔离应用、不改权限、不退出现有宿主。`runtime.startedAt/buildHash` 在启动时捕获，验收核对项目/模式/数据位置和实际加载的主进程代码。测试作品带标记并保留，旧作品不覆盖；完整操作要求见 `AGENTS.md` 和 `testing.md`。

## 工作台输入组织与传输

- `shared/workspace/context.ts` 定义 `PageInputContext`；`modules/workspace/input-context.ts` 在提交时冻结目标、保留要求、讨论对象、修改底稿与参数、图片用途、规则目录和历史范围。内置讨论及外部需求复用该构建入口，原规则正文仍保存在同一请求的 `skillSnapshot`。内置回复通过 `requestId` 关联请求；旧记录没有冻结输入时，不将当前状态当作历史事实。
- 内置模型输入使用同一清单核心，保留原有最近消息及较早摘录，不新增规则删减或历史摘要替换。模型请求按无状态方式组织。每次携带本轮所需的消息和规则正文，Responses 在同一工具循环回传调用编号、执行结果和供应商加密的推理项。之前通过工具读入的参考正文也须保留在后续请求的消息中。本地缓存和供应商报告的缓存命中都不代表模型记得此前内容。
- `shared/settings/ai-capabilities.ts` 统一选择协议。GPT-6 系列 Astra（包括 6.2、6.3）、GPT-6.1/6.2 Sol 与 GPT-6.1 Terra 使用 Responses，其余沿用 Chat Completions。识别时忽略厂商前缀和大小写，允许快照后缀。实际请求保留网关的模型名，仅去除首尾空白与 `models/`。Astra 与上述 Sol 的旧关闭设置按 low 请求，Terra 可用 none。旧版 GPT-6 Sol/Luna 带工具仍用 Chat Completions 的 none。
- `providers/chat/request.ts` 按实际出站模型统一构造路径、流式标志和请求体。Responses 使用 `input`、`reasoning.effort`、扁平函数定义和 `text.format`。不发送 Chat Completions 专用的参数，不在失败后自动更换接口或重试。`get_app_state.capabilities.ai.providerProtocol` 只返回已配置主模型的协议（`responses` 或 `chat/completions`），不含地址、密钥和自定义模型名称。它不代表已经联网，接管与暂停查 `session.mode`，备用识图模型按其自身 ID 路由。
- `discussion-images.ts` 保留每张图的讨论、修改、参考或区域用途；同一条模型请求内，编码内容相同的图片只装配一次字节，不同版本的角色说明和生成记录仍保留。JPEG 编码缓存最多 24 项、以字符串存储估算 16 MiB；源图内容、文件签名、遮罩与尺寸参与校验，外部替换不会沿用旧图。`images.mode` 及各项 `status` 说明装配带图、纯文本降级、缺图或外部可读取材料；部分装配失败会清除此前的 `included`、共用关系和区域边界，不能把半成品当作已发送输入。
- 图片装配与请求投递分别记录。可选 `images.delivery` 表示最近一次供应商请求的阶段：`prepared` 为已准备、尚未进入该次网络提交；`attempted` 为通过本地 Key 存在、授权、地址及请求前取消检查后进入网络提交尝试；`responded` 为返回有效供应商消息。`attempts` / `responses` 累计本轮实际尝试及有效消息数，保留多轮处理中此前已发生的请求。网络失败或 HTTP 鉴权拒绝可能已有尝试而无有效回复；这些状态都不证明模型理解、方案正确或执行完成。外部客户端和旧快照没有这些字段时，不推断其投递状态。
- `prompts/chat.ts` 在确定实际识图路由、必要时移除图片之后，通过可选 `onRoute` 同步快照的 `images` 字段及其 JSON 表示，再交给供应商序列化；纯文本降级按 `images.mode=text-only` 记录。供应商的可选 `onDispatch` 在实际提交前记录尝试，`onResponse` 在有效消息返回后记录回复。目标、草稿、规则和历史范围保持提交时的事实，图片路由及投递字段则记录本轮随后观察到的发送过程。
- 前端 `WorkspaceInputContext` 的“查看本轮输入”默认收起，从用户消息的冻结 `inputContext` 和同一消息的 `skillSnapshot` 展示原始任务、讨论图与修改底图、完整草稿/参数、区域、规则篇目及历史索引；回复通过 `requestId` 定位原请求。规则正文按冻结区段读取，缺失或不一致时明确提示，旧消息不拿当前状态补推。图片栏区分“已装配”和投递阶段，规则目录及历史索引不表示外部 Agent 已读取；决定状态冻结于提交时，链接仅定位原消息。
- 外部 `get_workspace_context` 的 `inputContext` 默认仅小摘要，完整冻结输入按 `get_workspace(detail:full,message_ids)` 读取；`materials` 给出图片、预览、缺失规则及近期决定的补读入口。`materials.generationReferences` 按冻结或当前配置列出精确参考和 Vibe 及对应 `read_image` 入口，`generationReferencesSource` 标记配置出处。`rules_only` 不装配图片与完整历史。旧需求重建会标记来源，无法重建时明确说明。
- 内置精修讨论优先装配本轮附件和选区，再补充已配置生成参考的原图和用途。额外参考图片去重后至多 16 张，图片载荷至多 2 MiB，原文件最大 40 MB。超出预算、缺图和服务商降级为纯文本的状态记录在本轮输入中。参考图用途、强度等参数来自本轮冻结的设置。图像装配、投递和模型理解分别记录。
- 规则传输沿用篇目 digest，增加选择原因及选中、发送、复用、缺失的 UTF-16 字符数。显式 `skills_digests` 仅代表客户端声明正文仍在当前上下文；连接缓存仅证明曾投递。上下文丢失后使用空指纹表或 `skills_mode:full` 恢复，未发送且未持有的正文不能计为复用。既有用户 Skill 与优先级保持原样，本批不实施条件拆篇。

## 完整图片反推

`ReverseView.vue` 的单一反推动作先取得本地画师/标签识别结果，再把内容与角色身份候选交给完整提示词识图，按可见外观分配到各角色及重复出场条目。本地失败仍可继续识图，识图失败不丢弃已返回的本地结果。本地模型未就绪时仍可获取完整提示词，并明确提示画师参考缺失。默认展示画师组成和完整提示词，候选画师、画风对比入口、全部角色和反推说明直接展示，识别设置常驻显示，仅原始模型分数保留折叠；角色、服装、环境等本地标签沿用原分类，在全局提示词上方默认展示且只读；本地结果缺失时从已有完整正向稿提取标签作为说明，不混入负面、自然语言或画面文字。

`ReversePrompt.vue` 使用 ReversePromptResult 只读展示主提示词、负面词、角色和位置，只有画师选择可调整；本地标签与角色候选同样只读，编辑统一在带入后的生图页。目标模型直接读取全局 naiVersion，没有独立目标模型、要求输入框或生图参数面板。内置反推完成即展示只读结果；外部 Agent 建议先展示再显式采纳。模型在请求中切换时拒绝应用旧模型结果并保留原稿；模型约束不符时提示修改角色数/位置。带入生图通过 openTabForLoad → importGenerationRequest 保留已有创作，用现有生图页执行；反推页没有完整提示词专用生成队列或预览。画幅按参考图比例准备，步数等沿用现有生图参数，默认关闭额外质量词/UC 预设以避免排除文字、分格或像素画。画师串可选择是否包含。

`ai:optimize` 的 AiOptimizeRequest 新增可选 referenceImage（静态 PNG/JPEG/WebP data URL，最多 40 MB），只允许 semantic 模式。主进程解码、去除元数据、等比限制到 2048 边长，使用固定识图任务与目标模型输出协议，保留标签工具及本地格式复查。图片反推不调用 composeSkills、不传 Skill 快照、不开放 read_skill_reference，也不复用文字优化的已采纳审查结果；创作 Skill 的启用、禁用和内容修改均不参与反推请求。普通文字智能优化继续使用原 Skill 流程。requireVision 禁止纯文字降级；返回 warnings 公开未修复的结构问题。负面词是复现建议，位置不保证像素还原。

前台智能优化由 `ui_configure_creation_ai` 填写要求，`ui_run_creation_ai` 共享 AiView 的运行入口，`ui_review_creation_ai` 显式采纳或撤销。每步需读取最新 `expected_token`。前台操作票据与任务按是否带参考图绑定到 `reverse-compose` 或 `creation-ai-run`，不能跨入口复用。接管期间同一连接并发收发模型请求。未接管时运行会使用配置的 AI 服务。

手动片段锁与画师授权独立。`fragmentLocks` 存在当前创作稿及各标签的既有快照中。它不进入生图参数、提示词正文、历史文本和图片元数据。`shared/prompts/fragment-locks.ts` 按原文、边界、次数、相对顺序与角色槽位校验。主进程在取证前校验原稿，将锁传入 AI 并纳入复查指纹。内置建议冲突时还原对应主词、负面词或整组角色，保留安全字段。外部建议、Agent 当前稿写入、采纳和撤销在写入前重新检查当前约束。手动改动造成的失配保留给用户处理。

`skills:compare` 将个人文档与内置目录或安装模板按 Markdown 行对齐。用户专属资源和图片保持原样。对照版本覆盖两端正文、参考资源和个人原始文件头。`skills:merge` 按版本与选中编号重新读取并计算文件差异，拒绝并发变化和未知编号。保存沿用原子文件或目录包替换，避免重写个人元数据，且不修改排序或开关。设置页与 `ui_compare_skill` 共享对照、预览和保存动作。前台会话只暴露行号、标题和选择状态，不推送整份文件。

再次优化前，`previous.adoption` 根据同一份审阅记录区分尚未采纳、已部分采纳、已全部采纳、无差异和另有编辑，不能据此跳过内容检查。预设变化和从描述重新生成时不沿用上轮建议。重试仅在新建议成功返回后替换审阅计划。取消或失败时 `desktop.creationAi.error` 记录本次中断，`result`、`sent`、`resultInstruction` 和已选项仍属于上一次成功结果。当前要求 `instruction` 可以不同。调用方应先检查运行状态和错误，再决定是否继续审阅原建议。

`desktop.creationAi.changes[]` 取自实际的分项采纳计划。每项有本轮 `id`、`selected`、`kind`、`bucket`、`group`、`label` 及从差异附近截取最多 120 个 UTF-16 单元、截断处加省略号的 `beforePreview`、`afterPreview`，角色操作按需提供 `field` 和零基 `index`。全文对照使用 `sent` 和 `result`。建议中受保护的组可读 `protectedArtistGroups[]` 的 `field`、从 1 起算的 `section` 与 `original`。仅部分采纳时的 `partialWarnings` 按实际当前稿计算。词库遇到疑似被逗号拆开的句首时给出核对说明，保留原始分词和未知词状态。

前台 MCP 反推工具共享界面动作与 desktop.reverse 快照（包含 localResult/localError）；load 只允许空页；compose 受 mcpAllowAi 控制，执行与按钮相同的本地识别及完整反推；transfer 只将稿件带入生图页，不生图、不调用供应商。expected_token 保护草稿；step_delay_ms 和取消使用现有前台操作链路。ai:optimize 的可选 actionId 使用一次性 claimFrontend 票据并标记任务 origin=agent。ui_propose_reverse_prompt 可在实际看图和查词后提交外部 Agent 草稿，明确标注来源和未运行内置 AI 复查，仍需显式采纳。

反推页的 `desktop.reverse.artistSource` 和 `artist` 是本次选择及实际附加的串，`artistRecorded` 是本地 PNG 主词中可提取的连续原文，`artistRecommended` 是本地识别推荐，`artistWarning` 提示相关风险。这份元数据不发送给视觉模型。复制和带入默认只自动采用含完整生成记录且可确认的单串。含未确认词或共用其他词时需手选，异常权重、跨段、角色和负面不拼回全局。已有画师的反推稿不叠加新串。`ui_transfer_reverse_prompt` 可选 `artist_source` 为 `recorded`、`recommended` 或 `none`，省略时跟随界面。可选 `title` 最多 40 字。切换来源时核实最新界面，不能把识别结果当成作者。

画师组合、反推时选用的推荐和画师调试统一使用 mixString 序列化数值权重，在名字与结束符之间保留空格，避免 anderson m0311 等数字结尾名字与 :: 组成意外权重。

## 1.1.0 发版前架构审查（2026-11-08）

现有 app / adapters / modules / providers / infrastructure 分层继续沿用。界面与 MCP 共用领域用例、任务队列、生成记录与持久化格式；前台 ui_* 复用页面动作，避免重复注册外层任务。图鉴按来源与模型隔离缓存，完整反推复用生成配置导入与新标签规则，不增加第二套生成服务。

本轮修正 MCP 指南与工具描述：本地识别先于完整 AI 反推，结果只读，外部反推也不要求读取创作 Skill。普通创作和工作台仍使用当前/冻结规则。MCP 业务工具覆盖与协议版本分开评估：工具目录包含完整反推等新能力，但协议仅实现 SUPPORTED 中的旧版握手。2026-07-28 的无状态协议不能只改日期接入；连接内工具分组、Agent 归属、规则缓存与订阅都需要迁移设计。

后续维护重点是 ReverseView.vue、ArtistStudio.vue、PageWorkspace.vue 等页面的操作编排职责，以及现有边界检查尚未覆盖的跨 feature 依赖。文件较大本身不作为发版阻塞，也不在临近发版时机械拆分。现有 NovelAI ZIP 与 NAX ZIP 处理器职责不同，后续若合并需保留各自输入校验及大小上限。检查、真实服务灰度、外部 Agent 交互和安装更新验证分别记录，不互相替代。

### 精确参考

生成页与工作台配置共用参考卡。nai:import-reference 接收本机图库名或用户选取的 PNG/JPEG/WebP 字节，返回图库协议可读的内容哈希文件名。副本存于 image-library/references，独立于临时图库清理。params.preciseReferences 保存用途、强度与本地引用。V4.5 使用 fidelity，V5 支持 costume 用途和角色类的可选 preferSameOutfit，强度上限为 5。V5 按最接近的宽高比尺寸中心裁切，V4.5 使用原有补黑画布。旧记录可缺省精确参考列表。工作台 params 补丁与 generate_image.precise_references 使用相同列表结构，免费资格、请求和执行记录共用生成服务。参考图副本留在本机，跨设备导入配方时需重新选取缺失图片。

V5 的角色、角色与画风参考可在 `params.preciseReferences[].targetCharacterIds` 保存关联的出镜列表，对应本配方中唯一的 `characters[].id`（1–80 位字母、数字、下划线或连字符）。生图页、工作台和画布共用选择器，首次关联旧角色时分配 ID。一个人物在多格出现时可选多个出镜。发送时按主角色顺序复制最终的正面角色词和中心坐标到该图的 `director_reference_descriptions[].caption.char_captions`，沿用主提示的坐标与顺序开关。未关联时发送空数组。省略 targetCharacterIds 时沿用旧请求；显式传 [] 时保留与有目标时相同的 use_coords、use_order，用于仅改变参考内角色描述的对照。关联角色被删除、标识重复或正面词为空时须先修正关联才能生成。

画布 MCP 的 `propose_edit` 在 `createOperations[].characters[].id` 和同卡 `preciseReferences[].targetCharacterIds` 接受同一组标识。采纳后可从画布上下文读回每条关联。V5 双组对照可在卡片参数或 MCP 建卡时设置 `omitReferenceBindingFields: true`，仅在有精确参考时省略主正面提示的两个开关、每图描述的两个开关与内层角色表。主角色表、中心与参考图片照常发送。

V5 角色参考的 `bindingOverrides.targets[]` 按同一参考已关联的 `characterId` 保存独立可选的 `description`（允许空字符串）和 `center`（x、y 均在 0～1）。缺省字段实时沿用相应主角色词或中心。自定义中心默认开启本张参考的坐标。参考级 `bindingOverrides.useCoords`、`useOrder` 可覆盖自动值，只影响这一张参考；全省略模式优先。

本应用每条工作台需求可附加最多 16 张 PNG、JPEG 或 WebP 图片。文件选择、拖入和粘贴共用内容寻址导入。草稿保存附件顺序和用途，发送时固化到需求及输入快照。内置 AI 沿现有视觉路由读取，外部 Agent 通过 get_workspace_context 的 attachments 和 read_image 读取。角色、画风、角色与画风及 V5 服装用途在采纳方案时合并到编辑器已有参考，撤销恢复原配置。

全局图片用途弹窗的「用于图生图」通过 `nai:import-reference` 保存本机底图副本，将底图及重绘设置写入当前创作标签，并打开图生图面板。精修工作台的「增强」以当前底稿执行整图重绘。从生图预览打开「使用图片改画」时，工作台仍可通过 `pages:create` 或 `pages:import-dropped` 接收可选的配置来源，按选择读取原图记录或当前创作。

`recipes:config` 保存纯创作配置，并使用生图的模型、精确参考与 Vibe 兼容检查。图生图底图的内容哈希文件名、重绘强度和额外噪声保存在 `SavedRecipe.img2img` 中。载入配置时在写入创作标签前检查底图可读取，再恢复图生图设置。独立成品 PNG 的内嵌记录继续使用 `ImageRecipe`，只记录当前图片。

`ui_creation_config` 复用创作页的预览、底图设置、收藏和载入动作，通过 `expected_token` 保护当前标签和用户编辑。`creation_config_action=preview` 配合 `image_name` 只选择图库预览，等待后复核页面、创作标签、原图和生成状态。结果见 `desktop.image`，不载入图片配方，不设置图生图底图，不启动生成。`get_app_state.desktop.creationConfig` 提供当前参数和图生图设置，`get_favorite.img2img` 提供收藏中的图生图设置。

`navigate_app(tab=settings)` 可以通过 `settings_section` 定位到词库（`tags`）、NovelAI（`nai`）、模型接口（`ai`）、Skill（`skills`）、Agent（`agent`）、使用统计（`statistics`）、通用（`other`）或操作说明（`guide`）。枚举由共享契约 `SETTINGS_SECTIONS` 提供。导航复用设置页的分区入口，不修改表单或权限，不执行接口测试。其他页面不接受这个参数。

仅 `tab=settings, settings_section=guide` 接受可选 `guide_topic`，与操作说明共用 `GUIDE_TOPICS` 的九个值。设置页复用原来的导航和已选主题，`desktop.settingsPage.section` 回读当前分区。`guideTopic` 仅在操作说明可见时返回，离开设置页后省略整个 `settingsPage`。`check:quick` 对照真实 `tools/list` 与 `configure_tools()`，检查架构清单、[使用手册的工具及分组](usage-guide.md#工具)、[画布动作](agent-install.md#画布动作)和导航输入输出。

`ui_load_reverse_image` 接受图库的 `image_name` 或本机绝对路径 `path`，一次只能指定一项，并要求最新的 `expected_token`。本机文件经受限读取、文件头校验和静态图片解码检查后，主进程只将文件名、类型和原始字节传给当前窗口，保留 PNG 元数据和 JPEG 方向。渲染端在可见步骤前后检查空页和编辑状态，再复用手动选图动作。窗口内只保留当前一张参考图，组件卸载时回收预览 URL。载入本身不会写入图库、发起 AI 请求或生成图片，关闭窗口或完整刷新后不会从磁盘自动恢复。

`ui_inpaint_creation_image` 通过图库文件名打开创作页现有局部重绘编辑器，使用以原图左上角为原点的像素矩形建立遮罩。`prompt` 只覆盖本次重绘的主提示词，角色和负面沿用编辑器。执行复用 `nai:inpaint`，用前台一次性票据关联 Agent 任务、进度和取消，通过现有生成权限和付费授权处理。已保存结果返回紧凑回执，记录来源、成品、独立的 Anlas 与 V5 免费额度观测和停止原因，由现有操作编号日志持久化。后续可用 `get_operation` 核对。

Vibe Transfer 的配置位于 NaiGenParams.vibeReferences。编码使用官方 image/ai/encode-vibe，结果以原图内容哈希、模型和信息提取量为缓存键，存入 image-library/vibes；强度仅在生成请求中使用。收费前由现有 operation policy 确认，未知写入保留 pending 标志。经典窗口和画布共用 `nai:vibe-reset(entry)`：用户核对余额与记录并确认后，仅清理该缓存键的不确定状态；正在编码或已有有效缓存时拒绝重置。重试须另行点击编码并经过原收费确认。生图只读已完成缓存，不触发编码。图集素材回收扫描工作台、收藏、图库 PNG 文本和当前渲染草稿，保留近期素材及编码缓存来源。

## 画布提示词和前台恢复

只读画布请求通过既有的恢复就绪通知等待当前窗口注册监听。等待和读取都有超时，共用并发限制，关闭窗口及取消请求时释放等待。仅打开窗口时，等待期间允许平移和缩放，仍检查活动标签、内容、选择和对话。写操作不自动重发。

画布提案的 `chat.message.differences[]` 依照预演后的实际卡片附带可选的 `anlasEstimate` 与 `presetWarnings`。前者为单卡执行一批的区间，已计参考费。后者提示有效正向标签与全局负面、自动负面预设同词，以及明确画面文字与自动 no text 的风险。角色负面仅与该角色自身对照。智能优化也检查完整建议及部分采纳后的当前稿。检查不改写设置、画师串或词序。前台执行后按工作台结构化事件显示该批的余额与免费额度变化，未知费用不得等同免费。

选中的画布操作卡通过 `canvas:output-draft(workspaceId, versionId, imageName)` 只读核验所示版本。工作台、版本、文件名和执行记录均吻合才返回生成时的可编辑提示词，旧记录缺失时返回空。依据主词、负面、角色文本和位置识别图稿差异。画布 AI 对本轮引用的结果，在 `imageEvidence[].execution.changedFields` 区分当前卡与生成稿。仅有差异时按本轮 16000 字符总预算附带 `promptAtGeneration`；超限标记 `promptOmitted`。不携带工作台其他版本、对话、遮罩或账户余额。

画布 AI 的 `edit_canvas` 和前台 MCP 的 `ui_infinite_canvas(action=propose_edit)` 共享 `createOperations[].label`。可选的单行标题为 1 至 60 个字符，去掉首尾空白后复用操作卡原有命名。未提供时保留类型与编号。建议概览、差异、卡片、引用及上下文共用该名称，节点定位仍用 id。更新已有节点不接受此字段，避免覆盖手动命名。标题不会写入生图请求。应用提案只修改画布，执行仍单独确认。

通过前台 MCP 执行可辨认且已完整显示的卡片时保留当前视野，空间不足时再定位。显式选择和适应全图仍按请求移动视野。

内置画布助手用完整节点配置核对原稿。外部提案和两种来源的采纳均通过 `canvas:review-prompts` 送交同一份本地词库与权重检查，按执行顺序合并同一卡的提示词更新。新增异常权重或覆盖已有画师时整组提案不写入卡片。检查结束再核对来源版本，保持手动编辑的优先权。`canvasRequestedArtists` 仅从本轮用户消息提取指定画师串，写入模型上下文 `requestedArtistGroups`。单张新建生图卡或单张空白卡的首次编排在返回提案前按原文核对，多个新建生图卡可试不同画师组合。画布不会从对话历史、附件或模型答复补设锁定。快照中的 `anlasEstimate` 取执行栏的费用估算，实际结果以执行事件为准。

`ui_infinite_canvas(action=add_mask_strokes)` 要求活动标签、最新修订号、空闲重绘卡的 `node_id`、当前底图的 `source_id` 和 1 至 64 条笔画。每笔含短边比例 `radius`（0.0001 至 0.5）和 1 至 256 个从左上角按宽高归一化的 `points`。只追加到手动画笔使用的 `strokes`，一次操作可整体撤销。用 `get_infinite_canvas_context(node_id,include_mask_preview=true)` 核对当前黑白选区，白色为重绘区。预览复用内置助手的有界渲染，PNG 单独作为图片块返回。指定 `mask_size=preview` 可得到同样的预览。传 `mask_size=source` 按底图尺寸渲染，与执行共用相同笔画及绘制函数，限制为边长是 64 的倍数且不超过 4194304 像素。该图片块的 data 可直接用作 `plan_inpaint` 的 `mask_base64`。绘制、读取均不触发生成。截图等待画布绘制并复核标签、修订、选择、镜头和聊天状态。

`ui_create_workspace` 省略 `form_action` 时仍直接填写并提交。传 `prepare` 只展示表单。仅未手动改动的助手表单提供 `desktop.workspaceCreation`，恢复或关闭须以最新 `expected_token` 和相同的 `title`、`source` 及适用的 `image_name` 传 `resume` 或 `cancel`。一旦已尝试提交，不能再恢复提交。中断后先核对 `get_operation` 与项目列表。

手动卡片、画布 AI 和 `ui_infinite_canvas` 在 `createOperations`、`updateOperations` 中共用 `cfgRescale`（0～1）和 `noiseSchedule`。节点的 `params` 保留编辑值，`outputSize` 和 `effectiveNoiseSchedule` 表示生效值。局部重绘和扩图使用同一 infill 规则，V5 或选择 native 时生效值是 karras。额外噪声 `noise` 只适用于图生图和增强。放大不依赖生成调度。

画布 AI 对本轮明确引用的图片，读取本地生成记录的采样参数、画师组和权重风险。引用输出时按工作台 ID、版本 ID、图片名称匹配所属批次，只投影批次的状态、数量、额度变化和相关配置，不附带历史对话、账户余额或其他候选。缺少记录时不能拿当前编辑值代替。`read_image_prompt` 同步提供 `artistGroups`、`weightWarnings` 和 `sampling`，无法读取完整配方时采样信息为 null。成品中的词已经合并预设，不能根据成品反推编辑器开关。

`plan_inpaint` 的角色数与各模型上限一致。指定 target 时仅保留对应角色的角色字段改动，全局改动仍可单独审阅。实际发图时 mode 为 vision，降级仅发文字时为 text 并附带警告。重绘建议会移除新增异常权重的字段，涉及画师的修改带 `requiresArtistReview: true`，在手动重绘视图中默认未勾选。工作台讨论和外部建议在提交和采纳时均拒绝新增异常权重。工作台对画师变动显示风险文字，用户可在对照后决定是否采纳。

画布内置 `edit_canvas.promptVariant` 和外部 `ui_infinite_canvas(action=propose_prompt_variant,message,variant)` 共用单处替换。源卡必须是当前固定种子、无底图的文生图，参考图须能定位到画布节点。内置助手须在本轮引用，或先通过 `inspect_canvas_node` 收到该卡的完整配置。传入 `nodeId`、`field`（`base`、`negative`、`character` 或 `characterNegative`）、`before`、`after`，仅角色字段另传从 0 开始的 `characterIndex`。原文必须在字段中唯一。只有空的负面字段可以传入空字符串作为 `before`。按字面替换，复用画师与权重检查。展开成一张普通待采纳新卡，源卡纳入采纳时的内容校验。复制当前编辑稿、模型、角色、生成参数和可定位的参考绑定。张数设为 1，不复制历史输出，不自动执行。

`optimize_prompt`、`preview_prompt` 和 `analyze_prompt` 保留编辑稿的空角色位。已有稿优化沿用逐项采纳的角色对应规则，按本地源稿还原可匹配的角色 ID，不采信模型生成的 ID。涉及原有标识或空位且无法安全对应时仅退回角色列表，其余字段仍独立审阅。实际生图仍按现有规则处理空位。

精确参考在画布快照、新建卡片及连线建议中共用 `targetCharacterIds`、`bindingOverrides` 和 `preferSameOutfit`。仅 V5 角色类用途支持角色关联及服装偏好，失效的角色关联会在采纳前拦截。更换对象时移除旧对象的覆盖值，复制时保留明确的 false；差异中显示角色序号及是否发送绑定。

`ui_infinite_canvas` 的 `compact_ai(thread_id,last_message_id,confirm=true)` 沿用手工压缩和单次授权票据。需当前 `chat.threadId`、`chat.message.id`、无草稿且 `chat.uncompactedCount` 至少 6，完成后检查 `chat.compactedCount`。压缩中也会显示 pending。所有动作在进入时精确核对标签和文档版本。`propose_edit`、`apply_proposal`、`ask_ai`、`run_operation` 的可见等待期间只允许单纯的镜头变化，仍核对活动标签、内容版本、选择、会话及编辑态。

本轮已有指定图且没有回指时，不混入前几轮的旧图像素。历史消息及其编号仍保留。互动前缀的程序检查只按正权重、不同角色计数。锁定画师的优化不附加该画师的题材统计。启用且未改动的安装版漫画模板在无漫画意图的任务中仅提供适用条件和全文读取入口。显式指定、涉及漫画、已修改或带自定义资源的版本仍按完整入口加载。不会改写磁盘上的 Skill 或启用顺序。

创作标签在本机已有的 `np-creation-tabs-v1` 中按标签记录未成功提交的 `aiInstruction`，已成功返回的同一要求、结果、重新生成开关和单次画师修改授权不写入。只有未发送要求的标签也视作有内容，外部导入会另开标签。

画布按本轮需求、附带文档和明确引用卡的正向稿判断是否在首轮展开漫画全文。标题、先前对话、普通网点印刷或黑白摄影不单独触发展开，仍可用 `read_skill_reference` 补读冻结版本。用户本轮明确要求每幅共用一组画师原文时，画布模型上下文的 `requireArtistMixOnEachNewCard` 为真，`edit_canvas` 对各张新生图卡逐一核对 `requestedArtistGroups`。不同画师对照不套用整组要求。截屏等待可见缩略图，额外等待上限为 750 ms，普通上下文读取不等待图片解码。

本轮没有新原文且明确要求保留上一条画师串时，仅核对最近一条未压缩的用户正文中带标记且不歧义的一组原文，并标记 `artistMixFromPrevious`。模型回复、附件和摘要不参与。画布建议逐卡核对角色数量和位置，V4.5 只允许 A1～E5 网格，V5 也可使用归一化坐标。角色数量或位置不合规时在对话保留原因和序号，整轮不提交，不自动重试。采纳前复核更新合并后的角色和模型。

## 会话模型

创作 AI 由 `modules/prompts/chat.ts` 在选择供应商和图片降级之前决定本轮去向。优化、描述转提示词、反推编排、画面推测、重绘规划、画布对话与摘要、工作台讨论、批量翻译共用入口。图片生成、局部处理、本地识图与标签工具继续走原业务实现。接管不修改用户设置。接管任务不使用已配置供应商的窗口估算值，画布 `usage.contextWindow` 可省略，自动压缩仍按本地预算与消息数触发。接管时不向原模型提交正文，也不把外部助手的 Token 填入原供应商账单。接口连通性和识图诊断必须反映真实供应商，接管期间不会代答。

- `set_ai_session(action,confirm=true)` 由获得明确授权的客户端发起。要求已允许 Agent 调用 AI。开发实例通过当前 MCP 连接接管，安装版另在应用中确认。attach 只允许一个连接，detach 取消等待中的轮次并恢复原接口。主窗口及画布显示提供方和任务进度，用户可通过 `ai:session-restore` 携带最新 revision 结束接管。断线、权限撤销或 30 分钟无活动时暂停，手动恢复或重新接入。任一多轮会话不在中途切换提供方。
- 调用原业务工具后，在**同一连接并发**发 `read_ai_request()`。可单传 `wait_ms` 等待最多 25000 毫秒，每连接同时只允许一个等待。`taskId` 对应应用任务，可能为空。按 `traceId` 串联一次工具循环，`requestId` 每轮唯一。传 `request_id` 时按 `offset` / `limit`（字符串下标，最多 65536）读到 nextOffset 为空再拼接 data，得到 messages、tools、format 和可选 temperature。图像用 `image_index` 从 0 读取独立图片块。仅向所有者投影业务字段，不传服务配置、思维链或回调。待处理输入只存内存，最多 8 轮共 64 MiB，每轮最长 12 分钟。最近 40 轮仅留时间、来源、工具名和状态等元数据，断开清空。
- `answer_ai_request(request_id,content | tool_calls | error)` 仅接受本轮开放的工具及参数约定，参数对象由应用转成工具调用并生成 ID。回复仅交回原调用栈，不能跳过解析、业务规则、前台采纳或收费确认。核对原任务结果，超时先查操作记录。MCP 的接管和回复动作沿用操作编号去重，读取模型输入不在调用摘要中落正文。

- `preview_tag_translations(tags)` 使用应用内词库翻译的同一个模型请求和校验。先按本机词库查找 1 至 24 个标签，画师、画师别名和未知项进入 skipped。只返回当前译名和候选，不写入词库。需 AI 权限与操作编号。
- `get_app_state.capabilities.ai.session.history` 和顶栏仅展示等待中及最近 8 轮活动的非正文信息。任务启动时冻结模型路由，接管状态改变时终止该任务的后续派发，包括摘要转对话和翻译分批。接管及暂停期间供应商入口也会拒绝外发。
