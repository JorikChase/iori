#!/usr/bin/env python3
"""Tests for the 3DAW tickets API (api/daw.py) over HTTP (FastAPI TestClient) against a
throwaway SQLite file. pytest-style; also runs without pytest:

    api/venv/bin/python api/test_3daw.py            # built-in runner
    api/venv/bin/python -m pytest api/test_3daw.py  # if pytest is installed
"""
import base64, os, sys, tempfile

tmp = tempfile.mkdtemp(prefix="iori-3daw-test-")
os.environ["DB_PATH"] = os.path.join(tmp, "test.db")
os.environ["MEDIA_DIR"] = os.path.join(tmp, "media")
os.environ["DAW_DEV_KEYS"] = "dev-key-for-tests-only"
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import main as m  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

client = TestClient(m.app)
DEV = {"X-3DAW-Key": "dev-key-for-tests-only"}
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def session(username):
    """A dash session for `username` (bearer token), as /auth/login would make."""
    import secrets
    from datetime import datetime, timedelta, timezone
    tok = secrets.token_urlsafe(16)
    with m.db() as conn:
        uid = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()["id"]
        conn.execute("INSERT INTO sessions(token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                     (tok, uid, m.now(), (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()))
    return {"Authorization": f"Bearer {tok}"}


ADMIN = session("iori")      # admin
MEMBER = session("jachym")   # member


def ticket(**kw):
    b = {"panel": "inspector", "note": "Header gain slider is 2 px off", "content": "id=arrangement.track.3.header.gain\nopened /Users/jorik/Music/x.3daw",
         "app_version": "0.9.0", "git_hash": "abc1234", "os": "macOS 26.6 arm64", "install": "laptop",
         "screenshot_png": base64.b64encode(PNG).decode()}
    b.update(kw)
    return {k: v for k, v in b.items() if v is not None}


def test_create_with_dev_key_scrubs_and_stores_screenshot():
    r = client.post("/3daw/tickets", json=ticket(), headers=DEV)
    assert r.status_code == 201, r.text
    tid = r.json()["id"]
    t = client.get(f"/3daw/tickets/{tid}", headers=MEMBER).json()
    assert t["status"] == "open" and t["panel"] == "inspector" and t["git_hash"] == "abc1234"
    assert "/Users/~/Music" in t["content"] and "jorik" not in t["content"]
    assert t["screenshot_url"].startswith("/media/3daw/") and t["screenshot_url"].endswith(".png")
    name = t["screenshot_url"].rsplit("/", 1)[1]
    assert open(os.path.join(os.environ["MEDIA_DIR"], "3daw", name), "rb").read() == PNG
    assert len(name) > 20  # unguessable


def test_key_in_authorization_header():
    r = client.post("/3daw/tickets", json=ticket(panel="cmdline"), headers={"Authorization": "3DAW-Key dev-key-for-tests-only"})
    assert r.status_code == 201, r.text


def test_key_required_and_checked():
    assert client.post("/3daw/tickets", json=ticket()).status_code == 401
    assert client.post("/3daw/tickets", json=ticket(), headers={"X-3DAW-Key": "nope"}).status_code == 403
    # a dash session is not a key
    assert client.post("/3daw/tickets", json=ticket(), headers=ADMIN).status_code == 401


def test_minted_key_works_and_revoke_stops_it():
    assert client.post("/3daw/keys", json={"label": "x"}, headers=MEMBER).status_code == 403  # admin only
    r = client.post("/3daw/keys", json={"label": "Jorik's MacBook"}, headers=ADMIN)
    assert r.status_code == 201
    k = r.json()
    assert k["key"].startswith("3daw_") and len(k["key"]) > 40
    with m.db() as conn:
        row = conn.execute("SELECT key_hash, prefix FROM daw_keys WHERE id = ?", (k["id"],)).fetchone()
    assert row["key_hash"] != k["key"] and k["key"] not in row["key_hash"]  # only the hash is stored
    h = {"X-3DAW-Key": k["key"]}
    assert client.post("/3daw/tickets", json=ticket(panel="log"), headers=h).status_code == 201
    keys = client.get("/3daw/keys", headers=ADMIN).json()["keys"]
    assert any(x["id"] == k["id"] and x["last_used"] for x in keys)
    assert all("key" not in x and "key_hash" not in x for x in keys)
    assert client.delete(f"/3daw/keys/{k['id']}", headers=ADMIN).status_code == 200
    assert client.post("/3daw/tickets", json=ticket(), headers=h).status_code == 403


def test_validation():
    assert client.post("/3daw/tickets", json=ticket(panel="Bad Panel!"), headers=DEV).status_code == 400
    assert client.post("/3daw/tickets", json=ticket(note="", content="", screenshot_png=None), headers=DEV).status_code == 400
    assert client.post("/3daw/tickets", json=ticket(screenshot_png="%%%"), headers=DEV).status_code == 400
    assert client.post("/3daw/tickets", json=ticket(screenshot_png=base64.b64encode(b"GIF89a").decode()), headers=DEV).status_code == 400
    assert client.post("/3daw/tickets", json=ticket(content="x" * (600 * 1024)), headers=DEV).status_code == 413
    assert client.post("/3daw/tickets", json=ticket(os="x" * 500), headers=DEV).status_code == 400


def test_list_filters_and_status_flow():
    ids = [client.post("/3daw/tickets", json=ticket(panel=p, note=f"note {p} zebra" if p == "cmd" else f"note {p}"), headers=DEV).json()["id"] for p in ("cmd", "log", "inspector")]
    assert client.get("/3daw/tickets").status_code == 401
    all_ = client.get("/3daw/tickets", headers=MEMBER).json()
    assert {"cmd", "log", "inspector"} <= set(all_["panels"])
    assert all("content" not in t for t in all_["tickets"])  # list stays light
    assert [t["panel"] for t in client.get("/3daw/tickets?panel=cmd", headers=MEMBER).json()["tickets"]][0] == "cmd"
    assert [t["id"] for t in client.get("/3daw/tickets?q=zebra", headers=MEMBER).json()["tickets"]] == [ids[0]]
    r = client.patch(f"/3daw/tickets/{ids[1]}", json={"status": "doing"}, headers=MEMBER)
    assert r.status_code == 200 and r.json()["status"] == "doing" and r.json()["updated_by"] == "jachym"
    assert client.patch(f"/3daw/tickets/{ids[1]}", json={"status": "later"}, headers=MEMBER).status_code == 400
    assert client.patch("/3daw/tickets/99999", json={"status": "done"}, headers=MEMBER).status_code == 404
    doing = client.get("/3daw/tickets?status=doing", headers=MEMBER).json()
    assert [t["id"] for t in doing["tickets"]] == [ids[1]] and doing["counts"]["doing"] == 1
    assert client.get("/3daw/tickets?status=nope", headers=MEMBER).status_code == 400


def test_scrub():
    import daw
    assert daw.scrub("/Users/jorik/a /home/iori/b C:\\Users\\Jo\\c /var/folders/xb/T/x") == "/Users/~/a /home/~/b C:\\Users\\~\\c /var/folders/~"
    assert daw.scrub("/Users/Shared/x") == "/Users/Shared/x"


def test_rate_limit_per_install():
    r = client.post("/3daw/keys", json={"label": "rate"}, headers=ADMIN).json()
    h = {"X-3DAW-Key": r["key"]}
    codes = [client.post("/3daw/tickets", json=ticket(screenshot_png=None), headers=h).status_code for _ in range(m.daw.RATE_PER_HOUR + 1)]
    assert codes[:-1] == [201] * m.daw.RATE_PER_HOUR and codes[-1] == 429


if __name__ == "__main__":
    n = 0
    for name, fn in sorted((k, v) for k, v in dict(globals()).items() if k.startswith("test_") and callable(v)):
        fn()
        n += 1
        print("ok", name)
    print(f"{n} tests passed")
