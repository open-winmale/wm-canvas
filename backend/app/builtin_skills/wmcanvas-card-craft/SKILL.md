---
name: wmcanvas-card-craft
description: 编写或修复 WmCanvas 沙箱卡片单文件 HTML 时使用。涵盖 data-wm-manifest 声明、WmWidget Bridge 数据/参数/重试 API、CSP 禁外部脚本与禁 fetch 约束、ECharts 实例复用与 resize、零 mock 状态面板（报错/未绑定/加载中/空数据）以及深色视觉规范。遇到卡片白屏、数据不刷新、运行时 JS 报错（如 date.getTime is not a function）也应激活。
---

# WmCanvas 卡片 HTML 工艺规范

## 1. 沙箱硬约束（违反必白屏或无法取数）
- 卡片运行在 `http://127.0.0.1:8010` 沙箱 iframe，CSP 为 `script-src 'self' 'unsafe-inline'` 与 `connect-src 'none'`。
- **禁止引用任何外部 `<script src="http(s)://...">` CDN 脚本**；所有 JS/CSS 内联在单个 HTML 文件中。沙箱已预载 `window.echarts`（使用前先判断 `window.echarts` 是否存在，不存在则退回内联 SVG/Canvas 自绘）。
- **禁止在卡片内调用 `fetch()`、`XMLHttpRequest` 或 WebSocket 访问接口**（`validateHtml` 静态检查会直接拦截 `fetch(`）。所有数据通过 manifest 的 `inputs` + `defaultBindings` 声明，由宿主拉取后经 `window.WmWidget` 推入。
- 卡片上的按钮、输入框、Tab 等可交互元素加 `data-no-drag="true"`，点击事件中调用 `e.stopPropagation()`，防止触发画布拖拽。
- JS 时间类型统一：`Date.now()` 是 number 毫秒时间戳，`new Date()` 才是 `Date` 实例；调 `.getTime()` 前必须确认是 `Date`，或函数入口统一归一化 `const ms = v instanceof Date ? v.getTime() : Number(v)`。

## 2. Manifest 格式（放在 `<head>`，严格合法 JSON，无注释无尾逗号）
```html
<script type="application/json" data-wm-manifest>
{
  "inputs": {
    "bars": { "label": "K线序列", "shape": "table", "requiredFields": ["date", "open", "high", "low", "close", "volume"] }
  },
  "paramsSchema": {
    "symbol": { "type": "string", "label": "标的代码", "default": "600519" },
    "n": { "type": "number", "label": "天数", "default": 150 }
  },
  "defaultParams": { "symbol": "600519", "n": 150 },
  "defaultBindings": {
    "bars": {
      "type": "query",
      "refreshIntervalSec": 60,
      "query": {
        "sourceType": "wmshare",
        "mode": "api",
        "operation": "kline.bars",
        "args": { "symbol": { "$param": "symbol" }, "n": { "$param": "n" } }
      }
    }
  },
  "defaultLayout": { "w": 12, "h": 15, "minW": 5, "minH": 8 }
}
</script>
```
- 参数占位符是对象 `{"$param": "参数名"}`，不是字符串 `"$symbol"`。
- `mode` 必须与接口契约一致（友好接口 `"api"`，目录函数 `"catalog"`）。

## 3. `window.WmWidget` Bridge API（真实可用，勿编造其他方法）
- `WmWidget.onData(cb)`：订阅数据与上下文更新。`cb(ctx)` 的 `ctx` 结构：
  - `ctx.params`：当前生效参数对象。
  - `ctx.data`：按端口名组织的 **DataEnvelope**（不是裸数组！）：
    - `shape === "table"`：行在 `ctx.data[port].rows`（数组），列定义在 `.columns`（`[{key,label,type,unit}]`）。
    - `shape === "object"`：业务字段在 `ctx.data[port].value`（若为 null 可回退 `rows?.[0]`）。
    - `shape === "scalar"`：单值在 `.value`。
    - `shape === "series"`：看 `preview_data` 实测在 `.series` 还是 `.rows`。
  - `ctx.meta`：
    - `portErrors`：`{ [port]: { message, hint } }` 端口取数失败详情；
    - `isFetching`：布尔，是否正在拉取；
    - `boundPorts`：已绑定端口名数组（检查你的端口 key 是否与 `inputs` 完全一致）。
  - `ctx.size`：`{ width, height }` iframe 像素尺寸。尺寸变化也会触发 `onData`，ECharts 实例在回调里已存在时只 `setOption(...)` 并 `chart.resize()`，**绝不重复 `echarts.init`**。
