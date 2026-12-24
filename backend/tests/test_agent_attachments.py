from __future__ import annotations

import asyncio
import base64
import json
import shutil
import uuid
from io import BytesIO
from pathlib import Path

import pytest
from sqlalchemy import select

from app.agent.session_manager import PiSessionManager, get_session_manager, set_session_manager
from app.db.models import AgentProvider, AppMeta, Page
from app.services import agent_config


@pytest.fixture()
def att_env(tmp_path, monkeypatch, client):
    c, TestingSession = client
    node = shutil.which("node")
    fake_pi = Path(__file__).resolve().parent / "fixtures" / "fake_pi.mjs"
    trace_file = tmp_path / "trace.jsonl"
    att_dir = tmp_path / "att"

    monkeypatch.setenv("WMCANVAS_ATTACHMENT_DIR", str(att_dir))
    monkeypatch.setenv("WMCANVAS_PI_CMD", json.dumps([node, str(fake_pi)]))
    monkeypatch.setenv("WMCANVAS_PI_AGENT_DIR", str(tmp_path / "pi-agent"))
    monkeypatch.setenv("WMCANVAS_PI_SESSION_DIR", str(tmp_path / "sessions"))
    monkeypatch.setenv("FAKE_PI_TRACE", str(trace_file))

    mgr = PiSessionManager(db_session_factory=TestingSession)
    set_session_manager(mgr)

    db = TestingSession()
    db.add(Page(id="page-att-test", name="附件测试页"))
    db.commit()
    db.close()

    def read_trace():
        if not trace_file.exists():
            return []
        return [json.loads(l) for l in trace_file.read_text(encoding="utf-8").splitlines() if l.strip()]

    yield c, TestingSession, "page-att-test", att_dir, Path(tmp_path / "pi-agent"), read_trace
    set_session_manager(None)


def _png_bytes() -> bytes:
    return b"\x89PNG\r\n\x1a\n" + b"\x00" * 120


def _make_pdf(text: str) -> bytes:
    stream_data = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1") if text else b""
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(stream_data)} >>\nstream\n".encode("ascii") + stream_data + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for idx, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out.extend(f"{idx} 0 obj\n".encode("ascii"))
        out.extend(body)
        out.extend(b"\nendobj\n")
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
    return bytes(out)


def _upload(c, name: str, raw: bytes, mime: str = "application/octet-stream"):
    return c.post("/api/agent/attachments", files={"file": (name, raw, mime)})


