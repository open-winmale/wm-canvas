from __future__ import annotations

import json
from typing import Any

from app.config import get_fernet


def encrypt_secret_dict(d: dict[str, Any] | None) -> str:
    clean = {str(k): str(v) for k, v in (d or {}).items() if str(k).strip() and v is not None and str(v) != ""}
    if not clean:
        return ""
    return get_fernet().encrypt(json.dumps(clean, ensure_ascii=False).encode("utf-8")).decode("utf-8")


def decrypt_secret_str(raw: str | None) -> dict[str, str]:
    if not raw:
        return {}
    try:
        obj = json.loads(get_fernet().decrypt(raw.encode("utf-8")).decode("utf-8"))
        if isinstance(obj, dict):
            return {str(k): str(v) for k, v in obj.items() if v is not None}
    except Exception:
        pass
    return {}


def merge_secret_encrypted(existing_encrypted: str, incoming: dict[str, Any] | None, clear: bool = False) -> tuple[str, list[str]]:
    """增量合并密钥：未传键保持不变；值为空字符串删除该键；clear=True 先清空。返回 (密文, 排序后的键名列表)。"""
    merged: dict[str, str] = {} if clear else decrypt_secret_str(existing_encrypted)
    if incoming is not None:
        for k, v in incoming.items():
            key = str(k).strip()
            if not key:
                continue
            if v is None or str(v) == "":
                merged.pop(key, None)
            else:
                merged[key] = str(v)
    return encrypt_secret_dict(merged), sorted(merged.keys())
