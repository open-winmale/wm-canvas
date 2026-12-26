from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db.session import Base, get_db
from app.main import app
from app.services.data_service import clear_data_cache


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "test.db"
    engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    Base.metadata.create_all(bind=engine)

    import app.services.seed as seed_mod

    monkeypatch.setattr(seed_mod, "SessionLocal", TestingSession)
    monkeypatch.setattr("app.services.data_service.SessionLocal", TestingSession)
    seed_mod.seed_initial_data()

    def override_get_db():
        s = TestingSession()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = override_get_db
    clear_data_cache()
    c = TestClient(app)  # 不进入上下文，避免绑定 8010 沙箱端口或外部依赖
    yield c, TestingSession
    app.dependency_overrides.clear()
    clear_data_cache()