def _create_provider_with_vision(c, vision_first: bool = True):
    models = [
        {"id": "vision-model", "image": True},
        {"id": "text-model"},
    ]
    if not vision_first:
        models = [models[1], models[0]]
    r = c.post(
        "/api/settings/agent/providers",
        json={"name": "多模态测试商", "baseUrl": "http://127.0.0.1:59998/v1", "apiKey": "sk-att-test-key", "models": models, "activate": True},
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_model_image_flag_and_models_json_input(att_env):
    c, _, _, _, pi_dir, _ = att_env
    p = _create_provider_with_vision(c, vision_first=True)
    slug = p["slug"]
    assert p["models"][0]["image"] is True
    assert p["models"][1]["image"] is False

    models_json = json.loads((pi_dir / "models.json").read_text(encoding="utf-8"))
    entries = models_json["providers"][slug]["models"]
    by_id = {m["id"]: m for m in entries}
    assert by_id["vision-model"]["input"] == ["text", "image"]
    assert by_id["text-model"]["input"] == ["text"]

    r = c.patch(
        f"/api/settings/agent/providers/{p['id']}",
        json={"models": [{"id": "vision-model", "image": True}, {"id": "text-model", "image": True}]},
    )
    assert r.status_code == 200, r.text
    updated = json.loads((pi_dir / "models.json").read_text(encoding="utf-8"))
    for m in updated["providers"][slug]["models"]:
        assert m["input"] == ["text", "image"]

    s = c.get("/api/settings/agent").json()
    found = next(pr for pr in s["providers"] if pr["id"] == p["id"])
    assert found["models"][0]["image"] is True


def test_image_magic_limits_and_schema(att_env):
    c, *_ = att_env
    r = _upload(c, "ok.png", _png_bytes(), "image/png")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["kind"] == "image" and body["mimeType"] == "image/png"

    jpg = _upload(c, "a.jpg", b"\xff\xd8\xff\xe0" + b"\x00" * 80, "image/jpeg")
    assert jpg.status_code == 200 and jpg.json()["mimeType"] == "image/jpeg"

    webp = _upload(c, "a.webp", b"RIFF" + (80).to_bytes(4, "little") + b"WEBP" + b"\x00" * 40, "image/webp")
    assert webp.status_code == 200 and webp.json()["mimeType"] == "image/webp"

    fake_png = _upload(c, "evil.png", b"MZ" + b"\x00" * 100, "image/png")
    assert fake_png.status_code == 400
    assert fake_png.json()["detail"]["code"] == "invalid_image_magic"

    xls = _upload(c, "old.xls", b"\xd0\xcf\x11\xe0" + b"\x00" * 60)
    assert xls.status_code == 400 and "xlsx" in xls.json()["detail"]["message"]

    exe = _upload(c, "run.exe", b"MZ" + b"\x00" * 50)
    assert exe.status_code == 400

    big = _upload(c, "big.txt", b"a" * (10 * 1024 * 1024 + 1), "text/plain")
    assert big.status_code == 413

    assert c.post("/api/agent/sessions/nonexistent/messages", json={"message": " ", "attachmentIds": []}).status_code == 422
    assert c.post("/api/agent/sessions/nonexistent/messages", json={"message": "", "attachmentIds": [str(i) for i in range(9)]}).status_code == 422


def test_text_csv_excel_pdf_extraction_and_slices(att_env):
    c, *_ = att_env

    gb_csv = "名称,涨跌幅\r\n贵州茅台,1.2%\r\n宁德时代,-0.5%\r\n".encode("gb18030")
    r1 = _upload(c, "行情.csv", gb_csv)
    assert r1.status_code == 200, r1.text
    t1 = c.get(f"/api/agent/attachments/{r1.json()['id']}/text").json()
    assert "贵州茅台" in t1["content"] and "宁德时代" in t1["content"]
    assert t1["nextOffset"] is None

    big_txt = ("abcdefghij" * 100).encode("utf-8")
    r2 = _upload(c, "long.txt", big_txt)
    tid = r2.json()["id"]
    t_small = c.get(f"/api/agent/attachments/{tid}/text", params={"offset": 10, "limit": 5}).json()
    assert t_small["limit"] == 200 and len(t_small["content"]) == 200 and t_small["nextOffset"] == 210
    t_cap = c.get(f"/api/agent/attachments/{tid}/text", params={"limit": 999999}).json()
    assert t_cap["limit"] == 20000
    t_end = c.get(f"/api/agent/attachments/{tid}/text", params={"offset": 99999}).json()
    assert t_end["content"] == "" and t_end["nextOffset"] is None

    from openpyxl import Workbook

    wb = Workbook()
    ws1 = wb.active
    ws1.title = "持仓"
    ws1.append(["标的", "数量"])
    ws1.append(["贵州茅台", 100])
    ws2 = wb.create_sheet("汇总")
    ws2.append(["总市值", 180000])
    buf = BytesIO()
    wb.save(buf)
    rx = _upload(c, "持仓.xlsx", buf.getvalue())
    assert rx.status_code == 200, rx.text
    assert "2 个 Sheet" in rx.json()["summaryInfo"]
    tx = c.get(f"/api/agent/attachments/{rx.json()['id']}/text").json()
    assert "贵州茅台" in tx["content"] and "Sheet: 汇总" in tx["content"]

    rp = _upload(c, "report.pdf", _make_pdf("Hello PDF"), "application/pdf")
    assert rp.status_code == 200, rp.text
    assert "1 页" in rp.json()["summaryInfo"]
    tp = c.get(f"/api/agent/attachments/{rp.json()['id']}/text").json()
    assert "Hello PDF" in tp["content"]

    rb = _upload(c, "scan.pdf", _make_pdf(""), "application/pdf")
    assert rb.status_code == 200, rb.text
    tb = c.get(f"/api/agent/attachments/{rb.json()['id']}/text").json()
    assert "扫描件" in tb["content"] and "截图" in tb["content"]

    img_id = _upload(c, "img.png", _png_bytes(), "image/png").json()["id"]
    assert c.get(f"/api/agent/attachments/{img_id}/text").status_code == 400
    g = c.get(f"/api/agent/attachments/{img_id}")
    assert g.status_code == 200 and g.headers["content-type"].startswith("image/png")
    assert "attachment" not in (g.headers.get("content-disposition") or "").lower()
    assert c.get(f"/api/agent/attachments/{uuid.uuid4().hex}").status_code == 404


def test_send_message_rpc_images_and_files_single_loop(att_env):
    c, TestingSession, page_id, _, _, read_trace = att_env
    _create_provider_with_vision(c, vision_first=False)  # 激活默认在 models[0] 即 text-model

    img_raw = _png_bytes()
    img_id = _upload(c, "chart.png", img_raw, "image/png").json()["id"]
    csv_id = _upload(c, "hold.csv", "名称,数量\r\n贵州茅台,100\r\n".encode("gb18030")).json()["id"]

    async def scenario():
        mgr = get_session_manager()
        try:
            s = mgr.create_session(page_id)
            await s.start_initial()
            with pytest.raises(ValueError, match="未开启图片输入"):
                await s.send_message("看图", [img_id])

            db = TestingSession()
            meta = db.get(AppMeta, "agent_active_model")
            meta.value = "vision-model"
            db.commit()
            db.close()
            await agent_config.notify_config_changed()

            mode1 = await s.send_message("请结合截图和表格看持仓", [img_id, csv_id])
            assert mode1 in ("started", "steer")
            await s.send_message("", [csv_id])
            await asyncio.sleep(0.2)

            prompt_cmds = [t for t in read_trace() if t.get("event") == "cmd" and t.get("type") == "prompt"]
            with_imgs = [t for t in prompt_cmds if t.get("imagesCount")]
            assert with_imgs, "fake_pi 未收到带 images 的 prompt 命令"
            cmd = with_imgs[-1]
            assert cmd["imagesCount"] == 1
            assert cmd["images"][0]["mimeType"] == "image/png"
            assert base64.b64decode(cmd["images"][0]["data"]) == img_raw
            assert '<attachment id="' in cmd["message"] and "贵州茅台" in cmd["message"]

            csv_only_cmds = [t for t in prompt_cmds if "请查看并分析我上传的附件" in (t.get("message") or "")]
            assert csv_only_cmds

            user_items = [it for it in s.items if it.get("role") == "user" and it.get("attachments")]
            assert len(user_items) >= 2
            last_u = user_items[0]
            assert len(last_u["attachments"]) == 2
            assert last_u["text"] == "请结合截图和表格看持仓"
            ser = json.dumps(last_u["attachments"])
            assert base64.b64encode(img_raw).decode() not in ser
            assert "data" not in ser
            assert len(ser) < 4000
        finally:
            await mgr.close_all()

    asyncio.run(scenario())


def test_http_message_endpoint_forwards_attachment_ids_and_maps_400(att_env, monkeypatch):
    c, TestingSession, page_id, *_ = att_env
    _create_provider_with_vision(c, vision_first=True)
    mgr = get_session_manager()
    s = mgr.create_session(page_id)  # 不启动子进程，替换 send_message 验证 HTTP 参数转发与错误映射
    captured = []

    async def fake_send(text, attachment_ids=None):
        captured.append((text, attachment_ids))
        if text == "BAD":
            raise ValueError("当前模型未开启图片输入能力")
        return "started"

    monkeypatch.setattr(s, "send_message", fake_send)
    try:
        r_ok = c.post(f"/api/agent/sessions/{s.id}/messages", json={"message": "分析", "attachmentIds": ["a1", "a2"]})
        assert r_ok.status_code == 200, r_ok.text
        assert captured[-1] == ("分析", ["a1", "a2"])

        r_400 = c.post(f"/api/agent/sessions/{s.id}/messages", json={"message": "BAD", "attachmentIds": ["a1"]})
        assert r_400.status_code == 400
        assert "未开启图片输入" in r_400.json()["detail"]["message"]
    finally:
        mgr.sessions.pop(s.id, None)
