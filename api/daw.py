"""3DAW tickets: the app's Share buttons (inspector, command line, system log, ...) file tickets
here; dash.3die.fr/3daw/ lists them (status columns, screenshots, filters).

Auth:
  - the app: a per-install API key in the `X-3DAW-Key` header (or `Authorization: 3DAW-Key <key>`) (stored in 3DAW's settings, never a
    password). Only the key's SHA-256 is stored here. An admin mints keys on the dash
    (POST /3daw/keys, shown once) or a local dev key comes from DAW_DEV_KEYS (comma-separated,
    for running the API on a laptop; never set in production).
  - the dash: the normal session (cookie or bearer), any logged-in user; minting/revoking keys
    is admin only.

Routes (prefix /3daw):
  POST   /tickets                 key   create {panel, note, content, app_version, git_hash, os,
                                        screenshot_png?: base64} -> {id, url}
  GET    /tickets                 user  list (?status=open|doing|done, ?panel=, ?q=, ?limit=)
  GET    /tickets/{id}            user  one ticket with its content
  PATCH  /tickets/{id}            user  {status} (open/doing/done)
  GET    /keys, POST /keys, DELETE /keys/{id}   admin   per-install keys
Screenshots are written under MEDIA_DIR/3daw/<random>.png (public URL, unguessable name);
content (panel text, logs) only comes back to logged-in users.
"""
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

SCHEMA = """
CREATE TABLE IF NOT EXISTS daw_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    key_hash TEXT UNIQUE NOT NULL,
    prefix TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    last_used TEXT,
    revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS daw_tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key_id INTEGER,
    install TEXT NOT NULL DEFAULT '',
    panel TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    app_version TEXT NOT NULL DEFAULT '',
    git_hash TEXT NOT NULL DEFAULT '',
    os TEXT NOT NULL DEFAULT '',
    screenshot TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS daw_tickets_status ON daw_tickets(status, id);
"""

STATUSES = ("open", "doing", "done")
PANELS = re.compile(r"^[a-z][a-z0-9_.-]{0,39}$")
MAX_NOTE = 10_000
MAX_CONTENT = 512 * 1024
MAX_SHOT = 8 * 1024 * 1024
MAX_FIELD = 200
RATE_PER_HOUR = 60

# Defence in depth: the app scrubs before sending; anything that still looks like a home path
# or a per-user temp folder is scrubbed again here.
_SCRUB = [
    (re.compile(r"/Users/(?!Shared\b)[^/\s\"'<>:]+"), "/Users/~"),
    (re.compile(r"/home/[^/\s\"'<>:]+"), "/home/~"),
    (re.compile(r"(?i)\b([A-Z]):\\Users\\[^\\\s\"'<>]+"), r"\1:\\Users\\~"),
    (re.compile(r"(/private)?/var/folders/[^\s\"'<>]+"), "/var/folders/~"),
]


def scrub(text: str) -> str:
    for rx, rep in _SCRUB:
        text = rx.sub(rep, text)
    return text


def key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


class TicketBody(BaseModel):
    panel: str
    note: str = ""
    content: str = ""
    app_version: str = ""
    git_hash: str = ""
    os: str = ""
    install: str = ""
    screenshot_png: Optional[str] = None


class KeyBody(BaseModel):
    label: str


