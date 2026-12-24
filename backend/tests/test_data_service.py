import asyncio
import threading
import time

import pytest

from app.schemas.domain import DataQueryRequest, QuerySpec
from app.services import data_service


def test_singleflight_cache_and_transform_pipeline(monkeypatch):
    data_service.clear_data_cache()
    counter = {"n": 0}
    lock = threading.Lock()

    def fake_execute(operation, args, *, mode="api", market=None):
        with lock:
            counter["n"] += 1
        time.sleep(0.15)
        return ([{"symbol": args.get("symbol"), "close": 5, "extra": 99}], {"units": "test"})

    monkeypatch.setattr(data_service, "execute_wmshare", fake_execute)

    spec = QuerySpec(
        sourceType="wmshare",
        operation="kline.bars",
        args={"symbol": "600519"},
        transforms=[{"op": "derive", "field": "close2", "expr": "close * 2"}],
    )

    async def run_concurrent():
        reqs = [DataQueryRequest(query=spec) for _ in range(12)]
        return await asyncio.gather(*(data_service.execute_query(r) for r in reqs))

    results = asyncio.run(run_concurrent())
    assert counter["n"] == 1, "并发相同查询必须合并为一次上游调用（SingleFlight）"
    assert all(r["rows"][0]["close2"] == 10 and r["rows"][0]["extra"] == 99 for r in results)

    # 缓存命中
    cached = asyncio.run(data_service.execute_query(DataQueryRequest(query=spec)))
    assert cached["meta"]["cached"] is True
    assert counter["n"] == 1

    # forceRefresh 穿透缓存
    fresh = asyncio.run(data_service.execute_query(DataQueryRequest(query=spec, forceRefresh=True)))
    assert counter["n"] == 2
    assert fresh["meta"]["cached"] is False
    data_service.clear_data_cache()


def test_resolve_refs_context_and_param():
    resolved = data_service.resolve_refs(
        {"symbol": {"$param": "symbol"}, "key": {"$context": "indexKey"}, "nested": [{"$param": "days"}]},
        {"symbol": "00700", "days": 30},
        {"indexKey": "index.hs300"},
    )
    assert resolved == {"symbol": "00700", "key": "index.hs300", "nested": [30]}
