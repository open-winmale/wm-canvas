import importlib.util
import signal
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("wmcanvas_start", ROOT / "start.py")
start = importlib.util.module_from_spec(spec)
spec.loader.exec_module(start)


def test_version_parsing_and_comparison():
    assert start.parse_version_tuple("v22.19.0\n") == (22, 19, 0)
    assert start.parse_version_tuple("24.1") == (24, 1, 0)
    assert start.parse_version_tuple("invalid") is None
    assert start.version_at_least((22, 19, 0), start.MIN_NODE_VERSION)
    assert start.version_at_least((24, 0, 0), start.MIN_NODE_VERSION)
    assert not start.version_at_least((22, 18, 9), start.MIN_NODE_VERSION)
    assert not start.version_at_least((20, 11, 0), start.MIN_NODE_VERSION)


def test_parse_netstat_and_lsof_pids(monkeypatch):
    monkeypatch.setattr(start.os, "getpid", lambda: 999)
    sample = (
        "  协议  本地地址          外部地址        状态           PID\n"
        "  TCP    127.0.0.1:8000        0.0.0.0:0              LISTENING       1234\n"
        "  TCP    [::]:8010              [::]:0                 LISTENING       1234\n"
        "  TCP    127.0.0.1:8000        127.0.0.1:5000         ESTABLISHED     5678\n"
        "  TCP    127.0.0.1:18000       0.0.0.0:0              LISTENING       4321\n"
        "  TCP    127.0.0.1:5188        0.0.0.0:0              LISTENING       999\n"
    )
    assert start.parse_netstat_output(sample, 8000) == [1234]
    assert start.parse_netstat_output(sample, 8010) == [1234]
    assert start.parse_netstat_output(sample, 5188) == []
    assert start.parse_lsof_pids("1234\n5678\nabc\n999\n1234\n") == [1234, 5678]


def test_state_and_hash_roundtrip(tmp_path, monkeypatch):
    state_file = tmp_path / "state.json"
    monkeypatch.setattr(start, "STATE_PATH", state_file)
    f = tmp_path / "req.txt"
    f.write_text("fastapi>=0.115\n", encoding="utf-8")
    h1 = start.sha256_file(f)
    f.write_text("fastapi>=0.116\n", encoding="utf-8")
    h2 = start.sha256_file(f)
    assert h1 and h2 and h1 != h2
    assert start.sha256_file(tmp_path / "missing.txt") == ""
    assert start.load_state() == {}
    start.save_state({"requirements_hash": h2})
    assert start.load_state() == {"requirements_hash": h2}


class _FakeProc:
    def __init__(self, pid: int, exit_on_break: bool = False):
        self.pid = pid
        self.returncode = None
        self.exit_on_break = exit_on_break
        self.signals = []

    def poll(self):
        return self.returncode

    def send_signal(self, sig):
        self.signals.append(sig)
        if self.exit_on_break:
            self.returncode = 0

    def terminate(self):
        self.returncode = -15

    def wait(self, timeout=None):
        self.returncode = self.returncode or -9
        return self.returncode


def test_posix_terminate_uses_killpg_graceful_then_kill(monkeypatch):
    monkeypatch.setattr(start, "IS_WINDOWS", False)
    monkeypatch.setattr(start.signal, "SIGKILL", 9, raising=False)
    calls = []
    monkeypatch.setattr(start.os, "killpg", lambda pgid, sig: calls.append((pgid, sig)), raising=False)
    monkeypatch.setattr(start, "_pgroup_exists", lambda pgid: False)
    with start._children_lock:
        start._children.clear()
    proc = _FakeProc(321)
    start._children.append({"tag": "后端", "proc": proc, "pid": 321})
    start.terminate_children(timeout=0.05)
    assert (321, signal.SIGTERM) in calls
    assert (321, signal.SIGKILL) not in calls

    monkeypatch.setattr(start, "_pgroup_exists", lambda pgid: True)
    proc2 = _FakeProc(654)
    with start._children_lock:
        start._children.clear()
    start._children.append({"tag": "前端", "proc": proc2, "pid": 654})
    start.terminate_children(timeout=0.05)
    assert (654, signal.SIGTERM) in calls
    assert (654, signal.SIGKILL) in calls


def test_windows_terminate_uses_taskkill_tree(monkeypatch):
    monkeypatch.setattr(start, "IS_WINDOWS", True)
    run_calls = []
    monkeypatch.setattr(start.subprocess, "run", lambda cmd, **kw: run_calls.append(cmd) or None)
    with start._children_lock:
        start._children.clear()
    proc = _FakeProc(777, exit_on_break=False)
    start._children.append({"tag": "前端", "proc": proc, "pid": 777})
    monkeypatch.setattr(start.signal, "CTRL_BREAK_EVENT", 1, raising=False)
    start.terminate_children(timeout=0.05)
    assert signal.CTRL_BREAK_EVENT in proc.signals
    assert any(cmd[:2] == ["taskkill", "/PID"] and "777" in cmd and "/T" in cmd for cmd in run_calls)
