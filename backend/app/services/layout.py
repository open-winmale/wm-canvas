from __future__ import annotations

from copy import deepcopy
from typing import Any


def overlaps(a: dict[str, Any], b: dict[str, Any]) -> bool:
    return not (
        a["x"] + a["w"] <= b["x"]
        or b["x"] + b["w"] <= a["x"]
        or a["y"] + a["h"] <= b["y"]
        or b["y"] + b["h"] <= a["y"]
    )


def compact_vertical(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """RGL-style vertical compaction; static items stay anchored."""
    ordered = sorted(items, key=lambda it: (it["y"], it["x"]))
    statics = [deepcopy(it) for it in ordered if it.get("static")]
    placed: list[dict[str, Any]] = list(statics)
    result_map: dict[str, dict[str, Any]] = {it["i"]: deepcopy(it) for it in statics}

    for item in ordered:
        if item.get("static"):
            continue
        cur = deepcopy(item)
        while cur["y"] > 0:
            candidate_y = cur["y"] - 1
            trial = {**cur, "y": candidate_y}
            if any(overlaps(trial, other) for other in placed):
                break
            cur["y"] = candidate_y
        while any(overlaps(cur, other) for other in placed):
            cur["y"] += 1
        placed.append(cur)
        result_map[cur["i"]] = cur

    return [result_map[it["i"]] for it in items]


def normalize_and_validate_layout(
    items: list[dict[str, Any]],
    cols: int,
    allow_overlap: bool = False,
    compact: bool = True,
) -> list[dict[str, Any]]:
    if cols < 1:
        raise ValueError("cols 必须大于 0")
    seen: set[str] = set()
    cleaned: list[dict[str, Any]] = []
    for raw in items:
        i = str(raw.get("i") or "")
        if not i:
            raise ValueError("存在缺少 i 的布局项")
        if i in seen:
            raise ValueError(f"布局项 id 重复: {i}")
        seen.add(i)
        try:
            x, y, w, h = (int(raw[k]) for k in ("x", "y", "w", "h"))
        except Exception as exc:
            raise ValueError(f"布局项 {i} 的 x/y/w/h 必须是整数") from exc
        if x < 0 or y < 0 or w < 1 or h < 1:
            raise ValueError(f"布局项 {i} 坐标/尺寸非法: x={x}, y={y}, w={w}, h={h}")
        if w > cols or x + w > cols:
            raise ValueError(f"布局项 {i} 超出网格列数 {cols}: x={x}, w={w}")
        if y > 100000 or h > 10000:
            raise ValueError(f"布局项 {i} 超出最大行范围")
        min_w = raw.get("minW")
        min_h = raw.get("minH")
        if min_w is not None and int(min_w) > w:
            raise ValueError(f"布局项 {i} 宽度 {w} 小于最小宽度 {min_w}")
        if min_h is not None and int(min_h) > h:
            raise ValueError(f"布局项 {i} 高度 {h} 小于最小高度 {min_h}")

        row: dict[str, Any] = {"i": i, "x": x, "y": y, "w": w, "h": h}
        for key in ("minW", "minH", "maxW", "maxH"):
            if raw.get(key) is not None:
                row[key] = int(raw[key])
        if raw.get("static") is not None:
            row["static"] = bool(raw["static"])
        cleaned.append(row)

    if not allow_overlap and compact:
        cleaned = compact_vertical(cleaned)
    if not allow_overlap:
        for idx, a in enumerate(cleaned):
            for b in cleaned[idx + 1 :]:
                if overlaps(a, b):
                    raise ValueError(f"布局项重叠: {a['i']} 与 {b['i']}")
    return cleaned
