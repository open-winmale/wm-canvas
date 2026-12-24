"""真实凭证只读连通性 Smoke（会发起少量轻量 wmshare SDK 请求）。"""

from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.datasources.wmshare_adapter import execute_wmshare, test_connection


def main() -> int:
    conn = test_connection()
    print("== 连接测试 ==")
    print(json.dumps({k: v for k, v in conn.items() if k != "sample"}, ensure_ascii=False, indent=2))
    if not conn.get("ok"):
        return 1

    checks = [
        ("kline.bars 贵州茅台", lambda: execute_wmshare("kline.bars", {"symbol": "600519", "n": 5})),
        ("kline.bars 腾讯控股", lambda: execute_wmshare("kline.bars", {"symbol": "00700", "n": 5})),
        ("kline.bars 恒生指数", lambda: execute_wmshare("kline.bars", {"symbol": "hsi", "n": 5})),
        ("kline.snapshot 多票批量", lambda: execute_wmshare("kline.snapshot", {"symbol": ["601398", "601857", "600519"]})),
        ("screener.index_breadth_summary", lambda: execute_wmshare("screener.index_breadth_summary", {})),
    ]
    all_ok = True
    for label, fn in checks:
        try:
            val, meta = fn()
            count = len(val) if isinstance(val, list) else (1 if isinstance(val, dict) else 0)
            print(f"[OK] {label}: shape_size={count}, dataAsOf={meta.get('dataAsOf')}, metaKeys={list(meta.keys())}")
        except Exception as exc:
            all_ok = False
            print(f"[FAIL] {label}: {exc}")

    return 0 if all_ok else 2


if __name__ == "__main__":
    raise SystemExit(main())
