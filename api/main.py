#!/usr/bin/env python3
"""
iori-api — the 3die/iori backend service.

Replaces zausi. One file, stdlib sqlite3, FastAPI.
Features: session auth, kanban (pinnable swimlanes + phases), contact inbox,
internal messages, and the moises photo blog (multipart upload -> media dir).

Config via environment:
  PORT          (default 3000)
  DB_PATH       (default ./iori.db)
  MEDIA_DIR     (default ./media)
  MEDIA_BASEURL (public URL prefix for media, default /media)
  CORS_ORIGINS  (comma-separated, default https://dash.3die.fr,http://localhost:8000,http://127.0.0.1:8000)
  TIMELINE_DIR  (published timeline files, served at iori.me/timeline/data/; default ../timeline/data)
  ORIGINALS_DIR (timeline upload originals, never served; default ./originals)
  DAW_DEV_KEYS  (3DAW tickets: comma-separated dev keys, local only; production uses /3daw/keys)
"""

import json
import os
import re
import secrets
import sqlite3
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

import bcrypt
import uvicorn
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import daw
import timeline

PORT = int(os.environ.get("PORT", "3000"))
DB_PATH = os.environ.get("DB_PATH", os.path.join(os.path.dirname(__file__), "iori.db"))
MEDIA_DIR = Path(os.environ.get("MEDIA_DIR", os.path.join(os.path.dirname(__file__), "media")))
MEDIA_BASEURL = os.environ.get("MEDIA_BASEURL", "/media")
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
TIMELINE_DIR = Path(os.environ.get("TIMELINE_DIR", os.path.join(os.path.dirname(__file__), "..", "timeline", "data")))
ORIGINALS_DIR = Path(os.environ.get("ORIGINALS_DIR", os.path.join(os.path.dirname(__file__), "originals")))
CORS_ORIGINS = [o.strip() for o in os.environ.get(
    "CORS_ORIGINS",
    "https://dash.3die.fr,http://localhost:8000,http://127.0.0.1:8000,http://localhost:8792,http://127.0.0.1:8792",
).split(",") if o.strip()]

SESSION_COOKIE = "iori_session"
SESSION_DAYS = 30
MAX_UPLOAD_MB = 50
ALLOWED_MEDIA = re.compile(r"^(image|video|audio)/", re.I)

