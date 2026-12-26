import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.data_service import clear_data_cache
from app.services.datasources import wmshare_adapter as adapter


class QuotaError(Exception):
    def __init__(self, msg, code="EC_BALANCE_EXHAUSTED", status=429):
        super().__init__(msg)
        self.code = code
        self.status = status


class LimitError(Exception):
    def __init__(self, msg, code="rate_limited", status=429):
        super().__init__(msg)
        self.code = code
        self.status = status


class AuthError(Exception):
    def __init__(self, msg, code="oauth_denied", status=401):
        super().__init__(msg)
        self.code = code
        self.status = status


PROMO_URL = "open.winmale.com/sdk-api"


@pytest.mark.parametrize("qcode", ["EC_BALANCE_EXHAUSTED", "DAILY_EC_CAP_EXCEEDED", "INSIGHT_CREDIT_EXHAUSTED", "DAILY_INSIGHT_CREDIT_CAP_EXCEEDED"])
def test_public_pool_quota_exhausted_mapping(qcode):
    err = adapter._map_error(QuotaError(f"免注册试用额度已用完（HTTP 429，{qcode}）", code=qcode), public_pool=True)
    assert err.code == "public_pool_quota_exhausted"
    assert err.status_code == 429
    assert err.retryable is False
    assert PROMO_URL not in err.hint
    assert "重试无法恢复" in err.hint or "重试" in err.hint


def test_credentials_quota_exhausted_mapping():
    err = adapter._map_error(QuotaError("配额耗尽（HTTP 429）"), public_pool=False)
    assert err.code == "quota_exhausted"
    assert err.status_code == 429
    assert err.retryable is False
    assert PROMO_URL not in err.hint and err.hint


def test_public_pool_special_codes_not_confused_with_credentials():
    banned = adapter._map_error(AuthError("本网络已被禁止免注册访问（HTTP 403，IP_BANNED）", code="ip_banned", status=403), public_pool=True)
    assert banned.code == "public_pool_blocked"
    assert banned.retryable is False
    assert PROMO_URL not in banned.hint and banned.hint

    ip_limit = adapter._map_error(LimitError("本网络的免注册请求次数已达上限", code="ip_rate_limited", status=429), public_pool=True)
    assert ip_limit.code == "public_pool_rate_limited"
    assert ip_limit.retryable is True
    assert PROMO_URL not in ip_limit.hint and ip_limit.hint

    pool_down = adapter._map_error(LimitError("免注册访问暂不可用", code="pool_unavailable", status=429), public_pool=True)
    assert pool_down.code == "public_pool_unavailable"
    assert PROMO_URL not in pool_down.hint and pool_down.hint

    pool_denied = adapter._map_error(AuthError("免注册访问被拒绝", code="denied", status=401), public_pool=True)
    assert pool_denied.code == "public_pool_denied"
    assert PROMO_URL not in pool_denied.hint and pool_denied.hint

    cred_denied = adapter._map_error(AuthError("OAuth 认证失败", code="oauth_denied", status=401), public_pool=False)
    assert cred_denied.code == "credential_error"
    assert cred_denied.retryable is False

    rate = adapter._map_error(LimitError("请求被限流", code="rate_limited", status=429), public_pool=False)
    assert rate.code == "rate_limited"
    assert rate.retryable is True


def test_data_query_http_error_detail_carries_hint_and_retryable(monkeypatch):
    clear_data_cache()

    def fake_execute(operation, args, **kwargs):
        raise adapter._map_error(
            QuotaError("免注册试用额度已用完（HTTP 429，EC_BALANCE_EXHAUSTED）"),
            public_pool=True,
        )

    monkeypatch.setattr("app.services.data_service.execute_wmshare", fake_execute)
    client = TestClient(app)  # 不进入上下文，避免绑定 8010
    resp = client.post("/api/data/query", json={
        "query": {"sourceType": "wmshare", "mode": "api", "operation": "cbond.market", "args": {}},
        "forceRefresh": True,
    })
    assert resp.status_code == 429
    detail = resp.json()["detail"]
    assert detail["code"] == "public_pool_quota_exhausted"
    assert detail["retryable"] is False
    assert PROMO_URL not in detail["hint"] and detail["hint"]
    clear_data_cache()


def test_settings_pair_error_and_test_connection_hint(monkeypatch):
    from app.services import settings_service
    from app.schemas.domain import WmSettingsUpdate

    writes = []
    monkeypatch.setattr(
        settings_service,
        "get_settings_snapshot",
        lambda overrides=None: {"base_url": "https://api.winmale.com", "client_id": "", "client_secret": "", "market": "cn"},
    )
    monkeypatch.setattr(settings_service, "update_env_file", lambda updates: writes.append(updates))

    async def run_pair_check():
        return await settings_service.save_wmshare_settings(
            WmSettingsUpdate(baseUrl="https://api.winmale.com", clientId="only-id", apiKey=None, defaultMarket="cn")
        )

    import asyncio
    with pytest.raises(Exception) as exc_info:
        asyncio.run(run_pair_check())
    err = exc_info.value
    assert err.code == "credential_pair_required"
    assert PROMO_URL not in err.hint and err.hint
    assert writes == []  # 校验失败绝不写 .env

    def fake_get_client(**kwargs):
        raise QuotaError("免注册试用额度已用完（HTTP 429，EC_BALANCE_EXHAUSTED）")

    monkeypatch.setattr(adapter, "get_client", fake_get_client)
    res = adapter.test_connection(overrides={"clientId": "", "apiKey": ""})
    assert res["ok"] is False
    assert PROMO_URL not in res["hint"] and res["hint"]
