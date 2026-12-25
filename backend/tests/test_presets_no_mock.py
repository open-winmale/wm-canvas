import json
import re
from pathlib import Path

import pytest

PRESETS = Path(__file__).resolve().parents[1] / "app" / "presets"
DATA_CARDS = [
    "k-station.html", "heat-wall.html", "index-tape.html",
    "market-temp.html", "dividend-lab.html",
    "cbond/cb-quote.html", "cbond/cb-event-radar.html", "cbond/cb-market-temp.html",
    "cbond/cb-breadth.html", "cbond/cb-terms.html", "cbond/cb-snapshot.html",
    "cbond/cb-opportunity.html",
    "hk-us/hk-radar.html", "hk-us/hk-main-kline.html", "hk-us/hk-south-hold.html",
    "hk-us/hk-hsi-value.html", "hk-us/hk-org-rating.html",
]


@pytest.mark.parametrize("fname", DATA_CARDS)
def test_data_cards_contain_no_mock_fallback_data(fname):
    txt = (PRESETS / fname).read_text(encoding="utf-8")
    for forbidden in ("DEMO", "FALLBACK", "SAMPLE", "isDemo", "演示数据", "假数据"):
        assert forbidden not in txt, f"{fname} 不应包含模拟数据标记: {forbidden}"
    # 卡片必须自带错误状态展示与重试通道
    assert "card-data-error" in txt
    assert "retryData()" in txt


@pytest.mark.parametrize("path", sorted(PRESETS.rglob("*.html")), ids=lambda p: str(p.relative_to(PRESETS)))
def test_all_presets_embed_valid_manifest(path):
    m = re.search(r'<script[^>]*data-wm-manifest[^>]*>([\s\S]*?)</script>', path.read_text(encoding="utf-8"))
    assert m is not None, f"{path.name} 缺少 data-wm-manifest"
    data = json.loads(m.group(1))
    assert isinstance(data, dict)
