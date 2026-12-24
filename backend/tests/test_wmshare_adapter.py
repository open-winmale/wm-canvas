from types import SimpleNamespace

from app.services.datasources import wmshare_adapter as ad


def test_magnitude_guard_fallback_retries_without_magnitude_cap(monkeypatch):
    calls = []

    class FakeKline:
        def __init__(self, validate):
            self.validate = validate

        def bars(self, **kw):
            calls.append(self.validate)
            if self.validate:
                raise RuntimeError("kline.query_bars: 字段 amount=128406000000 超出声明范围 [0, 100000000000.0]（量级守护）")
            return [{"date": "2026-12-22", "close": 134.93, "amount": 27999173122}]

    def fake_get_client(market=None, overrides=None, *, validate=True):
        return SimpleNamespace(kline=FakeKline(validate))

    monkeypatch.setattr(ad, "get_client", fake_get_client)
    val, meta = ad.execute_wmshare("kline.bars", {"symbol": "NVDA", "n": 150})
    assert calls == [True, False]
    assert val[0]["close"] == 134.93
    assert meta["guardsOff"] is True
    assert meta.get("warning")


def test_cross_market_symbol_list_auto_splits_and_preserves_order(monkeypatch):
    seen = []

    class FakeKline:
        def __init__(self, market):
            self.market = market

        def snapshot(self, symbol):
            syms = list(symbol)
            seen.append((self.market, syms))
            return SimpleNamespace(
                results={s: {"symbol": s, "name": f"{self.market}-{s}", "close": 10.0} for s in syms},
                errors={}, requested=len(syms), truncated=False, ec_cost=1,
            )

    monkeypatch.setattr(ad, "get_client", lambda market=None, overrides=None, *, validate=True: SimpleNamespace(kline=FakeKline(market)))

    req = ["NVDA", "00700", "600519", "AAPL"]
    val, meta = ad.execute_wmshare("kline.snapshot", {"symbol": req})
    assert sorted(seen) == [("cn", ["600519"]), ("hk", ["00700"]), ("us", ["NVDA", "AAPL"])]
    assert [r["symbol"] for r in val] == req, "合并结果应保持调用方传入的标的顺序"
    assert meta["autoSplitMarkets"] == ["cn", "hk", "us"]


def test_non_symbol_list_argument_is_not_treated_as_tickers(monkeypatch):
    seen = []

    def fake_get_client(market=None, overrides=None, *, validate=True):
        class Obj:
            def call(self, op, **kw):
                seen.append(kw)
                return [{"close": 1, "open": 2}]
        return Obj()

    monkeypatch.setattr(ad, "get_client", fake_get_client)
    val, _ = ad.execute_wmshare("kline.query_bars", {"fields": ["close", "open"]}, mode="catalog")
    assert len(seen) == 1 and seen[0]["fields"] == ["close", "open"]