DEFAULT_LANES = [("general", 0), ("3die", 1), ("iori", 2), ("moises", 3), ("jachym", 4)]
DEFAULT_PHASES = [("idea", 0), ("doing", 1), ("review", 2), ("done", 3)]
DEFAULT_USERS = ["iori", "jachym", "moises"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    pass_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lanes (
    name TEXT PRIMARY KEY,
    position REAL NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS phases (
    name TEXT PRIMARY KEY,
    position REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    lane TEXT NOT NULL DEFAULT 'general',
    phase TEXT NOT NULL DEFAULT 'idea',
    position REAL NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    assignee TEXT NOT NULL DEFAULT '',
    due TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'none',
    labels TEXT NOT NULL DEFAULT '[]',
    checklist TEXT NOT NULL DEFAULT '[]',
    links TEXT NOT NULL DEFAULT '[]',
    estimate TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_prefs (
    username TEXT PRIMARY KEY,
    prefs TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL DEFAULT 'contact',
    author TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    thread_id INTEGER,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author TEXT NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    media TEXT NOT NULL DEFAULT '[]',
    layout TEXT,
    embed TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_lane_phase ON tasks(lane, phase, position);
CREATE INDEX IF NOT EXISTS idx_messages_kind ON messages(kind, read);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
"""

# columns added to `tasks` after the first release — applied to existing databases in init_db()
TASK_MIGRATIONS = [
    ("updated_by", "TEXT NOT NULL DEFAULT ''"),
    ("color", "TEXT NOT NULL DEFAULT ''"),
    ("priority", "TEXT NOT NULL DEFAULT 'none'"),
    ("labels", "TEXT NOT NULL DEFAULT '[]'"),
    ("checklist", "TEXT NOT NULL DEFAULT '[]'"),
    ("links", "TEXT NOT NULL DEFAULT '[]'"),
    ("estimate", "TEXT NOT NULL DEFAULT ''"),
    ("archived", "INTEGER NOT NULL DEFAULT 0"),
]

TASK_COLORS = {"", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "pink"}
TASK_PRIORITIES = ["none", "low", "medium", "high", "urgent"]
TASK_JSON_FIELDS = ("labels", "checklist", "links")

PREF_DEFAULTS = {
    "display_name": "", "color": "", "avatar": "",
    "default_lane": "", "default_view": "board",       # board | mine
    "density": "comfortable",                          # comfortable | compact
    "theme": "dark",                                   # dark | light | system
    "poll": 25,                                        # seconds; 0 = off
    "lang": "en",                                      # en | cs
}


def now():
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db():
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.executescript(SCHEMA)
        # migrations for existing databases
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(posts)").fetchall()]
        if "layout" not in cols:
            conn.execute("ALTER TABLE posts ADD COLUMN layout TEXT")
        if "embed" not in cols:
            conn.execute("ALTER TABLE posts ADD COLUMN embed TEXT")
        scols = [r["name"] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()]
        if "scope" not in scols:
            # '' = full session (the dash cookie); 'timeline' = a bearer token that only edits the timeline
            conn.execute("ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT ''")
        tcols = [r["name"] for r in conn.execute("PRAGMA table_info(tasks)").fetchall()]
        for col, decl in TASK_MIGRATIONS:
            if col not in tcols:
                conn.execute(f"ALTER TABLE tasks ADD COLUMN {col} {decl}")
        if conn.execute("SELECT COUNT(*) c FROM lanes").fetchone()["c"] == 0:
            conn.executemany("INSERT INTO lanes(name, position) VALUES (?, ?)", DEFAULT_LANES)
        if conn.execute("SELECT COUNT(*) c FROM phases").fetchone()["c"] == 0:
            conn.executemany("INSERT INTO phases(name, position) VALUES (?, ?)", DEFAULT_PHASES)
        if conn.execute("SELECT COUNT(*) c FROM users").fetchone()["c"] == 0:
            pw_file = Path(DB_PATH).parent / "initial-passwords.txt"
            lines = ["Initial accounts — change these passwords after first login.", ""]
            for uname in DEFAULT_USERS:
                password = secrets.token_urlsafe(9)
                role = "admin" if uname == "iori" else "member"
                conn.execute(
                    "INSERT INTO users(username, pass_hash, role, created_at) VALUES (?, ?, ?, ?)",
                    (uname, bcrypt.hashpw(password.encode(), bcrypt.gensalt(12)).decode(), role, now()),
                )
                lines.append(f"{uname}: {password}")
            pw_file.write_text("\n".join(lines) + "\n")
            os.chmod(pw_file, 0o600)


# ---------------------------------------------------------------- auth

def request_token(request: Request):
    """The dash cookie, or an Authorization: Bearer token (iori.me's timeline editor —
    Safari never sends api.3die.fr's cookie from another site)."""
    auth = request.headers.get("authorization", "")
    if auth[:7].lower() == "bearer ":
        return auth[7:].strip()
    return request.cookies.get(SESSION_COOKIE)


def get_session_user(request: Request):
    token = request_token(request)
    if not token:
        return None
    with db() as conn:
        row = conn.execute(
            """SELECT u.id, u.username, u.role, s.scope FROM sessions s
               JOIN users u ON u.id = s.user_id
               WHERE s.token = ? AND s.expires_at > ?""",
            (token, now()),
        ).fetchone()
    return dict(row) if row else None


def require_user(request: Request):
    user = get_session_user(request)
    if not user:
        raise HTTPException(401, "not authenticated")
    if user.get("scope"):
        # a scoped token (the timeline editor's) never opens the dash
        raise HTTPException(403, "token not valid here")
    user.pop("scope", None)
    return user


def require_admin(user=Depends(require_user)):
    if user["role"] != "admin":
        raise HTTPException(403, "admin only")
    return user


# ---------------------------------------------------------------- app

app = FastAPI(title="iori-api", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

CONTACT_RATE = {}  # ip -> [timestamps]


@app.middleware("http")
async def security_headers(request, call_next):
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    return resp


@app.get("/health")
def health():
    return {"ok": True, "service": "iori-api", "time": now()}


# ---- auth

class LoginBody(BaseModel):
    username: str
    password: str
    scope: str = ""        # "timeline": no cookie, a bearer token in the body that only edits the timeline


@app.post("/auth/login")
def login(body: LoginBody):
    with db() as conn:
        row = conn.execute("SELECT * FROM users WHERE username = ?", (body.username.strip().lower(),)).fetchone()
        if body.scope not in ("", "timeline"):
            raise HTTPException(400, "unknown scope")
        if not row or not bcrypt.checkpw(body.password.encode(), row["pass_hash"].encode()):
            raise HTTPException(401, "invalid credentials")
        token = secrets.token_urlsafe(32)
        conn.execute(
            "INSERT INTO sessions(token, user_id, created_at, expires_at, scope) VALUES (?, ?, ?, ?, ?)",
            (token, row["id"], now(), (datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)).isoformat(),
             body.scope),
        )
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now(),))
    if body.scope:
        # no cookie: it would replace the dash's full session cookie in this browser
        return {"ok": True, "username": row["username"], "role": row["role"], "token": token, "scope": body.scope}
    resp = JSONResponse({"ok": True, "username": row["username"], "role": row["role"]})
    resp.set_cookie(SESSION_COOKIE, token, max_age=SESSION_DAYS * 86400,
                    httponly=True, secure=True, samesite="none", path="/")
    return resp


@app.post("/auth/timeline-pass")
def timeline_pass(user=Depends(require_user)):
    """The dash's TIMELINE button: an admin already signed in to the dash gets a timeline-only bearer
    token for iori.me's editor, so no password is typed on another site (password managers keep the
    dash password for dash.3die.fr only)."""
    if user["role"] != "admin":
        raise HTTPException(403, "admin only")
    token = secrets.token_urlsafe(32)
    with db() as conn:
        conn.execute(
            "INSERT INTO sessions(token, user_id, created_at, expires_at, scope) VALUES (?, ?, ?, ?, 'timeline')",
            (token, user["id"], now(), (datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)).isoformat()),
        )
    return {"token": token, "scope": "timeline"}


@app.post("/auth/logout")
def logout(request: Request):
    token = request_token(request)
    if token:
        with db() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(SESSION_COOKIE, path="/")
    return resp


@app.get("/auth/me")
def me(request: Request):
    # answers for both session kinds, so the timeline editor can check its token
    user = get_session_user(request)
    if not user:
        raise HTTPException(401, "not authenticated")
    return user


class PasswordBody(BaseModel):
    old_password: str
    new_password: str


@app.post("/auth/change-password")
def change_password(body: PasswordBody, request: Request, user=Depends(require_user)):
    if len(body.new_password) < 8:
        raise HTTPException(400, "password must be at least 8 characters")
    with db() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not bcrypt.checkpw(body.old_password.encode(), row["pass_hash"].encode()):
            raise HTTPException(401, "wrong current password")
        conn.execute("UPDATE users SET pass_hash = ? WHERE id = ?",
                     (bcrypt.hashpw(body.new_password.encode(), bcrypt.gensalt(12)).decode(), user["id"]))
        conn.execute("DELETE FROM sessions WHERE user_id = ? AND token != ?",
                     (user["id"], request.cookies.get(SESSION_COOKIE, "")))
    return {"ok": True}


# ---- users + preferences

def load_prefs(conn, username):
    row = conn.execute("SELECT prefs FROM user_prefs WHERE username = ?", (username,)).fetchone()
    prefs = dict(PREF_DEFAULTS)
    if row:
        try:
            prefs.update({k: v for k, v in json.loads(row["prefs"]).items() if k in PREF_DEFAULTS})
        except (json.JSONDecodeError, TypeError):
            pass
    return prefs


def public_users(conn):
    """Everyone on the dashboard, with the parts of their prefs other people see."""
    out = []
    for r in conn.execute("SELECT username, role FROM users ORDER BY id").fetchall():
        p = load_prefs(conn, r["username"])
        out.append({"username": r["username"], "role": r["role"],
                    "display_name": p["display_name"], "color": p["color"], "avatar": p["avatar"]})
    return out


@app.get("/users")
def list_users(user=Depends(require_user)):
    with db() as conn:
        return {"users": public_users(conn)}


@app.get("/prefs")
def get_prefs(user=Depends(require_user)):
    with db() as conn:
        return load_prefs(conn, user["username"])


def clean_prefs(body: dict):
    p = {}
    for k in PREF_DEFAULTS:
        if k not in body:
            continue
        v = body[k]
        if k == "poll":
            try:
                v = max(0, min(3600, int(v)))
            except (TypeError, ValueError):
                raise HTTPException(400, "poll must be seconds")
        elif k == "default_view" and v not in ("board", "mine"):
            raise HTTPException(400, "default_view must be board or mine")
        elif k == "density" and v not in ("comfortable", "compact"):
            raise HTTPException(400, "density must be comfortable or compact")
        elif k == "theme" and v not in ("dark", "light", "system"):
            raise HTTPException(400, "theme must be dark, light or system")
        elif k == "lang" and v not in ("en", "cs"):
            raise HTTPException(400, "lang must be en or cs")
        elif k == "color" and v not in TASK_COLORS:
            raise HTTPException(400, "unknown colour")
        elif k in ("display_name", "default_lane", "avatar"):
            v = str(v or "")[:80]
        p[k] = v
    return p


@app.put("/prefs")
def put_prefs(body: dict, user=Depends(require_user)):
    incoming = clean_prefs(body)
    with db() as conn:
        prefs = load_prefs(conn, user["username"])
        prefs.update(incoming)
        conn.execute(
            "INSERT INTO user_prefs(username, prefs, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(username) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at",
            (user["username"], json.dumps(prefs), now()),
        )
        return prefs


@app.post("/prefs/avatar")
async def put_avatar(file: UploadFile = File(...), user=Depends(require_user)):
    ctype = (file.content_type or "").lower()
    if not ctype.startswith("image/"):
        raise HTTPException(400, "avatar must be an image")
    data = await file.read()
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(400, "avatar too large (>5MB)")
    ext = Path(file.filename or "").suffix.lower()[:10] or ".png"
    name = f"avatar-{user['username']}-{uuid.uuid4().hex[:8]}{ext}"
    (MEDIA_DIR / name).write_bytes(data)
    url = f"{MEDIA_BASEURL}/{name}"
    return put_prefs({"avatar": url}, user)


# ---- kanban

def task_dict(row):
    d = dict(row)
    for k in TASK_JSON_FIELDS:
        try:
            d[k] = json.loads(d.get(k) or "[]")
        except (json.JSONDecodeError, TypeError):
            d[k] = []
    d["pinned"] = bool(d.get("pinned"))
    d["archived"] = bool(d.get("archived"))
    return d


def full_board(conn, archived=False):
    lanes = [dict(r) for r in conn.execute("SELECT * FROM lanes ORDER BY pinned DESC, position").fetchall()]
    phases = [dict(r) for r in conn.execute("SELECT * FROM phases ORDER BY position").fetchall()]
    where = "" if archived else "WHERE archived = 0"
    tasks = [task_dict(r) for r in conn.execute(
        f"SELECT * FROM tasks {where} ORDER BY pinned DESC, position, id").fetchall()]
    return {"lanes": lanes, "phases": phases, "tasks": tasks, "users": public_users(conn)}


@app.get("/board")
def get_board(archived: bool = False, user=Depends(require_user)):
    with db() as conn:
        return full_board(conn, archived)


class TaskBody(BaseModel):
    title: str
    body: str = ""
    lane: str = "general"
    phase: str = "idea"
    assignee: str = ""
    due: str = ""
    pinned: bool = False
    color: str = ""
    priority: str = "none"
    labels: list = []
    checklist: list = []
    links: list = []
    estimate: str = ""


def task_row(conn, task_id):
    row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    if not row:
        raise HTTPException(404, "task not found")
    return row


def clean_task_fields(fields: dict):
    """Validate + serialise the enriched fields. Mutates and returns `fields`."""
    if "pinned" in fields:
        fields["pinned"] = int(bool(fields["pinned"]))
    if "archived" in fields:
        fields["archived"] = int(bool(fields["archived"]))
    if "title" in fields and not str(fields["title"]).strip():
        raise HTTPException(400, "title cannot be empty")
    if "color" in fields and fields["color"] not in TASK_COLORS:
        raise HTTPException(400, "unknown colour")
    if "priority" in fields and fields["priority"] not in TASK_PRIORITIES:
        raise HTTPException(400, "priority must be one of " + ", ".join(TASK_PRIORITIES))
    if "labels" in fields:
        if not isinstance(fields["labels"], list):
            raise HTTPException(400, "labels must be a list")
        seen, labels = set(), []
        for x in fields["labels"]:
            s = str(x).strip().lower()[:40]
            if s and s not in seen:
                seen.add(s); labels.append(s)
        fields["labels"] = json.dumps(labels[:20])
    if "checklist" in fields:
        if not isinstance(fields["checklist"], list):
            raise HTTPException(400, "checklist must be a list")
        items = []
        for x in fields["checklist"]:
            if isinstance(x, dict) and str(x.get("text", "")).strip():
                items.append({"text": str(x["text"]).strip()[:300], "done": bool(x.get("done"))})
        fields["checklist"] = json.dumps(items[:100])
    if "links" in fields:
        if not isinstance(fields["links"], list):
            raise HTTPException(400, "links must be a list")
        links = []
        for x in fields["links"]:
            s = str(x).strip()[:500]
            if s and re.match(r"^(https?://|/|\.\./|[a-z0-9_./-]+\.html)", s, re.I):
                links.append(s)
        fields["links"] = json.dumps(links[:30])
    if "estimate" in fields:
        fields["estimate"] = str(fields["estimate"] or "").strip()[:20]
    if "due" in fields:
        fields["due"] = str(fields["due"] or "").strip()[:10]
    if "assignee" in fields:
        fields["assignee"] = str(fields["assignee"] or "").strip().lower()[:40]
    return fields


@app.post("/tasks")
def create_task(body: TaskBody, user=Depends(require_user)):
    title = body.title.strip()
    if not title:
        raise HTTPException(400, "title required")
    f = clean_task_fields(body.dict())
    with db() as conn:
        pos = (conn.execute("SELECT COALESCE(MAX(position), 0) + 1 p FROM tasks WHERE lane = ? AND phase = ?",
                            (body.lane, body.phase)).fetchone())["p"]
        cur = conn.execute(
            """INSERT INTO tasks(title, body, lane, phase, position, pinned, assignee, due,
                                 color, priority, labels, checklist, links, estimate,
                                 created_by, created_at, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (title, body.body, body.lane, body.phase, pos, f["pinned"], f["assignee"], f["due"],
             f["color"], f["priority"], f["labels"], f["checklist"], f["links"], f["estimate"],
             user["username"], now(), now(), user["username"]),
        )
        return task_dict(task_row(conn, cur.lastrowid))


@app.patch("/tasks/{task_id}")
def update_task(task_id: int, body: dict, user=Depends(require_user)):
    allowed = {"title", "body", "lane", "phase", "position", "pinned", "assignee", "due",
               "color", "priority", "labels", "checklist", "links", "estimate", "archived"}
    fields = {k: v for k, v in body.items() if k in allowed}
    if not fields:
        raise HTTPException(400, "nothing to update")
    clean_task_fields(fields)
    fields["updated_at"] = now()
    fields["updated_by"] = user["username"]
    with db() as conn:
        task_row(conn, task_id)
        sets = ", ".join(f"{k} = ?" for k in fields)
        conn.execute(f"UPDATE tasks SET {sets} WHERE id = ?", (*fields.values(), task_id))
        return task_dict(task_row(conn, task_id))


class ArchiveBody(BaseModel):
    phase: str


@app.post("/tasks/archive")
def archive_phase(body: ArchiveBody, user=Depends(require_user)):
    """Archive every visible task in a phase (typically 'done'). Archived tasks
    stay in the database and come back with GET /board?archived=1."""
    with db() as conn:
        cur = conn.execute(
            "UPDATE tasks SET archived = 1, updated_at = ?, updated_by = ? WHERE phase = ? AND archived = 0",
            (now(), user["username"], body.phase))
        return {"ok": True, "archived": cur.rowcount}


@app.delete("/tasks/{task_id}")
def delete_task(task_id: int, user=Depends(require_user)):
    with db() as conn:
        task_row(conn, task_id)
        conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    return {"ok": True}


class LaneBody(BaseModel):
    name: str


@app.post("/lanes")
def create_lane(body: LaneBody, user=Depends(require_user)):
    name = body.name.strip().lower()
    if not name or not re.match(r"^[a-z0-9 _-]+$", name):
        raise HTTPException(400, "invalid lane name")
    with db() as conn:
        pos = conn.execute("SELECT COALESCE(MAX(position), 0) + 1 p FROM lanes").fetchone()["p"]
        conn.execute("INSERT OR IGNORE INTO lanes(name, position) VALUES (?, ?)", (name, pos))
    return {"ok": True, "name": name}


@app.patch("/lanes/{name}")
def update_lane(name: str, body: dict, user=Depends(require_user)):
    allowed = {"position", "pinned", "name"}
    fields = {k: v for k, v in body.items() if k in allowed}
    if "pinned" in fields:
        fields["pinned"] = int(bool(fields["pinned"]))
    if not fields:
        raise HTTPException(400, "nothing to update")
    with db() as conn:
        if not conn.execute("SELECT 1 FROM lanes WHERE name = ?", (name,)).fetchone():
            raise HTTPException(404, "lane not found")
        new_name = name
        if "name" in fields:
            new_name = str(fields.pop("name")).strip().lower()
            if not new_name or not re.match(r"^[a-z0-9 _-]+$", new_name):
                raise HTTPException(400, "invalid lane name")
            if new_name != name:
                if conn.execute("SELECT 1 FROM lanes WHERE name = ?", (new_name,)).fetchone():
                    raise HTTPException(400, "a lane with that name already exists")
                # rename in place: the lane row and every task that points at it
                conn.execute("UPDATE lanes SET name = ? WHERE name = ?", (new_name, name))
                conn.execute("UPDATE tasks SET lane = ? WHERE lane = ?", (new_name, name))
        if fields:
            sets = ", ".join(f"{k} = ?" for k in fields)
            conn.execute(f"UPDATE lanes SET {sets} WHERE name = ?", (*fields.values(), new_name))
    return {"ok": True, "name": new_name}


@app.delete("/lanes/{name}")
def delete_lane(name: str, user=Depends(require_user)):
    with db() as conn:
        count = conn.execute("SELECT COUNT(*) c FROM tasks WHERE lane = ?", (name,)).fetchone()["c"]
        if count:
            raise HTTPException(400, f"lane has {count} tasks — move them first")
        conn.execute("DELETE FROM lanes WHERE name = ?", (name,))
    return {"ok": True}


@app.post("/phases")
def create_phase(body: LaneBody, user=Depends(require_user)):
    name = body.name.strip().lower()
    if not name or not re.match(r"^[a-z0-9 _-]+$", name):
        raise HTTPException(400, "invalid phase name")
    with db() as conn:
        pos = conn.execute("SELECT COALESCE(MAX(position), 0) + 1 p FROM phases").fetchone()["p"]
        conn.execute("INSERT OR IGNORE INTO phases(name, position) VALUES (?, ?)", (name, pos))
    return {"ok": True, "name": name}


@app.delete("/phases/{name}")
def delete_phase(name: str, user=Depends(require_user)):
    with db() as conn:
        count = conn.execute("SELECT COUNT(*) c FROM phases").fetchone()["c"]
        if count <= 1:
            raise HTTPException(400, "cannot delete the last phase")
        used = conn.execute("SELECT COUNT(*) c FROM tasks WHERE phase = ?", (name,)).fetchone()["c"]
        if used:
            raise HTTPException(400, f"phase has {used} tasks — move them first")
        conn.execute("DELETE FROM phases WHERE name = ?", (name,))
    return {"ok": True}


# ---- messages

class ContactBody(BaseModel):
    name: str = ""
    email: str = ""
    subject: str = ""
    body: str


@app.post("/contact")
def contact(body: ContactBody, request: Request):
    ip = request.client.host if request.client else "unknown"
    hits = [t for t in CONTACT_RATE.get(ip, []) if time.time() - t < 3600]
    if len(hits) >= 5:
        raise HTTPException(429, "too many messages — try later")
    hits.append(time.time())
    CONTACT_RATE[ip] = hits
    text = body.body.strip()
    if len(text) < 3:
        raise HTTPException(400, "message too short")
    if len(text) > 8000:
        raise HTTPException(400, "message too long")
    with db() as conn:
        conn.execute(
            "INSERT INTO messages(kind, author, email, subject, body, created_at) VALUES ('contact', ?, ?, ?, ?, ?)",
            (body.name.strip()[:120], body.email.strip()[:200], body.subject.strip()[:200], text, now()),
        )
    return {"ok": True}


@app.get("/messages")
def list_messages(kind: str = "contact", user=Depends(require_user)):
    if kind not in ("contact", "thread"):
        raise HTTPException(400, "kind must be contact or thread")
    with db() as conn:
        rows = conn.execute(
            "SELECT * FROM messages WHERE kind = ? ORDER BY id DESC LIMIT 500", (kind,)).fetchall()
    return {"messages": [dict(r) for r in rows]}


class ThreadBody(BaseModel):
    body: str


@app.post("/messages")
def post_thread(body: ThreadBody, user=Depends(require_user)):
    text = body.body.strip()
    if not text:
        raise HTTPException(400, "empty message")
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO messages(kind, author, body, read, created_at) VALUES ('thread', ?, ?, 1, ?)",
            (user["username"], text, now()),
        )
        row = conn.execute("SELECT * FROM messages WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


@app.patch("/messages/{msg_id}")
def mark_message(msg_id: int, body: dict, user=Depends(require_user)):
    read = int(bool(body.get("read", True)))
    with db() as conn:
        conn.execute("UPDATE messages SET read = ? WHERE id = ?", (read, msg_id))
    return {"ok": True}


# ---- posts (photo blog)

def post_dict(row):
    d = dict(row)
    d["media"] = [f"{MEDIA_BASEURL}/{m}" for m in json.loads(d["media"])]
    try:
        d["layout"] = json.loads(d["layout"]) if d.get("layout") else None
    except (json.JSONDecodeError, TypeError):
        d["layout"] = None
    return d


@app.get("/posts")
def list_posts(author: str = "", limit: int = 100, offset: int = 0):
    limit = min(max(limit, 1), 200)
    with db() as conn:
        if author:
            rows = conn.execute(
                "SELECT * FROM posts WHERE author = ? ORDER BY id DESC LIMIT ? OFFSET ?",
                (author, limit, offset)).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM posts ORDER BY id DESC LIMIT ? OFFSET ?", (limit, offset)).fetchall()
    return {"posts": [post_dict(r) for r in rows]}


# Browsers other than Safari cannot display HEIC/HEIF, so a phone original
# would publish as a broken image. The dashboard converts these to JPEG before
# upload; this catches any other client.
UNSHOWABLE_MEDIA = re.compile(r"^image/(heic|heif|heic-sequence|heif-sequence|tiff)$", re.I)
LAYOUT_KEYS = ("x", "y", "w", "z", "a")   # a = aspect (width / height) of the first image


YT_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")


def youtube_id(link):
    """The 11-character video id from any usual YouTube link form, or None.
    Only the id is stored; the page builds the embed URL itself."""
    link = (link or "").strip()
    if not link:
        return None
    if YT_ID.match(link):
        return link
    m = re.match(r"^(?:https?://)?(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)(/[^?#]*)?(\?[^#]*)?", link, re.I)
    if not m:
        raise HTTPException(400, "only YouTube links can be embedded")
    path, query = m.group(1) or "", m.group(2) or ""
    q = re.search(r"[?&]v=([A-Za-z0-9_-]{11})", query)
    p = re.match(r"^/(?:shorts/|embed/|live/|v/)?([A-Za-z0-9_-]{11})(?:/|$)", path)
    vid = q.group(1) if q else (p.group(1) if p else None)
    if not vid:
        raise HTTPException(400, "could not find the video in that YouTube link")
    return vid


def clean_layout(lay):
    if not isinstance(lay, dict):
        raise HTTPException(400, "layout must be an object")
    clean = {}
    for k in LAYOUT_KEYS:
        v = lay.get(k)
        try:
            clean[k] = max(-100000, min(100000, float(v))) if v is not None else None
        except (TypeError, ValueError):
            raise HTTPException(400, f"layout.{k} must be a number")
    return clean


async def save_media(files):
    """Validate every file first, then write them, so a bad file in a batch
    leaves nothing orphaned in the media dir."""
    checked = []
    for f in files:
        if not f.filename:
            continue
        ctype = (f.content_type or "").lower()
        if not ALLOWED_MEDIA.match(ctype):
            raise HTTPException(400, f"unsupported file type: {f.filename}")
        if UNSHOWABLE_MEDIA.match(ctype):
            raise HTTPException(400, f"{f.filename}: HEIC/TIFF cannot be shown in most browsers — export it as JPEG")
        data = await f.read()
        if len(data) > MAX_UPLOAD_MB * 1024 * 1024:
            raise HTTPException(400, f"file too large (>{MAX_UPLOAD_MB}MB): {f.filename}")
        ext = Path(f.filename).suffix.lower()[:10] or ".bin"
        checked.append((f"{uuid.uuid4().hex}{ext}", data))
    for name, data in checked:
        (MEDIA_DIR / name).write_bytes(data)
    return [name for name, _ in checked]


def unlink_media(names):
    for name in names:
        try:
            (MEDIA_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass


@app.post("/posts")
async def create_post(
    caption: str = Form(""),
    layout: str = Form(""),
    link: str = Form(""),
    files: list[UploadFile] = File(default=[]),
    user=Depends(require_user),
):
    embed = youtube_id(link)
    lay = None
    if layout.strip():
        try:
            lay = clean_layout(json.loads(layout))
        except json.JSONDecodeError:
            raise HTTPException(400, "layout must be JSON")
    saved = await save_media(files)
    if not saved and not embed and not caption.strip():
        raise HTTPException(400, "post needs media, a YouTube link or text")
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO posts(author, caption, media, layout, embed, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (user["username"], caption.replace("\r\n", "\n").strip()[:4000], json.dumps(saved),
             json.dumps(lay) if lay else None, embed, now()),
        )
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (cur.lastrowid,)).fetchone()
        return post_dict(row)


@app.patch("/posts/{post_id}")
def update_post(post_id: int, body: dict, user=Depends(require_user)):
    with db() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if not row:
            raise HTTPException(404, "post not found")
        if row["author"] != user["username"] and user["role"] != "admin":
            raise HTTPException(403, "can only edit your own posts")
        if "caption" in body:
            conn.execute("UPDATE posts SET caption = ? WHERE id = ?",
                         (str(body["caption"]).replace("\r\n", "\n").strip()[:4000], post_id))
        if "link" in body:
            conn.execute("UPDATE posts SET embed = ? WHERE id = ?", (youtube_id(str(body["link"] or "")), post_id))
        if "layout" in body:
            lay = body["layout"]
            if lay is not None:
                clean = clean_layout(lay)
                # keep the stored aspect when a drag sends only position/size
                old = json.loads(row["layout"]) if row["layout"] else {}
                if clean.get("a") is None and old.get("a") is not None:
                    clean["a"] = old["a"]
                conn.execute("UPDATE posts SET layout = ? WHERE id = ?",
                             (json.dumps(clean), post_id))
            else:
                conn.execute("UPDATE posts SET layout = NULL WHERE id = ?", (post_id,))
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        return post_dict(row)


@app.put("/posts/{post_id}/media")
async def replace_post_media(
    post_id: int,
    aspect: str = Form(""),
    files: list[UploadFile] = File(default=[]),
    user=Depends(require_user),
):
    """Swap a post's photos and keep its place, size and caption on the canvas."""
    with db() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if not row:
            raise HTTPException(404, "post not found")
        if row["author"] != user["username"] and user["role"] != "admin":
            raise HTTPException(403, "can only edit your own posts")
    saved = await save_media(files)
    if not saved:
        raise HTTPException(400, "choose a photo or video")
    with db() as conn:
        lay = json.loads(row["layout"]) if row["layout"] else None
        if lay is not None:
            try:
                lay["a"] = max(0.05, min(20.0, float(aspect))) if aspect else None
            except ValueError:
                lay["a"] = None
        conn.execute("UPDATE posts SET media = ?, layout = ? WHERE id = ?",
                     (json.dumps(saved), json.dumps(lay) if lay else None, post_id))
        row2 = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
    unlink_media(json.loads(row["media"]))
    return post_dict(row2)


@app.delete("/posts/{post_id}")
def delete_post(post_id: int, user=Depends(require_user)):
    with db() as conn:
        row = conn.execute("SELECT * FROM posts WHERE id = ?", (post_id,)).fetchone()
        if not row:
            raise HTTPException(404, "post not found")
        if row["author"] != user["username"] and user["role"] != "admin":
            raise HTTPException(403, "can only delete your own posts")
        unlink_media(json.loads(row["media"]))
        conn.execute("DELETE FROM posts WHERE id = ?", (post_id,))
    return {"ok": True}


# the timeline behind iori.me/timeline.html (api/timeline.py)
Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
app.include_router(timeline.make_router(db, now, get_session_user, MEDIA_DIR, MEDIA_BASEURL,
                                        TIMELINE_DIR, ORIGINALS_DIR))

# 3DAW tickets from the app's Share buttons, listed at dash.3die.fr/3daw/ (api/daw.py).
# DAW_DEV_KEYS: comma-separated keys accepted without the database, for local dev only.
app.include_router(daw.make_router(db, now, require_user, require_admin, MEDIA_DIR, MEDIA_BASEURL,
                                   os.environ.get("DAW_DEV_KEYS", "")))

# local dev: serve uploaded media (production serves it via Caddy)
app.mount("/media", StaticFiles(directory=str(MEDIA_DIR)), name="media")


if __name__ == "__main__":
    init_db()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
else:
    init_db()