def make_router(db, now, require_user, require_admin, media_dir: Path, media_baseurl: str,
                dev_keys: str = "") -> APIRouter:
    router = APIRouter(prefix="/3daw")
    shots = media_dir / "3daw"
    shots.mkdir(parents=True, exist_ok=True)
    dev = {key_hash(k.strip()): k.strip()[:6] for k in dev_keys.split(",") if k.strip()}
    rate = {}  # key id -> [timestamps]

    with db() as conn:
        conn.executescript(SCHEMA)

    def ticket_dict(row, full=False):
        d = {k: row[k] for k in ("id", "panel", "note", "app_version", "git_hash", "os", "install", "status", "created_at", "updated_at", "updated_by")}
        d["screenshot_url"] = f"{media_baseurl}/3daw/{row['screenshot']}" if row["screenshot"] else None
        d["has_content"] = bool(row["content"])
        if full:
            d["content"] = row["content"]
        return d

    def require_key(request: Request):
        # X-3DAW-Key: <key>, or Authorization: 3DAW-Key <key> (clients that can only set Authorization)
        key = request.headers.get("x-3daw-key", "").strip()
        auth = request.headers.get("authorization", "")
        if not key and auth[:9].lower() == "3daw-key ":
            key = auth[9:].strip()
        if not key:
            raise HTTPException(401, "missing X-3DAW-Key")
        h = key_hash(key)
        for dh in dev:
            if hmac.compare_digest(h, dh):
                return {"id": None, "label": "dev"}
        with db() as conn:
            row = conn.execute("SELECT id, label, revoked FROM daw_keys WHERE key_hash = ?", (h,)).fetchone()
            if not row or row["revoked"]:
                raise HTTPException(403, "unknown or revoked key")
            conn.execute("UPDATE daw_keys SET last_used = ? WHERE id = ?", (now(), row["id"]))
        return {"id": row["id"], "label": row["label"]}

    def short(v, name, limit=MAX_FIELD):
        v = (v or "").strip()
        if len(v) > limit:
            raise HTTPException(400, f"{name} too long")
        return scrub("".join(ch for ch in v if ch.isprintable() or ch in "\n\t"))

    @router.post("/tickets", status_code=201)
    def create_ticket(body: TicketBody, key=Depends(require_key)):
        if not PANELS.match(body.panel or ""):
            raise HTTPException(400, "panel must be a short lowercase id")
        t = time.time()
        bucket = [x for x in rate.get(key["id"] or "dev", []) if t - x < 3600]
        if len(bucket) >= RATE_PER_HOUR:
            raise HTTPException(429, "too many tickets from this install; try later")
        bucket.append(t)
        rate[key["id"] or "dev"] = bucket
        note = short(body.note, "note", MAX_NOTE)
        if len(body.content.encode()) > MAX_CONTENT:
            raise HTTPException(413, "content too large")
        content = scrub(body.content)
        shot_name = None
        if body.screenshot_png:
            if len(body.screenshot_png) > MAX_SHOT * 4 // 3 + 8:
                raise HTTPException(413, "screenshot too large")
            try:
                png = base64.b64decode(body.screenshot_png, validate=True)
            except Exception:
                raise HTTPException(400, "screenshot_png is not base64")
            if png[:8] != b"\x89PNG\r\n\x1a\n":
                raise HTTPException(400, "screenshot is not a PNG")
            shot_name = secrets.token_urlsafe(18) + ".png"
            (shots / shot_name).write_bytes(png)
        if not note and not content and not shot_name:
            raise HTTPException(400, "empty ticket")
        stamp = now()
        with db() as conn:
            cur = conn.execute(
                """INSERT INTO daw_tickets(key_id, install, panel, note, content, app_version, git_hash, os, screenshot, status, created_at, updated_at, updated_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)""",
                (key["id"], short(body.install, "install", 64), body.panel, note, content, short(body.app_version, "app_version"),
                 short(body.git_hash, "git_hash", 64), short(body.os, "os"), shot_name, stamp, stamp, key["label"]))
            tid = cur.lastrowid
        return {"ok": True, "id": tid, "url": f"https://dash.3die.fr/3daw/#ticket-{tid}"}

    @router.get("/tickets")
    def list_tickets(status: str = "", panel: str = "", q: str = "", limit: int = 200, user=Depends(require_user)):
        where, args = [], []
        if status:
            if status not in STATUSES:
                raise HTTPException(400, "bad status")
            where.append("status = ?")
            args.append(status)
        if panel:
            where.append("panel = ?")
            args.append(panel)
        if q:
            where.append("(note LIKE ? OR content LIKE ?)")
            args += [f"%{q}%", f"%{q}%"]
        sql = "SELECT * FROM daw_tickets" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY id DESC LIMIT ?"
        args.append(max(1, min(limit, 1000)))
        with db() as conn:
            rows = conn.execute(sql, args).fetchall()
            counts = {r["status"]: r["c"] for r in conn.execute("SELECT status, COUNT(*) c FROM daw_tickets GROUP BY status")}
            panels = [r["panel"] for r in conn.execute("SELECT DISTINCT panel FROM daw_tickets ORDER BY panel")]
        return {"tickets": [ticket_dict(r) for r in rows], "counts": {s: counts.get(s, 0) for s in STATUSES}, "panels": panels}

    @router.get("/tickets/{tid}")
    def get_ticket(tid: int, user=Depends(require_user)):
        with db() as conn:
            row = conn.execute("SELECT * FROM daw_tickets WHERE id = ?", (tid,)).fetchone()
        if not row:
            raise HTTPException(404, "no such ticket")
        return ticket_dict(row, full=True)

    @router.patch("/tickets/{tid}")
    def update_ticket(tid: int, body: dict, user=Depends(require_user)):
        status = body.get("status")
        if status not in STATUSES:
            raise HTTPException(400, f"status must be one of {', '.join(STATUSES)}")
        with db() as conn:
            if not conn.execute("SELECT 1 FROM daw_tickets WHERE id = ?", (tid,)).fetchone():
                raise HTTPException(404, "no such ticket")
            conn.execute("UPDATE daw_tickets SET status = ?, updated_at = ?, updated_by = ? WHERE id = ?", (status, now(), user["username"], tid))
            row = conn.execute("SELECT * FROM daw_tickets WHERE id = ?", (tid,)).fetchone()
        return ticket_dict(row)

    # ---- per-install keys (admin)

    @router.get("/keys")
    def list_keys(user=Depends(require_admin)):
        with db() as conn:
            rows = conn.execute("SELECT id, label, prefix, created_at, created_by, last_used, revoked FROM daw_keys ORDER BY id").fetchall()
        return {"keys": [dict(r) | {"revoked": bool(r["revoked"])} for r in rows]}

    @router.post("/keys", status_code=201)
    def create_key(body: KeyBody, user=Depends(require_admin)):
        label = (body.label or "").strip()[:60]
        if not label:
            raise HTTPException(400, "label required")
        key = "3daw_" + secrets.token_urlsafe(32)
        with db() as conn:
            cur = conn.execute("INSERT INTO daw_keys(label, key_hash, prefix, created_at, created_by) VALUES (?, ?, ?, ?, ?)",
                               (label, key_hash(key), key[:10], now(), user["username"]))
        return {"id": cur.lastrowid, "label": label, "key": key, "note": "shown once: paste it into 3DAW (Settings > Tickets)"}

    @router.delete("/keys/{kid}")
    def revoke_key(kid: int, user=Depends(require_admin)):
        with db() as conn:
            n = conn.execute("UPDATE daw_keys SET revoked = 1 WHERE id = ?", (kid,)).rowcount
        if not n:
            raise HTTPException(404, "no such key")
        return {"ok": True}

    return router
