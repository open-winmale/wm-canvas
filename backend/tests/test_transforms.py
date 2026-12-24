import pytest

from app.services.transforms import apply_transforms, build_envelope, safe_eval_expr


def test_transform_pipeline_and_full_data_passthrough():
    rows = [
        {"date": "2026-12-20", "close": 10, "open": 9, "name": "甲"},
        {"date": "2026-12-21", "close": 20, "open": 18, "name": "乙"},
        {"date": "2026-12-22", "close": 30, "open": 28, "name": "丙"},
    ]
    env = build_envelope(rows, "table", {"sourceType": "test"}, [
        {"op": "derive", "field": "pct", "expr": "(close - open) / open"},
        {"op": "sort", "by": "close", "order": "desc"},
        {"op": "limit", "count": 2, "from": "start"},
        {"op": "rename", "map": {"close": "price"}},
        {"op": "select", "fields": ["date", "price", "pct"]},
    ])
    assert env["shape"] == "table"
    assert len(env["rows"]) == 2
    assert env["rows"][0]["price"] == 30
    assert round(env["rows"][0]["pct"], 4) == round(2 / 28, 4)
    assert "open" not in env["rows"][0]


def test_aggregate_extract_series_and_object_envelopes():
    rows = [{"v": 2}, {"v": 4}, {"v": 6}]
    val, shape = apply_transforms(rows, "table", [{"op": "aggregate", "agg": "avg", "field": "v"}])
    assert val == 4 and shape == "scalar"

    env_obj = build_envelope({"a": 1, "b": 2}, "object", {})
    assert env_obj["value"] == {"a": 1, "b": 2}
    assert env_obj["rows"] == [{"a": 1, "b": 2}]

    s_val, s_shape = apply_transforms(rows, "table", [{"op": "toSeries", "xField": "v", "yFields": ["v"]}])
    assert s_shape == "series"
    assert s_val == {"x": [2, 4, 6], "values": {"v": [2, 4, 6]}}


def test_safe_expr_blocks_dangerous_constructs():
    assert safe_eval_expr("a * 2 + (b - 1)", {"a": 3, "b": 5}) == 10
    for bad in ["__import__('os').system('echo hi')", "(1).__class__", "a.__dict__", "open('x')"]:
        with pytest.raises(ValueError):
            safe_eval_expr(bad, {"a": 1})
