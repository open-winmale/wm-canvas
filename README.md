<div align="center">

<img src="frontend/public/logo.svg" alt="WmCanvas Logo" width="88" height="88" />

# WmCanvas

**基于 `wmshare` 数据生态的可交互金融网格画布与 AI 看板**

自由编排的 24 列画布、跨源沙箱卡片、真实行情直连，以及内置的自然语言搭建智能体。

![Python](https://img.shields.io/badge/Python-%3E%3D3.11-3776AB)
![Node](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933)
![React](https://img.shields.io/badge/React-19-61DAFB)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115%2B-009688)
![Data](https://img.shields.io/badge/Data-wmshare_SDK-ef4438)
![License](https://img.shields.io/badge/License-MIT-yellow.svg)
[![CI](https://github.com/open-winmale/wm-canvas/actions/workflows/ci.yml/badge.svg)](https://github.com/open-winmale/wm-canvas/actions/workflows/ci.yml)

</div>

---

## 简介

WmCanvas 是一个轻量的金融看板产品。每张卡片都是一份单文件 HTML（内嵌 CSS/JS 与数据契约），运行在独立来源的沙箱 iframe 中，通过 Bridge SDK 接收后端推送的真实数据；数据源由后端直接调用 [wmshare](https://github.com/open-winmale/wmshare) Python SDK 获取，密钥只在后端进程内使用。

内置的 AI 看板智能体（基于 Pi RPC 运行时）可以根据自然语言查询数据接口、编写卡片 HTML、绑定真实接口并调整画布布局。整个过程不需要手动配置代码绑定表单，卡片发生异常时由卡片自身展示真实错误与重试入口。

## 界面预览

**金融网格看板**：时钟、市场温度、K 线、权重热力墙等多卡片自由组合与拖拽编排。

![WmCanvas 金融网格看板](docs/images/wmcanvas-home.png)

**AI 智能体搭建**：在右侧对话面板用自然语言描述需求，自动检索数据接口、编写卡片并放上画布。

![WmCanvas AI 智能体搭建](docs/images/wmcanvas-ai.png)

## 核心特性

- **金融网格画布**：24 列逻辑网格，支持网格吸附、纵向自动压实、蓝框占位预览、锁定位置、紧凑排列与看板全屏（隐藏顶部导航栏）。
- **顶部手柄带拖拽**：卡片顶部 `44px` 标题带为拖拽手柄（悬停显示抓手光标，正文区域不触发拖动、保留正常选择与交互）。
- **独立卡片模型**：模板只负责复用，卡片只属于当前页面。放入看板或跨页复制的每一张卡都是独立副本，参数、绑定与源码互不影响。
- **跨源沙箱与零 Mock 原则**：卡片运行在独立端口沙箱 iframe 中，CSP 禁止卡片直接发起外部网络请求；严禁任何内置假行情兜底，加载、未绑定、报错、空数据均由卡片自身渲染真实状态面板。
- **多源数据直连**：后端直连 `wmshare` Python SDK（友好 API 与数据目录函数），同时支持自定义 HTTP 数据源与静态数据；内置 TTL 缓存与 SingleFlight 并发合并、参数合同校验、量级守护容错与跨市场标的自动拆批合并。
- **AI 智能体搭建**：内置 Pi 运行时（无需全局安装），支持自定义模型供应商与模型列表、API Key 加密存储、流式 SSE 输出、历史会话持久化与工具生成卡片前的静态安全校验。
- **即用预置模板**：内置 7 个高质量模板（全球时钟、多标的 K 线、A 股市场温度、权重热力墙、指数走势、Markdown 便签、银行股息分红分析），可在模板库反复添加生成独立实例。
- **三个内置看板**：默认预置「金融全景看板」（`page-main`）、「港股美股精选」（`page-hk-us`）与「转债」（`page-cbond`）三个内置看板。其中「转债」包含转债行情与估值、条款事件雷达、转债市场温度、今日大盘温度、转债条款与事件、全市场转债快照、转债机会雷达共 7 张独立实例卡片及固定网格布局（预设源码位于 `backend/app/presets/cbond/`，通过版本化迁移写入已有数据库；若已有同名「转债」页面则保留原页面不重复创建）。

## 架构概览

```text
浏览器 (React 19 + TanStack Query)
  │
  ├── REST / SSE ──────────────► FastAPI 后端 (127.0.0.1:8000)
  │                                 ├── SQLite (data/app.db)：页面 / 卡片 / 模板 / 布局 / 加密供应商配置
  │                                 ├── wmshare Python SDK：直连云端行情与基本面数据（密钥仅存后端）
  │                                 ├── HTTP / 静态数据源适配器
  │                                 └── AI 会话管理器 (asyncio 子进程管理)
  │                                         │ stdin/stdout JSONL (RPC 协议)
  │                                         ▼
  │                                 Pi 子进程 (Node，隔离环境变量与目录)
  │                                         └── wmcanvas-tools.ts 自定义工具
  │                                                 └── HTTP 回调本机 FastAPI 工具/数据接口
  │
  └── iframe postMessage ◄─────► 沙箱静态服务 (127.0.0.1:8010，独立 Origin)
                                    ├── runner.html + bridge-sdk.js（Bridge 通信与手柄拖拽桥接）
                                    ├── 预置本地 window.echarts（无外网 CDN）
                                    └── 单文件 HTML 卡片（CSP: connect-src 'none'）
```

## 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 前端 | React 19、TypeScript、Vite 6、Tailwind CSS 4、react-grid-layout、TanStack Query、ECharts 5 |
| 后端 | Python、FastAPI、SQLAlchemy 2、Pydantic 2、SQLite、`wmshare` Python SDK |
| 卡片沙箱 | 跨源 iframe、Bridge SDK（postMessage + channelId 三重校验）、CSP 网络隔离、本地 ECharts |
| 智能体 | Pi (`@earendil-works/pi-coding-agent@1.12.0`)、JSONL RPC 子进程、TypeScript 工具扩展、官方内置 MCP、Skill 技能系统、SSE 流式推送 |
| 测试 | pytest（TestClient + 临时 SQLite）、Vitest（jsdom + 假时钟）、Playwright（手动单用例冒烟） |

## 快速开始

### 1. 环境要求

- **Python >= 3.11**（推荐 3.12）
- **Node.js >= 22.19.0**（Pi 运行时的最低版本要求）
- **pnpm >= 9**（仓库使用 `lockfileVersion 9.0`，pnpm 9 或 pnpm 10 均可）

### 2. 安装依赖

#### 方式一：一键 Python 脚本（推荐，支持 Windows / macOS / Linux）

根目录的 `start.py` 仅依赖 Python 标准库，会自动完成：系统版本检查、创建 `.venv`、安装后端依赖与 `wmshare` SDK（优先使用同级目录 `../wmshare` 本地 editable，不存在则从 GitHub 拉取）、按需 `pnpm install`、同步沙箱 `echarts.min.js`、`agent-runtime` 执行 `npm ci --ignore-scripts`、按 `.env.example` 生成 `.env`，随后拉起后端（8000，内嵌沙箱 8010）与前端 Vite（5188）并等待健康检查通过。

```bash
# Windows（PowerShell / CMD / Git Bash）
python start.py

# macOS / Linux
python3 start.py
```

常用参数：

| 参数 | 说明 |
| --- | --- |
| `--setup-only` | 只配置环境，不启动服务 |
| `--force-setup` | 忽略安装哈希缓存，强制重装全部依赖 |
| `--no-setup` | 跳过依赖检查与安装直接启动（日常秒启） |
| `--local-wmshare` | 强制使用同级目录 `../wmshare` 的本地 SDK |
| `--stop` | 停止并释放 8000 / 8010 / 5188 端口（清理残留进程） |
| `--check` | 仅检查 Python / Node / pnpm 版本是否满足要求 |
| `--open` | 启动完成后自动打开浏览器 |

退出与端口清理：

- 在终端按 `Ctrl+C`、收到 `SIGTERM`，或在 macOS 关闭终端窗口（`SIGHUP`）时，脚本会自动终止整棵进程树（Windows 用 `taskkill /T /F`，macOS/Linux 用独立进程组 `os.killpg` 先 `SIGTERM` 后 `SIGKILL` 兜底），并确认 8000 / 8010 / 5188 端口全部释放。
- 脚本启动前也会自动清理这三个项目端口上的历史残留监听进程；也可随时单独执行 `python3 start.py --stop` 清理。

macOS 适配说明：

- 若系统自带 `python3` 低于 3.11，脚本会自动在 PATH 及 `/opt/homebrew/bin`、`/usr/local/bin` 中查找 `python3.12` / `python3.11` 并重新执行自身；也可显式运行 `python3.12 start.py`。PATH 也会自动补充 Homebrew（Apple Silicon `/opt/homebrew/bin`）与常见 pnpm 目录，兼容终端直接运行或 Finder 双击入口。
- 前置系统工具（脚本会检测并给出明确安装提示）：Python >= 3.11（`brew install python@3.12`）、Node.js >= 22.19（`brew install node`，需满足 Pi 运行时要求）、Git（首次执行 `xcode-select --install` 即可）。`pnpm` 若未安装或低于 9，脚本会依次尝试 `corepack enable` 与 `npm install -g pnpm@latest` 自动补齐。

#### 方式二：手动分步安装

克隆仓库后，在项目根目录执行：

```bash
# 创建并激活 Python 虚拟环境
python -m venv .venv

# Windows (PowerShell / Git Bash)：
source .venv/Scripts/activate
# macOS / Linux：
# source .venv/bin/activate

# 安装后端依赖（已按通用锁文件精确锁定全部 Python 依赖，并包含锁定 commit 的 wmshare SDK）
pip install -r backend/requirements.txt
# 如果你需要本地开发 ../wmshare 源码仓库（同级目录已有 wmshare），可在上述安装后覆盖为本地开发版：
# pip install -e ../wmshare

# 安装前端依赖并同步沙箱本地 ECharts 静态资源
pnpm --dir frontend install
node scripts/sync-vendor.mjs

# 安装内置 AI 智能体运行时（package-lock.json 锁定版本）
cd agent-runtime
npm ci --ignore-scripts
cd ..
```

> `sync-vendor.mjs` 会把前端依赖中的 `echarts.min.js` 复制到 `backend/app/static/sandbox/vendor/`（该目录已被 gitignore）。`pnpm dev` 启动时也会自动执行这一步，但手动启动后端或构建生产包前请先执行一次。

### 3. 配置数据凭证

```bash
cp .env.example .env
```

在 `.env` 中填入 `WMSHARE_CLIENT_ID` 与 `WMSHARE_CLIENT_SECRET`（留空则使用匿名公共池额度），也可以稍后直接在网页右上角的「设置 / Wmshare 数据源」中填写、测试连接并保存。配置完成后 `.env` 会自动原子合并写入，无需重启后端。

### 4. 启动项目

使用一键脚本（自动配置依赖并管理退出清理，见上文 `start.py` 参数表）：

```bash
python start.py          # Windows
python3 start.py         # macOS / Linux
```

开发模式（仅启动服务、不做环境安装；同时拉起后端与前端热更新服务，退出时自动清理整棵进程树）：

```bash
pnpm dev
```

| 入口 | 地址 | 说明 |
| --- | --- | --- |
| 前端开发界面 | `http://127.0.0.1:5188/p/page-main` | 日常开发访问入口（Vite 热更新，接口代理到 8000） |
| 后端 API / Swagger | `http://127.0.0.1:8000/docs` | FastAPI 接口文档 |
| 卡片沙箱源 | `http://127.0.0.1:8010` | 仅供卡片 iframe 加载，不直接访问页面 |

生产模式（后端直接托管构建好的前端静态文件与路由回退）：

```bash
pnpm build
cd backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

浏览器访问 `http://127.0.0.1:8000` 即可。

## 环境变量配置（`.env`）

`.env` 已被 `.gitignore` 忽略，请勿提交真实密钥。以下为后端实际读取的变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_SECRET_KEY` | 首次启动自动生成 | 用于派生 Fernet 密钥，加密存储 AI 模型供应商的 API Key；留空时后端自动写入 |
| `WMSHARE_BASE_URL` | `https://api.winmale.com` | `wmshare` 数据服务地址 |
| `WMSHARE_CLIENT_ID` | 空 | 应用凭证 Client ID（对应 SDK `client_id`） |
| `WMSHARE_CLIENT_SECRET` | 空 | API Key（对应 SDK `client_secret`），仅保存在后端本地 |
| `WMSHARE_DEFAULT_MARKET` | `cn` | 默认市场（`cn` / `hk` / `us`） |

未配置 `Client ID` / `API Key` 时默认使用匿名公共池（额度与频次由全体用户共享）。当公共池试用额度耗尽（`EC_BALANCE_EXHAUSTED` 等终态码）或触发公共池限制时，后端按 SDK 错误码精确区分并标记终态额度错误不可盲目重试，卡片错误面板展示明确提示与申请地址，页面顶部同时弹出琥珀色提醒横幅与「额度异常」徽章（提供直达 `https://open.winmale.com/sdk-api` 的「获取 wmshare API KEY」外跳按钮与「去设置填入凭证」入口；保存凭证后卡片自动重查恢复、提示自动消失）；AI 工具遇到同类错误也会引导用户申请并配置凭证，而不是反复重试或改写卡片。
| `SANDBOX_HOST` | `127.0.0.1` | 沙箱服务监听主机 |
| `SANDBOX_PORT` | `8010` | 沙箱服务监听端口 |

## 核心设计与使用说明

### 1. 模板与独立卡片模型

- **模板（Template）**：模板库中的蓝本（`is_template=True`），可反复添加到不同看板。
- **卡片实例（Card）+ 摆放（Placement）**：从模板添加或从其他看板复制时，后端都会克隆一份全新的独立 Card（携带自己的 `params`、`bindings` 与 `sourceHtml`）并创建 Placement（只存 `x, y, w, h, minW, minH, locked` 几何与锁定状态）。
- 数据库对 `placements.card_id` 设置了 **UNIQUE 唯一约束**，从物理上禁止同一张卡片实例跨页面共享引用。修改或删除模板不会影响已放置的卡片；移除卡片（需弹窗二次确认）会一并清理它的专属 Card 记录。

### 2. 画布交互

- **拖动卡片**：按住卡片**顶部 `44px` 手柄带**拖动，悬停显示抓手光标；正文区域不触发拖动，方便直接点按钮、看图表或编辑便签。卡片作者也可用 `data-wm-drag-handle` 指定手柄、用 `data-no-drag` 排除区域，或用 `data-wm-drag-height` / `window.WM_DRAG_HEIGHT` 调整手柄高度。
- **卡片右上角悬停按钮**：鼠标悬停卡片右上角浮现「放大」和「···」两个按钮。
  - 「···」菜单：刷新当前卡片数据（带查询端口的卡片显示，穿透缓存重拉）、复制到其他看板、另存为模板、锁定/解锁位置、恢复默认大小、移除卡片（二次确认）。
  - 「放大」弹窗：顶部有一条细顶栏，左侧显示卡片名称，右侧是「···」菜单与关闭按钮；支持 `Esc`、点击外部背景关闭，打开期间锁定底层页面滚动。
- **底部悬浮胶囊工具条**（从左到右）：
  - **AI 智能体**：打开/收起当前看板的 AI 对话面板。
  - **看板全屏**：隐藏最上方 WmCanvas 导航栏，让画布铺满整个视口；再次点击或按 `Esc`（无弹窗/菜单打开时）退出，离开看板页自动恢复顶栏。
  - **强制刷新**：穿透缓存重新拉取当前看板全部卡片数据。
  - **回到顶部**：滚动回画布顶部并触发图表尺寸重算（向上箭头图标）。
  - **`···` 更多菜单**：显示/隐藏网格参考点、自动紧凑排列、锁定/解锁画布拖拽、新建页面、页面设置/删除页面、设置。
  - **`+ 添加卡片`**：打开添加抽屉，支持从模板添加、复制其他看板的卡片、AI 帮我添加（描述需求后交给当前看板的智能体自动建卡并放上看板）。
- **右下角保存状态**：低透明度的小胶囊显示 `已保存` / `保存中…` / `保存异常`，鼠标移入时变清晰，不遮挡卡片交互。
- **便签模板直接编辑**：便签卡支持点击正文直接进入 Markdown 编辑，输入自动防抖保存，失焦或按 `Esc` 切回渲染视图。

### 3. 数据契约与零 Mock 原则

- **参数与绑定**：每张卡片只存一份 `params` 和 `bindings`。`params` 的值可以是字面量或 `{"$context": "key"}`（引用页面上下文变量），未设置键回退到 `manifest.paramsSchema` 的 `default`。`query` 参数引用写作对象形式 `{"$param": "paramName"}`。
- **端口透传**：查询结果默认全字段透传（提供 `rows` 与 `value` 等 `DataEnvelope` 结构），只有显式配置 `transforms` 时才执行转换流水线。
- **零 Mock 兜底**：接口报错、加载中、未绑定、空集合分别渲染 `card-data-error` / `card-data-loading` / `card-data-unbound` / `card-data-empty` 状态面板；错误面板完整展示报错与提示，并提供「重新获取」按钮调用 `WmWidget.retryData()`。后端测试 `test_presets_no_mock.py` 强制检查所有数据预置模板不含模拟数据标记。
- **wmshare 适配层容错**：触发 SDK 单位量级上限守护时自动以 `validate=False` 重试并在 `meta.warning` 透明记录；含多市场代码的标的数组自动按 `cn`/`hk`/`us` 拆分子调用并按原顺序合并结果。

### 4. 前端表单与 API 边界

界面刻意不暴露代码编辑器页面，也不提供手动数据绑定表单。卡片源码、参数与绑定的结构化修改全部通过后端 REST API（`PATCH /api/cards/{id}`、`POST /api/pages/{id}/cards` 等）完成，供内置 AI 智能体或外部脚本调用；普通用户只需关注画布、模板和对话。

## AI 看板智能体

内置 Pi（版本锁定在 `agent-runtime/package.json` 的 `1.12.0`），随项目本地安装，不要求用户全局安装 `pi`。

### 模型供应商配置

在「设置 / AI 智能体 (Pi)」中配置，无需命令行登录：

- 支持自定义添加多个供应商，协议包括 `openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`（内置常见服务商模板，含 DeepSeek、OpenAI、Kimi、Anthropic 等兼容端点）。
- 支持拉取模型列表（调用 `/models`）、测试连接（报错文本自动脱敏）、一键应用当前使用的供应商与模型；新模型默认上下文窗口 1M、最大输出 128k（支持 `1M`/`128k` 简写）。
- 模型列表每行可独立勾选 `推理` 与 `图片` 输入能力；勾选 `图片` 会写入 Pi `models.json` 对应模型的 `input: ["text", "image"]`（未勾选写 `input: ["text"]`），保存后下一条消息自动重启 Pi 进程并恢复原会话上下文。

### 安全隔离与密钥保护

- **密钥加密落库**：API Key 用 `APP_SECRET_KEY` 派生的 Fernet 密钥加密后存入 SQLite `agent_providers` 表，接口只返回 `hasKey` 与后四位掩码；`data/pi-agent/models.json` 只写环境变量引用（如 `$WMCANVAS_KEY_<SLUG>`），真实密钥仅在拉起子进程时通过环境变量注入，不落明文文件、不进命令行参数。
- **环境隔离**：子进程设置 `PI_CODING_AGENT_DIR=data/pi-agent`（不读写用户全局 `~/.pi/agent`）与 `PI_OFFLINE=1`，以 `-ne -ns -nc -np -nbt` 启动——不加载用户全局扩展/Skill/上下文文件，不授予系统 shell 或文件读写工具；通过显式 `-e` 只加载 `wmcanvas-tools.ts`（看板与数据工具）、`skill-tools.ts`（Skill 技能工具）以及官方内置 `builtin:mcp`（按需配 `builtin:tool-search` / `builtin:codemode`）。
- **Skill 技能系统（开放 Agent Skills 规范）**：支持在「设置 → Skill 技能」启停、导入 zip、新建或删除技能；内置金融卡片工艺、数据接口选型、看板布局 SOP 三项技能。扩展在每轮对话前通过 `systemPromptOptions.sections` 增量注入 `<available_skills>` 目录（不改静态 `system-prompt.md`，保留提示词缓存），模型按需调用 `activate_skill` 获取正文、`read_skill_resource` 读取目录内文本资料（realpath 限制在技能目录内，zip 导入拦截路径穿越与符号链接）。上下文压缩导致已激活正文丢失时自动重新附上。
- **MCP 服务（官方内置 MCP）**：支持在「设置 → MCP 服务」添加本地 stdio 或远程 Streamable HTTP 服务，支持测试连接与导入客户端 `mcpServers` JSON。密钥类环境变量/请求头 Fernet 加密存库，通过进程环境变量 `${...}` 引用注入；禁止 `!命令` 执行语法、非回环 HTTP 默认禁用（可信内网可显式勾选）；配置变更后平滑回收 Pi 进程下一条消息生效。后台 `extension_ui_request` 确认/授权弹窗自动回复取消，防止会话死锁。
- **会话持久化**：对话记录存 SQLite `agent_chat_sessions`，Pi 原生会话存 `data/agent-sessions/*.jsonl`；后端重启、切换供应商或回收空闲进程后，可通过 `--session` 恢复原会话上下文。后端最多常驻 4 个空闲 Pi 进程，超出自动回收最久未用进程。
- **工具前置校验**：`add_card` / `update_card` 在落库前静态检查 HTML，拦截外部 `<script src>`、卡片内 `fetch()`、非法 `data-wm-manifest` JSON 与内联 JS 语法错误，并把具体错误反馈给模型自我修正；`preview_data` 要求模型写绑定前先试取真实接口验证字段与单位。

### 实时通信与工具清单

- 前端 `AgentPanel` 通过 REST 发送消息/停止 + SSE（`/api/agent/sessions/{id}/events`）订阅流式回复、思考过程、工具调用状态与 `board_dirty` 刷新通知；收到 `board_dirty` 自动刷新画布缓存。
- 工具清单：
  - 数据发现：`search_data_interfaces`、`get_interface_contract`、`preview_data`
  - 看板与卡片：`get_board_state`、`get_card_source`、`create_page`、`add_card`、`update_card`、`move_card`、`remove_card`、`save_as_template`
  - 附件读取：`read_attachment(attachmentId, offset, limit)`（分段读取用户上传文件的提取文本）

### 图片与文件附件上传

- 输入框支持通过回形针菜单选择文件、Ctrl+V 粘贴截图或直接拖拽投放。图片在前端压缩（EXIF 转正、长边 ≤ 1568px、JPEG 质量 0.86）后先上传，输入框显示缩略图，发送时以附件 ID 传给后端；图片预览和历史气泡通过 URL 按需加载，不在消息快照 JSON 里重复携带 base64。
- 支持范围与限额：
  - 图片：`PNG` / `JPEG` / `WebP`（魔数校验），原文件 ≤ 20MB，单条消息最多 4 张；仅在当前模型开启「图片」能力时可发送，否则输入框给出警告并禁用发送。
  - 文件：文本/代码/CSV/TSV/JSON/MD 等（`utf-8-sig` 失败回退 `gb18030` 中文编码）、Excel `.xlsx`、PDF `.pdf` 文本提取，单文件 ≤ 10MB，单条消息附件总数 ≤ 8 个。老 `.xls`/Word 暂不支持并给出明确提示；无文本层扫描 PDF 返回明确提示建议按截图上传。
- 文件在服务端上传时一次性提取文本缓存到磁盘，消息正文只附摘要与前 4,000 字符预览，模型按需调用 `read_attachment` 分页读取剩余内容（不改变 `-nbt` 无 shell/文件权限隔离）。
- 存储与接口：原始文件和 `<uuid>.txt` 文本存于 `data/agent-attachments/`（已被 gitignore），元数据存 SQLite `agent_attachments` 表。接口：`POST /api/agent/attachments`（multipart 上传）、`GET /api/agent/attachments/{id}`（图片 inline 预览/文件下载）、`GET /api/agent/attachments/{id}/text?offset&limit`（文本切片）。后端启动时清理超过 24 小时未被任何历史会话引用的孤儿附件。

### 卡片与组件标注（Select Element）

功能收敛为两个入口、两种粒度，确认加入前都不会直接发送消息。所有引用以行内胶囊的形式直接嵌在输入框文本流中（例如「你好 [胶囊] 修改一下这个」，按光标位置插入而非放在上方附件附录里），点击胶囊可编辑批注、胶囊右侧 `×` 或 Backspace 可删除；点击发送时才按文本流顺序序列化为内联 `<ref_N/>` 引用标记加下方 `<ref_context>` 详情块发给模型。已发出的用户消息气泡同样解析渲染为「原文 + 内联胶囊」而非长段原始参数，并兼容早期未带 `<ref_context>` 标签的历史标注消息。

- **AI 输入框旁的标注按钮（回形针左侧）= 选卡片模式**：只选画布上的整张卡片（顶栏、底部工具条、卡片内部子元素均不单独命中）。点击开始后 AI 面板临时隐藏，鼠标悬停（含 `mouseover` 进入沙箱 iframe）高亮整张卡片并显示卡片名标签；左键点击卡片（沙箱桥会把 iframe 内部点击跨域回传给宿主）会弹出紧凑的「卡片标注」弹窗（卡片名、`placementId`、尺寸与批注框，四周保留 16px 安全边距）。点「加入输入框」把卡片胶囊加入输入框并回到选卡状态继续多选；顶部右侧按钮在已有选中项时变为绿色「确定选中」，点击它（或按 `Esc`）结束并恢复 AI 面板。
- **卡片放大弹窗头部的白色标注按钮 = 选内部组件模式（同样支持多选）**：放大弹窗保持打开，鼠标可穿透到卡片跨源沙箱 iframe 内部选择具体子组件（点在按钮内图标上时优先选中整个按钮）；支持 `↑` / `↓` 切换父/子元素、`Enter` 或点击打开标注卡（紧凑折叠分组、Selector / XPath / 尺寸位置、语义与文本、`data-*`、页面信息，不提供截图）。点击「加入输入框」把组件胶囊加入输入框并继续留在拾取状态，可连续选多个组件；一旦已选 ≥1 个元素，顶部右侧按钮同样变为绿色「确定选中」，点击它（或按 `Esc` 后由对话面板继续编辑）会关闭放大弹窗、展开 AI 面板并展示所有已加胶囊。两个入口加的卡片胶囊与组件胶囊可以混合放在同一条消息里一起发送。
- 两个模式的 `Esc` 都只退出拾取器本身，不会误关 AI 面板、放大弹窗或看板全屏。
- 用户点击发送时，才把每个胶囊对应的上下文（卡片模式为卡片名称 + `placementId` + 位置；组件模式为完整选择器/XPath/类名/批注等）与输入框文字一起组装成一条消息发送；切换会话或看板时自动清空未发送的胶囊。

## Bridge SDK 与卡片开发契约

沙箱内全局预置 `window.WmWidget` 与本地 `window.echarts`。单文件卡片在 `<head>` 中通过 `<script type="application/json" data-wm-manifest>` 声明契约，实例创建后只把其中的 `defaultParams` / `defaultBindings` / `defaultLayout` 作为初始默认值。

### `window.WmWidget` API

| API | 说明 |
| --- | --- |
| `WmWidget.onData(cb)` | 订阅数据/参数上下文更新，`cb(ctx)` 收到 `{ params, data, theme, size, meta }`；`meta` 含 `portErrors`、`isFetching`、`boundPorts`。尺寸连续变化期间不逐帧触发，停止缩放约 150ms 后尾随触发一次 |
| `WmWidget.onResize(cb)` | 订阅尺寸变化回调 `cb(size, ctx)`（注册时立即回调一次，数据更新不触发）。尺寸变化期间还会自动对页面内已创建的 ECharts 实例调用原生 `resize()` |
| `WmWidget.setParam(key, value)` | 修改本卡参数：本地立即生效并触发 `onData`，同时通知宿主持久化到本卡 `params` |
| `WmWidget.retryData()` | 请求宿主穿透缓存重新拉取本卡全部查询端口数据 |
| `WmWidget.query(querySpec)` | 返回 Promise，经宿主代查数据（密钥留在后端，沙箱内不直接发起网络请求）。与端口数据共享同一查询缓存并自动合并并发相同请求；默认 `staleTime` 为 0（只合并在途并发），卡片可通过 `cacheTtlSec` 指定缓存秒数、`forceRefresh: true` 强制拉最新 |
| `WmWidget.emit(event, payload)` | 向宿主发送事件，可按 `manifest.eventRules` 更新页面上下文 |
| `WmWidget.onCleanup(fn)` | 注册清理函数（用于清理定时器、ECharts 实例等），卡片重挂载时自动调用 |
| `WmWidget.reportError(message, stack)` | 主动上报脚本运行错误到宿主 |

`ctx.data[port]` 是 `DataEnvelope` 信封对象（如表格 `shape === "table"` 的数据行在 `ctx.data[port].rows`，`object` 形状业务数据在 `.value`），不是裸数组。

### Manifest 最小示例

```html
<script type="application/json" data-wm-manifest>
{
  "inputs": {
    "bars": { "label": "日K序列", "shape": "table", "requiredFields": ["date", "close"] }
  },
  "paramsSchema": {
    "symbol": { "type": "string", "label": "标的代码", "default": "600519" }
  },
  "defaultParams": { "symbol": "600519" },
  "defaultBindings": {
    "bars": {
      "type": "query",
      "refreshIntervalSec": 60,
      "query": {
        "sourceType": "wmshare",
        "mode": "api",
        "operation": "kline.bars",
        "args": { "symbol": { "$param": "symbol" }, "n": 150 }
      }
    }
  },
  "defaultLayout": { "w": 12, "h": 12, "minW": 4, "minH": 6 }
}
</script>
```

卡片 HTML 编写要点：所有 JS/CSS 内联（禁止外部 CDN `<script src>`）；严禁卡片内 `fetch`/`XMLHttpRequest`（沙箱 CSP `connect-src 'none'` 会直接拦截）；每次重绘图表时正确管理 ECharts 实例与容器尺寸；卡片内不出现任何 mock/演示假数据。

## 目录结构

```text
.
├── .env.example                 # 环境变量模板（真实 .env 不入库）
├── package.json                 # 根脚本：dev / build / test / test:e2e
├── scripts/
│   ├── dev.mjs                  # 一键同时启动后端与前端（退出清理整棵进程树）
│   ├── sync-vendor.mjs          # 同步本地 ECharts 到沙箱 vendor 目录
│   └── verify-all.mjs           # 日常验收脚本（pytest + Vitest + build）
├── agent-runtime/
│   ├── package.json             # 锁定 Pi 运行时版本
│   ├── system-prompt.md         # 智能体系统提示词（数据、沙箱、零 Mock 与视觉规范）
│   └── extensions/
│       └── wmcanvas-tools.ts    # Pi 自定义工具扩展（回调本机后端接口）
├── backend/
│   ├── requirements.txt
│   ├── pyproject.toml           # pytest 配置
│   ├── scripts/smoke_wmshare.py  # 真实凭证轻量取数脚本
│   ├── app/
│   │   ├── agent/               # Pi 运行时定位与 RPC 会话管理
│   │   ├── api/                 # pages / cards / templates / datasources / settings / agent 路由
│   │   ├── db/                  # SQLAlchemy 模型（placements.card_id UNIQUE）
│   │   ├── schemas/             # Pydantic 契约
│   │   ├── services/            # 页面/卡片/布局/数据源/缓存/设置/种子服务
│   │   ├── presets/             # 7 个内置单文件 HTML 预置模板
│   │   └── static/sandbox/      # runner.html、bridge-sdk.js、沙箱静态服务
│   └── tests/                   # pytest 测试（含 fake_pi.mjs 模拟子进程夹具）
└── frontend/
    ├── package.json             # 前端依赖与脚本
    ├── vite.config.ts           # Vite 配置（开发端口 5188，/api 代理到 8000）
    ├── playwright.config.ts     # 手动冒烟测试配置
    ├── e2e/smoke.spec.ts        # 唯一的手动冒烟用例（无鼠标键盘模拟）
    └── src/
        ├── agent/               # AI 对话面板与流式会话 Hook
        ├── cards/               # CardRenderer（沙箱宿主）、菜单按钮、放大弹窗
        ├── components/          # 弹窗、抽屉、菜单、Toast、ErrorBoundary
        ├── context/             # 全局 UI 状态（设置弹窗、看板全屏）
        ├── datasources/         # HTTP / 静态数据源配置界面
        ├── editor/              # 模板库页面与添加卡片抽屉
        ├── grid/                # GridCanvas 网格画布
        ├── pages/               # BoardPage、页面新建与设置弹窗
        └── settings/            # 设置弹窗（AI 供应商、wmshare 数据源、HTTP 源）
```

## 开发与测试

日常验收（纯内存临时数据库与 jsdom，不启动浏览器、不调用外部行情接口、无鼠标键盘模拟）：

```bash
pnpm test                                              # 一键验收：pytest + Vitest + tsc/vite 构建
python -m pytest backend/tests -q                      # 仅后端单测（需已激活虚拟环境）
pnpm --dir frontend test                               # 仅前端 Vitest 单测
pnpm build                                             # 前端类型检查与生产构建
```

手动按需验证（不属于日常验收）：

```bash
pnpm test:e2e                                          # 唯一 1 个浏览器冒烟用例（需 8000 与 8010 均健康运行）
python backend/scripts/smoke_wmshare.py                 # 使用真实凭证做轻量取数连通性检查
```

AI 会话管理器的单元测试使用 `backend/tests/fixtures/fake_pi.mjs` 作为模拟 RPC 子进程，不消耗真实模型 token。

### 依赖锁定、CI 与数据库迁移约定

- **Python 依赖锁定**：人工维护 `backend/requirements.in` 中的直接依赖版本范围与 `wmshare` 锁定 commit；修改后用 `uv` 重新生成全平台通用锁文件并提交（Windows/macOS/Linux 通用，自动处理平台标记）：
  `uv pip compile --universal backend/requirements.in -o backend/requirements.txt`
- **GitHub Actions CI**：`.github/workflows/ci.yml` 在 push 到 `main` 和所有 PR 上自动在 `ubuntu-latest` 与 `windows-latest` 双系统运行 `pytest`、Vitest 与 `pnpm build`（含 `tsc` 类型检查）。
- **数据库 Schema 迁移与备份**：后端启动 `init_db()` 会执行 `backend/app/db/migrations.py` 中的版本化迁移（基于 SQLite `PRAGMA user_version`）。
  - 补新表、补可空列等基线对齐由迁移器自动处理；改列、删列或数据清洗等复杂变更，在 `MIGRATIONS` 列表末尾追加一项 `(版本号, "说明", 迁移函数)`，函数内写显式 SQL。
  - 老库迁移前会自动通过 SQLite 在线备份 API 备份到 `data/backups/`（含 WAL 未合并数据，自动 `quick_check` 校验完整性，保留最近 10 份）；每个版本迁移在显式事务 `BEGIN IMMEDIATE` 中执行，失败整体回滚。

## 数据安全与本地文件说明

- `.env`、`data/`（SQLite 数据库、日志、Pi 会话文件）、`node_modules/`、构建产物与沙箱 vendor 目录均已在 `.gitignore` 中排除，不会被提交到仓库。
- 浏览器与沙箱 iframe 永远拿不到 `wmshare` API Key 明文；设置接口只返回掩码后的凭证预览。
- 首次启动时后端会自动初始化 SQLite 表结构、默认 `APP_SECRET_KEY` 与内置模板种子数据；如果希望清空个人看板数据重来，停止后端后删除本地 `data/app.db` 再启动即可重新播种。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。

## 技术支持与交流

欢迎加入 **QQ 群 `1127142074`**（搜索「wmshare开源交流群」）交流产品使用、数据接口与反馈问题。

<img src="docs/images/qq_group_qr.png" alt="wmshare开源交流群 QQ 群二维码（群号 1127142074，扫一扫加入）" width="200" />

### 赞助与技术支持

如需付费技术支持，可参考以下方式：

| 技术支持方式 | 赞助(元) |
| --- | --- |
| 加 QQ 群：1127142074 | 100/次 |
| 长期技术支持（不限次数，新功能优先体验等） | 5000 |

> 数据仅供研究参考，不构成投资建议。
