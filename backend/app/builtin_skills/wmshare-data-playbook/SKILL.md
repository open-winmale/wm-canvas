---
name: wmshare-data-playbook
description: 为 WmCanvas 卡片检索、选择、验证 wmshare 真实数据接口并配置 defaultBindings 时使用。涵盖三步接口验证流程、api 与 catalog 模式差异、DataEnvelope 结构、A股/港股/美股/可转债/资金流常用接口与标的代码规范、单位口径判断及公共池额度报错处理。只要任务涉及给卡片接真实行情/财务/榜单数据就应激活。
---

# wmshare 数据接口选型与验证手册

## 1. 三步验证铁律（不可跳过）
1. `search_data_interfaces(keyword, mode)`：用中文或英文关键词搜候选接口，记录返回的 `operation`、`mode`（`api` 或 `catalog`）与 `requiredParams`。
2. `get_interface_contract(operation, mode)`：核对精确参数名、类型、必填项、默认值。**不要凭记忆猜参数名**（例如标的参数有的叫 `symbol` 有的叫 `code`/`ts_code`）。
3. `preview_data({ query: { sourceType: "wmshare", mode, operation, args } })`：写进卡片 `defaultBindings` 前**必须试取一次**，核对返回的 `shape`、`columns`（或 object 的 `value` 键名）、样本行字段名和单位，并把同样的 `mode`/`operation`/`args` 写进绑定（动态部分用 `{"$param":"..."}` 引用 `paramsSchema`）。

## 2. 两种 mode 的区别
- `mode: "api"`：封装好的友好接口（如 `kline.bars`），返回结构化程度高的 DataEnvelope，日常建卡优先用。
- `mode: "catalog"`：wmshare 目录函数直映射，参数与返回列名更贴近底层数据源，只有 `api` 模式没有所需数据时才用，且必须把 `mode: "catalog"` 写进绑定 `query`（宿主据此走对应适配层）。

## 3. DataEnvelope 与预览返回解读
- `preview_data` 返回 `shape`、`columns`、`meta`、`value`（object/scalar 时）和 `sample`/`rows` 样本（以工具实际返回字段为准，样本行已截取前几行）。
- `table` 数据行在信封 `.rows`；`object` 在 `.value`；`scalar` 在 `.value`；`series` 以实测返回为准。
- 单位与口径确认：读 `meta.units` 与样本数值量级。涨跌幅在 `-1~1` 间多为小数比率（需乘 100），广度涨跌占比接口可能是 `0~100` 的数——**看样本判断，不要盲乘**。

## 4. 常用接口与代码格式经验（仍需用 contract 核对参数）
- 日 K 线：统一用友好接口 `kline.bars`（支持 `symbol`、`n`、`freq` 等，以 contract 为准）；不要用 `index.bars` 拉日 K（它面向周/月 K）。
- 多标的实时快照：`kline.snapshot` 支持数组 `symbol`（宿主适配层已自动跨市场拆批合并），适合做行情雷达表。
- 指数代码：上证指数 `sh000001`、深证成指 `sz399001`、恒生指数 `hsi`（**不要写 `HKHSI`**）。
- 个股代码：A股 `600519`/`300750`/`688981`（纯数字 6 位）；港股 `00700`/`09988`（5 位数字）；美股 `NVDA`/`AAPL`/`NVDA.O`（优先用纯 ticker 如 `NVDA`，以 contract 说明为准）。
- 可转债/资金流/财务/行业板块/宏观：先用 `search_data_interfaces` 按业务词检索（如「转债」「双低」「主力资金」「股息率」「申万」「CPI」），再按三步流程验证。
- 标的切换：卡片内提供常用标的预设 Tab + 自选输入，参数放 `paramsSchema`（如 `symbol`），切换时调 `WmWidget.setParam('symbol', value)` 自动重查。

## 5. 报错分类与应对（不要盲改卡片）
- **参数/标的代码错误**：报错信息通常含参数校验或代码不存在提示 → 修正 `args` 或换代码格式后重新 `preview_data`。
- **接口不返回字段**：`preview_data` 的 `columns` 与预期不符 → 换接口或用卡片端已有真实列渲染，绝不伪造缺失列。
- **额度 / 公共池异常**（最高警惕）：当错误 `code` 属于 `public_pool_quota_exhausted`、`public_pool_rate_limited`、`public_pool_blocked`、`public_pool_unavailable`、`public_pool_denied`、`quota_exhausted`，或工具错误附带 `[给助手的行动指引]` 时：
  - 这是 wmshare 数据源额度或访问限制，**不是卡片代码或参数问题**；
  - **禁止**换接口反复重试，**禁止**改成假数据或静态数据绕过；
  - 明确告知用户当前额度情况，给出免费申请链接 `https://open.winmale.com/sdk-api`，指引用户在网页右上角「设置 → Wmshare 数据源 (Python SDK)」填入 `Client ID` 与 `API Key` 保存（保存后卡片自动恢复拉取）。
- **空数据（0 行）但接口正常**：如非交易日、筛选条件过严 → 如实显示「暂无数据」并提供放宽筛选/刷新入口，不要编数据填充。
