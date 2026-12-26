from __future__ import annotations

from app.services import web_fetch_service as svc
from app.services.datasources.base import DataQueryError

SAMPLE_HTML = """
<!DOCTYPE html>
<html><head><title>测试文档</title><style>body{color:red}</style><script>alert('xss')</script></head>
<body>
<nav><a href="/a">首页</a><a href="/b">文档中心</a></nav>
<main>
<h1>天气接口</h1>
<p>请求地址：https://api.example.com/weather</p>
<table>
  <thead><tr><th>参数名</th><th>类型</th><th>必填</th><th>说明</th></tr></thead>
  <tbody>
    <tr><td><code>city</code></td><td>string</td><td>否</td><td>城市名（与 adcode 二选一）</td></tr>
    <tr><td><code>forecast</code></td><td>boolean</td><td>否</td><td>是否包含预报，| 分隔测试</td></tr>
  </tbody>
</table>
<h2>返回示例</h2>
<pre><code>{
  "temp": 21,
  "city": "北京"
}</code></pre>
</main>
<footer>版权所有</footer>
</body></html>
"""


def test_html_to_markdown_keeps_tables_code_and_strips_noise():
    md, _ = svc.html_to_markdown(SAMPLE_HTML)
    assert "alert('xss')" not in md
    assert "color:red" not in md
    assert "版权所有" not in md
    assert "# 天气接口" in md
    assert "## 返回示例" in md
    assert "| 参数名 | 类型 | 必填 | 说明 |" in md
    assert "| city | string | 否 | 城市名（与 adcode 二选一） |" in md
    assert "城市名" in md and "预报" in md
    assert "```" in md and '"temp": 21' in md and '"city": "北京"' in md


def test_fetch_web_page_markdown_passthrough_and_pagination(monkeypatch):
    long_md = "# 文档\n\n" + ("参数说明段落内容。\n" * 2000)
    captured_headers = {}

    def fake_req(method, url, *, headers=None, **kwargs):
        captured_headers.update(headers or {})
        return 200, "text/markdown; charset=utf-8", long_md.encode("utf-8")

    monkeypatch.setattr(svc, "safe_http_request", fake_req)
    r1 = svc.fetch_web_page("https://docs.example.com/llms.txt", offset=0, max_chars=12000)
    assert r1["sourceFormat"] == "markdown"
    assert r1["httpStatus"] == 200 and r1["hasMore"] is True
    assert r1["nextOffset"] is not None and r1["nextOffset"] > 0
    assert "text/markdown" in captured_headers.get("Accept", "")

    r2 = svc.fetch_web_page("https://docs.example.com/llms.txt", offset=r1["nextOffset"], max_chars=12000)
    combined = r1["content"] + r2["content"]
    assert r1["totalChars"] == len(long_md)
    if r2["hasMore"]:
        r3 = svc.fetch_web_page("https://docs.example.com/llms.txt", offset=r2["nextOffset"], max_chars=12000)
        combined += r3["content"]
    assert combined == long_md  # 分页拼接完整无损


def test_fetch_web_page_html_endpoint_and_ssrf_block(client, monkeypatch):
    c, _ = client
    monkeypatch.setattr(svc, "safe_http_request", lambda m, u, **kw: (200, "text/html; charset=utf-8", SAMPLE_HTML.encode("utf-8")))
    r = c.post("/api/agent/web-fetch", json={"url": "https://docs.example.com/api"})
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["sourceFormat"] == "markdown_from_html"
    assert "| city |" in data["content"]
    assert "外部网页提取内容" in data["notice"]
    assert "不可信资料文本" in data["notice"]

    # 未 mock 情况下直接请求本机回环地址：真实 SSRF 防护必须拦截
    from app.services.datasources.ssrf_guard import safe_http_request as real_safe_http_request

    monkeypatch.setattr(svc, "safe_http_request", real_safe_http_request)
    r_ssrf = c.post("/api/agent/web-fetch", json={"url": "https://127.0.0.1:8000/api/health"})
    assert r_ssrf.status_code == 403, f"内网回环请求必须被 SSRF 防护拦截，实际 {r_ssrf.status_code}"
    assert r_ssrf.json()["detail"]["code"] == "ssrf_private_ip_blocked"


def test_preview_query_with_temp_url_gives_probe_hint(client):
    c, _ = client
    r = c.post("/api/data/query", json={
        "query": {"sourceType": "http", "url": "https://uapis.cn/api/v1/misc/weather?city=北京", "operation": "test", "args": {}}
    })
    assert r.status_code == 400
    detail = r.json()["detail"]
    assert detail["code"] == "source_id_required"
    assert "probe_http_sample" in (detail.get("hint") or "")
