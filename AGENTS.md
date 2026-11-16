# AGENTS.md — iori / 3die repository

## What this repo is
Source for two sites served from one VPS webroot by Caddy:
- **iori.me** — iori's artist catalogue: experiments, hubs (web.html, catalog.html, web3d.html)
- **3die.fr** — the label: games, shop, music, artist pages, info/contact
Plus **api.3die.fr** (Python backend) and **dash.3die.fr** (dashboard SPA).

## The one rule for adding pages
Every HTML page must be registered in `pages.meta.json`
(domain / category / type / unique title + description), then:

```bash
python3 site.py all      # heads + sitemaps + robots + pages.json + redirects + check
python3 site.py check    # must pass
```

- `site.py heads` rewrites the marked `<!-- SEO:BEGIN/END -->` block in every
  page's `<head>` — never hand-edit inside the markers; edit pages.meta.json instead
- `site.py nav` rewrites the marked `<!-- NAV:BEGIN/END -->` block in
  `iori_INDEX.html` — the crawlable page list behind the INDEX panel. Same rule:
  never hand-edit inside the markers. It renders its map in WebGL, so without
  this block iori.me's landing page ships with no links at all
- Hidden/internal pages: `"hidden": true` (excluded from sitemap/hubs, noindex)
- Self-contained apps in their own folder (e.g. `blackjach/`): register the slug
  as `<dir>/index.html`; the canonical URL becomes `https://<domain>/<dir>/`.
  `scan` never auto-adds these — add the entry by hand
- New pages then appear automatically in catalog.html, web3d.html, sitemaps

## Deploy
Whenever anything under `audio/` changed, run `python3 audio/build.py` after `python3 site.py all`, before pushing.

Push to `main` on GitHub, then on the server (`ssh iori-vps`):

```bash
bash /root/iori/server_setup.sh          # git pull + rsync + api + caddy
```

- Deploys exclude: `.git`, `splats/`, `zausi`, heavy unreferenced assets
  (see rsync excludes in server_setup.sh)
- The API redeploys to /opt/iori-api + restarts `iori-api.service`
- Dashboard files deploy to /var/www/iori-dash
- **Never run the script from inside /root/iori while it self-updates via git** —
  scp it to /tmp and run from there if server_setup.sh itself changed

## Handoffs — read the one for your track first
- **The site** (SEO, analytics, the menus, the deploy): `handoffs/2026-10-21-site-seo-analytics.md`
  (durable detail — generated regions, deploy, credentials, traps — in `handoffs/2026-09-26-site-seo-analytics.md`)
- **Iris Engine**: `iris-engine/HANDOFF.md`
- **Petri**: `petri/HANDOFF.md`
- **Timeline** (iori.me/timeline.html, its editor, API routes and import tools): `handoffs/2026-10-16-timeline.md`
- **RPG Tennis multiplayer** (3die.fr/game_multiplayer.html, its test rig in `tools/tennis-mp/`): `handoffs/2026-10-26-rpg-tennis-multiplayer.md`
- **IORI MASTER** (the agenda across all projects, the token-budget runner, how unattended sessions are started, reviewed and merged, and how to move the whole arrangement to another computer): `handoffs/master/MASTER.md` — start at its section 7

Three tracks run in one working tree. They touch different files; the site track owns `site.py`,
`pages.meta.json`, the generated regions in every page, `dash/`, `api/` and `tools/seo-audit/`.

## Layout
- `site.py`, `pages.meta.json` — build tooling + page registry
- `api/` — FastAPI backend (auth, kanban, messages, photo posts; SQLite)
- `dash/` — dashboard SPA (vanilla JS)
- `BACKLOG.md` — deferred projects with resume instructions
- `RESTORE.md` (in the parent dir, next to backups) — disaster recovery
- `splats/` — local-only 2.6 GB splat collection (untracked; see BACKLOG.md #1)

## Hard rules
- Never commit `required.md` (server credentials — gitignored)
- Never re-add `splats/` to git tracking (see BACKLOG.md #2 before any history work)
- Media uploads go through the dashboard (stored on the VPS, not in git)
