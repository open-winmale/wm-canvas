from fastapi.testclient import TestClient

from app.static.sandbox.sandbox_app import create_sandbox_app


def test_sandbox_headers_block_network_and_restrict_embedding():
    app = create_sandbox_app()
    c = TestClient(app)
    r = c.get("/runner.html")
    assert r.status_code == 200
    csp = r.headers.get("content-security-policy", "")
    assert "connect-src 'none'" in csp
    assert "frame-ancestors" in csp
    assert "127.0.0.1:8010" not in csp.split("frame-ancestors", 1)[1].split(";")[0], "不允许沙箱源嵌套自身"

    sdk = c.get("/bridge-sdk.js")
    assert sdk.status_code == 200 and "WmWidget" in sdk.text
    vendor = c.get("/vendor/echarts.min.js")
    assert vendor.status_code == 200

    traversal = c.get("/../../../.env")
    assert traversal.status_code in (403, 404)