- `WmWidget.setParam(name, value)`：修改本卡自身参数并持久化、自动触发绑定重查。Tab 切换标的/周期必须用它（不要只改本地变量不调它）。
- `WmWidget.retryData()`：穿透缓存强制重拉本卡所有绑定数据，绑到「重新获取/刷新」按钮。
- `WmWidget.query(querySpec)`：返回 Promise 的按需查询（60s 超时 reject `Error('查询超时')`）。适合搜索框输入代码后按需拉取标的详情等场景（`querySpec` 形如 `{sourceType:'wmshare', mode:'api', operation:'...', args:{...}}`），返回 DataEnvelope。常规列表仍优先用 `defaultBindings`。
- `WmWidget.onResize(cb)`：仅尺寸变化时触发 `cb(size, ctx)`（Bridge 已自动处理缩放停止后的尾随刷新，不要在回调里重建整表 DOM 或重新 init）。
- `WmWidget.onCleanup(fn)`：注册清理函数；`WmWidget.reportError(message, stack)`：主动上报运行时异常给宿主错误面板。

## 4. 零 Mock / 零假数据铁律（最高优先级）
- **绝对禁止**内置假行情数组、演示 K 线、随机数、`SAMPLE`/`MOCK` 数据，或在报错时画一条内置假曲线。
- 每张绑定数据的卡片必须在内容区中央自绘以下状态面板（容器不被底部截断，长报错允许换行/滚动）：
  1. **报错状态**（最先判断）：`ctx.meta.portErrors?.[port]` 存在时展示「数据获取异常」+ **完整不截断**的 `err.message` 与 `err.hint` + 「重新获取」按钮（点击调 `WmWidget.retryData()`），容器带 `data-testid="card-data-error"`。
  2. **未绑定状态**：`ctx.meta.boundPorts` 不含该端口且无数据时显示「尚未绑定数据接口」，容器 `data-testid="card-data-unbound"`。
  3. **加载中状态**：`ctx.meta.isFetching` 或首次数据未返回时显示「正在获取实时数据…」，容器 `data-testid="card-data-loading"`（首次加载未返回不能误报为错误）。
  4. **空数据状态**：接口已返回但 `rows` 为空数组（或 `value` 为 null/空对象）时显示「暂无数据（接口正常返回 0 条）」+ 刷新按钮，容器 `data-testid="card-data-empty"`。
  5. 只有确认拿到非空真实数据后才渲染图表/表格。
- 修改已有卡片前先 `get_card_source` 读取原 HTML，在原有基础上修复，保留可用功能与上述状态面板，不要无故推倒重写。

## 5. 深色视觉与单位规范
- 配色：背景 `#121212`~`#161616`，主文字 `#d8d8d8`，次文字 `#8a8a8a`，细分割线 `rgba(255,255,255,0.07)`；平台**红涨绿跌**（涨 `#e24b3b`，跌 `#2db572`）。
- 标题栏克制统一：左上角红色小方块 `<span style="color:#ef4438">■</span>` + 简短标题（约 11.5px、`#9c9c9c`、字距 `0.04em`）。不要 `XX //` 英文品牌前缀，不要在右上角放装饰红点。
- CSS 基础：`html, body { margin:0; width:100%; height:100%; overflow:hidden; background:#141414; }`，根容器 `width:100%; height:100%; box-sizing:border-box;`。
- 单位换算：`percent`/涨跌幅多为小数比率（`-0.046` 展示为 `-4.60%`，需 `*100`），但部分广度接口返回 `0~100` 值——**以 `preview_data` 样本值与 `meta.units` 实测判断**；金额通常为元（`>=1e8` 转亿、`>=1e4` 转万）；成交量股数注意万股/亿股口径标注。
