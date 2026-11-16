# IORI MASTER — agenda and token budget process

Started 2026-11-10. The master thread is the session titled **IORI MASTER**; this file is what it and
the scheduled runner read first. Status: **phase 2 with small-night limits** since 2026-11-10: per pass at most 2 subagents (one
read-only on Haiku, one editing in a `master-run/<date>-<slug>` branch) and at most 3 `ASK` cards.
The caps are lifted in this file and in the runner's prompt once a night has run cleanly.

Companion files: `tools/budget/measure.py` (token side), `tools/budget/ledger.csv` (one row per sample),
`handoffs/master/daily/` (one report per runner pass), `handoffs/2026-11-06-agenda.md` (previous agenda).

---

## 1. Budget — what was measured on 2026-11-10, 16:43 CET

Plan: Max. Extra usage is off (and its 10 USD cap is spent), so a limit is a hard stop.

| Window | Used | Resets |
|---|---|---|
| 5-hour | 10% | 20:50 CET today (opened 15:50) |
| Weekly, all models | 34% | Fri 13 Nov 11:59 CET |
| Weekly, Fable | 0% | Fri 13 Nov 11:59 CET |

Token side (this Mac's Claude Code transcripts, plan week from Fri 6 Nov 11:59 CET):
4.50 M output, 21.6 M cache-write, 1 153 M cache-read, 99.6% of it Opus 5.5.

- By folder: Krutart 3.08 M (68%), code/iori 1.11 M (25%), aiblender 0.23 M, sourcesit 0.08 M.
- By day: Fri 2.75 M, Sat 0.47 M, Sun 0.06 M, Mon 1.46 M, Tue 0.48 M so far.
- 29 sessions; output per session: median 71 k, upper quartile 151 k, largest 1.81 M.

Calibration, **one sample each, to be firmed up by the ledger**:

- 1% of the week ≈ 132 k output tokens at the current mix (cache traffic included in that ratio).
- 1% of a 5-hour window ≈ 15 k output tokens, so a full window ≈ 1.5 M output ≈ **11–12% of the week**.
- A median session is worth about 0.5% of the week; an upper-quartile one about 1.1%.

What follows from it:

- Past pace is 8% of the week per day. Ending a week at 95% needs **13.6% per day**, about 1.2 full
  5-hour windows every day.
- This week: 61 points left to the 95% line in 2.8 days = 22% per day, about two full windows a day.
  That is not reachable from evenings alone; this week is for measuring.
- The 5-hour window is the binding limit, not the week. One evening can carry at most the rest of
  the window that is open at 17:00 plus the next one. Which window is open at 17:00 depends on when
  the day's first message was sent (the 07:55 Krutart digest opens the first one).
- Krutart work draws on the same account. The filler has to treat it as spend it does not control.

## 2. The pacing rule

Sampled at each runner pass (`get_usage`, then `measure.py --sample`):

```
line(t)   = 95% × (time since week reset ÷ 7 days)      the straight line to 95% at reset
gap       = line(end of tonight's session) − weekly % used now
window    = (100 − 5-hour % used) − interactive reserve   what the open window can still take
spend now = min(gap, window ÷ 100 × 11.6)                 in points of the week
sessions  = spend now ÷ 0.8                               0.8 = mean points per filler session, from the ledger
```

Because the line is recomputed from the current reading each time, a day that Krutart or iori spends
heavily shrinks the gap by itself, and a quiet day grows it. A second pass later in the evening
(after the window resets) repeats the rule against the fresh window.

Open parameters (section 5): end of session hour, interactive reserve, whether a morning pass exists.

## 3. The runner — phases

**Phase 1, now.** Scheduled task `iori-master-runner`, daily 17:05 while the app is open. It samples the
budget, appends the ledger, scans the projects, checks every open item against the session list and
the worktrees, and writes `handoffs/master/daily/YYYY-MM-DD.md`: budget table, the gap, the queue it
*would* start, and the items that need iori. It starts nothing and edits nothing else.

**Phase 2, after the decisions in section 5.** The runner starts sessions:

- *Needs a choice or a discussion* → a session that reads the project, lays out the options with a
  recommendation and stops there, waiting for iori. Titled `ASK · <project>: <question>`.
- *Clear, safe, unowned* → a work session on Opus 5.5 in its own worktree, titled `RUN · <project>: <task>`.
- *Mechanical and large* (test matrices, docs sweeps, audits, lint-style passes) → Sonnet 5.5 or Haiku 5.5.
- *Needs a plan first* → planning stays in the Fable master thread; the plan is handed to Opus sessions.

**Phase 3.** A second pass after the evening window reset, and a weekly review on Friday after 12:00
that compares the week's end reading with 95% and retunes the two constants.

**Settled by the probe of 2026-11-10** (`daily/probe-2026-11-10.md`): a session opened by the scheduler
has no `start_session` tool at all. It has `spawn_task`, which leaves a card iori clicks to start a
session, and it runs on Opus 5.5. So phase 2 has two channels:

- **Unattended spend** happens inside the runner's own session, through subagents: one per RUN or
  research item, each in its own worktree and branch, on the model the item calls for. The runner
  collects their reports into the daily file. These are not separate conversations; what iori reviews
  is the branch and the report. Not yet tested: that subagents and worktree isolation work in a
  scheduled run, and that the run does not pause for approvals when nobody is there.
- **Conversations for iori** (`ASK` items, and any RUN item better steered by hand) are left as cards.
  Each card carries the full brief; nothing runs until iori clicks it.

The master thread can start real sessions directly, but only in a turn iori began.

## 4. Rules that keep it from doing damage

- **No duplicates.** Before queueing an item: `list_sessions` (title, folder, last activity, running),
  `git worktree list`, `git log` since the item was written, and the project's own HANDOFF/PLAN. An item
  with a session active in the last 7 days belongs to that session; the runner adds a note there, at most.
- **One writer per set of files.** Every `RUN` session gets its own worktree and branch. The site track's
  files (`site.py`, `pages.meta.json`, generated regions, `dash/`, `api/`) take one session at a time.
- **Never unattended:** push, deploy, `server_setup.sh`, anything on the VPS, deleting branches or
  worktrees, sending mail or messages, Blender or GPU renders, anything under Krutart or other client
  folders, `required.md`, `splats/`.
- **Results land as branches** with a three-line report. Merging is the master thread's job, with iori.
- **Stop conditions:** 5-hour window above 85%, weekly above the line, or more than the agreed number
  of sessions running at once.

## 5. Decisions

Decided by iori, 2026-11-10:

- **Scope.** This repo first. Other folders are added one at a time as iori names them; each gets a
  line in the list below and from then on is scanned and scheduled like the rest.
  Folders in scope: `/Users/iori/Desktop/code/iori`.
- **Session hours.** The evening ends between 01:00 and 02:00; the rule uses **01:00**. From about
  **midnight** the machine often runs on its own: after 00:00 the interactive reserve drops to zero.
- **Interactive reserve.** 30% of the open 5-hour window before midnight.
- **Concurrency.** 3 sessions at once. It may rise to 5 on a day the weekly reading is more than
  10 points under the line, and only for sessions that do not render, build natively or drive a browser.
- **Empty queue → research.** When the RUN queue is shorter than the gap, the rest goes to research
  sessions: one topic each, read-only on the repo, ending in a brief under `handoffs/master/research/`.
  Topics come from the projects' own open questions (BACKLOG, the plans' "open questions", the paper
  series) and from iori's bucket list (`handoffs/master/BUCKET.md` — not written yet, iori sends it).
- **Review by branch.** Every RUN session works in its own worktree on its own branch and stops there.
  Nothing reaches `main` until iori has looked at it in the master thread.

Still open:

1. **Whose budget.** Assumed: the whole account to 95%, Krutart counted as spend the filler does not
   control. Say so if the iori projects should have a fixed share instead.
2. ~~Permission mode for RUN sessions~~ — decided 2026-11-10: **branch-only**. A RUN session edits and
   commits freely inside its own worktree branch (started in Auto mode, so no allowlist file is needed);
   push, deploy, ssh, deletions and anything outside the worktree stay forbidden by its brief.
3. **A morning pass**, so a second 5-hour window is used on days with a large gap.

## 6. Agenda — 2026-11-10

Carried from the 6 Nov agenda and corrected by the commits and sessions since. Not yet re-verified
item by item; the first runner pass does that.

### iori's agenda (hand-drawn list, 2026-11-14) — the priority order from here on

iori sent a hand-drawn list on 2026-11-14; it sets the order. Each row below is matched to what already
exists. **new** means it is not in any plan yet and needs one sentence from iori before it can be planned.

| # | iori's item | What exists | State / next |
|---|---|---|---|
| 1 | **Iris paper** | 0.5 *Drawing an Iris* live (758dfb8); 0.4 *Growing an Iris* hidden on `claude/iris-flydown-*` | 0.4 waits for the fly-down to settle; merging main into the branch conflicts in pages.meta.json + papers/series.py (keep both) |
| 1a | ↳ Video | App reels series (31 Oct, `projects/<app>/reel`, Blender finish); only MOSHINE has a concept (blinks) | not started for Iris |
| 2 | **Memories Blog** | nearest: timeline (iori.me/timeline.html) and BACKLOG #5 blog engine for more artists | **new** — what it is, where it lives |
| 2a | ↳ Fractals v1.2? | fractal engine live; leftovers: touch for collage sites, MP4/WebM export, narrow-screen ring (fractal-engine/DESIGN.md) | v1.2 not defined; the leftovers are the candidate scope |
| 3 | **Fractals manual text** | fractal-engine/DESIGN.md and paper 0 exist; no user manual | **new** |
| 4 | **3DIE publishing** | `publishing/PLAN.md` (untracked draft, 9 Nov); papers 0–0.3 (+0.5) live | next: author → project nav, passive timestamps; open questions at the end of the plan are iori's |
| 5 | **Corporate sites generator** → Moises, Domy, Školy, Sources | nothing in this repo; a `~/Desktop/work/sourcesit` project exists | **new** — one generator for four clients? what are Moises and Sources? needs a brief |
| 6 | **Lens tweaks** → Launch, Publish | lens glass v2 at `~/Desktop/code/lens glass` (3 looks, `--still` harness) | the look and hotkey unseen live; no launch/publish plan yet |
| 7 | **Data Machine** (MOSHINE) | queue: FX contraction fixes, cache I/O worker, mask handles, M9b docs; Safari/Firefox QA | ready, no decision needed; mind the two checkouts (data_moshine dev vs iori/moshine live) |
| 8 | **Spider Web** | Lili web rebuild, Oct 2026 (bead-on-thread water, ray-traced drops, LW.drive rig) | the work is **uncommitted**; launch unknown — commit it before anything else touches it |
| 9 | **Texty publish** | not in any plan | **new** — which texts, where |
| 10 | **Video** → Lili, Podcast, Terapie | only the app reels exist | **new** — one line each |

**In the plans but not on iori's list** (kept, lower priority unless iori says otherwise):
- Running or waiting for review on branches: Iris fly-down (most of the effort; see the in-flight table), Jaro Vrba
  board (owner mode 781de9f), Petri (infinite world, microscope, fluorescence cfe42a0, full-world spawn 2ee1533),
  Audio DAW (MATRIX 103/110), OG share images (42b6058; 4 weak cards), Silviculture paper 0.3.
- Planned, not started: shop splat viewer (4 questions open), Timeline P3 leftovers, icons + loader designer,
  sitemaps refreshed with the next site deploy (stale lastmods only), new SEO audit data on main uncommitted.
- Waiting on iori: tennis PeerJS + TURN self-host, iori.me landing (BACKLOG #3), 4D splats (BACKLOG #9),
  SoundCloud → Spotify push, Sýkora mail of 19 Oct, Mac migration (new drive).

### In flight (owned by a session; do not duplicate)

Disk: 12 Nov the first starts of the four sessions below failed at 2.8 GB free (a worktree needs 5.4 GB free). iori approved removing 11 clean idle worktrees (branches kept) → 21 GB free. Check `df -h /` before batch starts.

| Project | Session | State |
|---|---|---|
| Fractal engine | Fractal engine: next stretch after shading (running), finishing touches | b0a9549 static start, stacked figures; touch for collage sites, MP4/WebM export, narrow-screen ring still listed |
| Silviculture paper 0.3 | Silviculture research and documentation (10 Nov) | P1–P5 live; next: Earth/InfiniteDiffusion tiles through measureGround |
| 3die publishing | — (`publishing/PLAN.md`, untracked draft of 9 Nov) | papers 0–0.3 live; author → project nav and timestamps next; open questions in the plan |
| Icons and loaders | Icon design and loading animations (9 Nov) | Pupil variant e17a623; two previews untracked; loader designer not started |
| Mac migration | iMessage backup and MacBook migration (9 Nov) | waiting on the new drive |
| FAMU CAS hand-in | three sessions in `~/Desktop/aiblender` (10 Nov) | outside this repo |
| Iris fly-down + bioprint | Iris fly-down (`local_17de600b…`, branch `claude/iris-flydown-*`) | live 2f390ec (fly-down public on desktop, off on touch devices since b8b601c; thicker ropes). Branch (not pushed): rope tiers + forks, rims, field probe → Blender (landscape analysis steps 1–2), comb fix dc4b073, band packing 60 levels (safe to release after the 9-box suite), bricks 8377c70 + whole-view Render bake 0d2bf83. Rooting off on the branch, never on live. Only Iris engine writer; releases go through the master's deploy on iori's word |
| Jaro Vrba board | Jaro Vrba board: phase B engine (`local_152035a6…`, 12 Nov) | phase B on PLAN defaults (assumed answers in §7); no `api/`, no site files |
| Petri | Petri P2 (`local_1dae6179…`, 12 Nov) | growth substeps + CG warm start; `petri/` only |
| Audio | Audio MATRIX re-run (`local_44ac2bdc…`, 12 Nov, Sonnet) | report only |
| Site OG cards | Site: OG share images (`local_eca5b0c3…`, 12 Nov, Sonnet) | BACKLOG #7; the site-track writer for now |

### Movable without a decision (the runner's candidate queue)

| Project | Item | Size | Model |
|---|---|---|---|
| MOSHINE | FX contraction fixes; cache I/O worker; mask handles; M9b docs | M–L | Opus |
| MOSHINE | Safari/Firefox QA pass | M | Sonnet |
| Petri | P2 growth substeps (D 1.92 vs 1.71), CG warm start | L | Opus |
| Iris engine | 1b remainder | L | Opus |
| Timeline | P3 leftovers: `module` entry kind, link unfurl, OG stubs per entry | M | Opus |
| Site | OG share images per page (BACKLOG #7) | S–M | Sonnet |
| Audio | re-run MATRIX non-device rows after the last changes | S | Sonnet |
| Housekeeping | eight worktrees, two on detached HEAD: report which are merged and safe to remove | S | Haiku |
| Housekeeping | `papers/` and `tools/` against the deploy excludes | S | Haiku |

### Needs a plan first (planned in the master thread, then handed to work sessions)

**Shop splat viewer** — asked by iori 2026-11-10: a simple, fast Gaussian-splat view in the 3die.fr shop
for all the scans, with compression, on WebGPU with a WebGL fallback. Supersedes the viewer half of
BACKLOG #1. What already exists: 40 scans as `.ksplat` in local `splats/` (2.6 GB, untracked) and as
SPZ v4 in commit `fd60c39` (0.64 GB, about 15 bytes per splat); the Sept 2026 research (Luma SH is empty and
can be dropped, 27% of splats near-transparent; renderer bake-off rig in `tools/splat-rig/`); the Sept
decision for an own bare WebGPU core with a WebGL2 twin and an own chunked format near 10–12 bytes per
splat. Open before planning: where in the shop, which scans, where the files are hosted, own renderer
or PlayCanvas for the first version. Not to be started unattended.

**Iris engine — fly down to the surface** — asked by iori 2026-11-11. Three linked pieces, none of which
may change the current fit:
1. *Detail amplification.* A recursive, fractal, erosion-like pass that adds finer structure on top of
   the photo's existing pixel detail, in polar space, steered by everything already fitted (strand
   directions and vectors, layers, crypts, collarette). Erosion is the first candidate; other
   algorithms are to be researched and compared. From afar the eye must stay photorealistic and
   identical to today's picture: the new detail only appears below the photo's own resolution.
2. *Progressive sparse texture.* Detail is computed where the camera or raycast looks, at the
   resolution that view needs, and cached in a sparse, subdividing texture (finer tiles only where
   visited), so resolution unlocks continuously from the normal zoom down to a walk on the surface.
3. *Giant render.* The cached detail can be exported as one large image at the finest resolution the
   user reached.
4. *Growth-ordered rendering.* The detail fills in from the centre of the viewport (where the raycast
   lands) outward, along a space-filling spiral as the old Hilbert-spiral renderers did, but organic:
   it should read like an iris being grown or printed cell by cell in the manner of Neri Oxman's
   pigment work, following the anatomy as it spreads, not like tiles popping in.
Order of work, set by iori: research first (algorithms, then optimisation and a performance plan),
and only then the discussion with iori; no building before that discussion.

Decided by iori 2026-11-11: **the photo's pixel noise is the seed** — the pass consumes it, so that
the noise turns into structure and no longer reads as noise — **but the result must adhere to the
detected anatomy** (strands, layers, crypts, collarette and their directions); the anatomy constrains
and shapes, the noise only seeds. This narrows the 2026-09-28 rule (no photo noise in displacement):
raw noise still never goes into the relief, only noise that the pass has turned into
anatomy-following structure. Belongs to the Iris track (`iris-engine/HANDOFF.md`, spec,
study/13); starts with a research and design study, not code. Not to be started unattended.

**In flight since 2026-11-11** — the brief is `iris-engine/study/17-surface-detail.md` (branch
`claude/master-research-iris-surface-e9a924`). iori accepted the master's answers to its nine questions:
seed field in a side file; close up, the 6 µm photo-grain octave is replaced (toggle to compare);
micro-height below 5 µm in its own layer; a floor near 1 µm; polar-strip giant render (visited areas at
the reached resolution); detail stays grown via the cache; cascade primary, by-example fallback; the phone
is not a walk target; sheet and crypt floors first, strand detail after the traced-strand renderer work.
iori added a **dynamic light** option (moving key light plus natural fill; off = today's look) and asked
for experiments on eye close-ups first, then a working zoom-and-walk prototype. All of it, including the
1b remainder, runs in the master-style session "Iris fly-down" (`local_17de600b-b735-4cd2-8cf5-17394d47f060`,
branch `claude/iris-flydown-*` cut from the research branch). Remove the 1b row above from the queue.

**Jaroslav Jaro site + Vrba board** — asked by iori 2026-11-10. jaroslavjaro.cz is the sculptor's site
iori built on Glitch (the live copy is an HTTrack mirror of `jarojaro.glitch.me` from May 2024: index,
sochy, výstavy, plenery, kontakt); its "Vrba" link opens a separate board app at
`http://docker1.zcom.cz:8080/`. No source is in this repo. Goal: mirror and analyse everything, then
rebuild from scratch — the Vrba board at Excalidraw quality (visitors' signatures visible, the board asks
for a name), set in a small painted nature map with a pond, paths and landmarks that people drag things
between, composed from the site's own images and GIFs plus iori's drawing — and put it hidden on 3die.fr
for the owner to review. One session does analysis and plan first, then builds on its branch; review and
deploy happen from the master thread. Session: "Jaro: analyse jaroslavjaro.cz and plan the Vrba rebuild".

Closed, do not queue again: **the 3die.fr HDR** (`assets/3dieMainBckg.hdr`). It is the visible backdrop
and the focal point of those pages; iori rejected lowering its resolution on 2026-11-10. The branch
`claude/master-run-hdr-shrink-41081e` is rejected and not to be merged.

### Needs iori first (each becomes an `ASK` session in phase 2)

- Publishing: the open questions at the end of `publishing/PLAN.md`.
- Tennis: self-host PeerJS + TURN on the VPS.
- Landing (BACKLOG #3): catalog.html or web.html as the iori.me index.
- 4D splats (BACKLOG #9): research pass, then the five questions.
- Blog engine for more artists (BACKLOG #5): wanted or not.
- Release distribution: resume the SoundCloud → Spotify push.
- Iris outreach: the Sýkora mail of 19 Oct, sent or not.
- Fractal engine tab mark; Lens GLASS look and hotkey unseen live; Feedback on a real Windows PC.

### Only iori

Audio device rows (S12–S17, R9, W6, X1–X7); Petri phone probe and the Dryad set; Kalivoda link to
Lukáš; Instagram export for the timeline; MOSHINE moshed screenshots and the checkout drift check;
icons on a real phone; `www` DNS records; two phones for tennis; reel footage.

### Parked by design

Splat app remake (#1), git history rewrite (#2), Bandcamp (#4), Nature engine (#8), Soulmake,
shoulder hanger, aiblender mineral lab.

---

## 7. The harness — how it is put together, and how to move it

Written 2026-11-11 so the whole arrangement can be rebuilt on another computer from this repository.
A session that has never seen the master thread should be able to carry on from this section alone.

### 7.1 The parts

| Part | What it is | Where it lives | In git? |
|---|---|---|---|
| Master thread | A pinned session titled **IORI MASTER**, on the planning model (Fable). Holds the agenda, takes iori's requests, plans, starts work sessions, reviews their branches, merges and deploys with iori. | The Claude desktop app, on one computer | no (rebuilt from this file) |
| This file | Process, pacing rule, decisions, agenda | `handoffs/master/MASTER.md` | yes, once committed |
| Daily reports | One file per runner pass | `handoffs/master/daily/` | yes |
| Research briefs | One file per research session, each on its own branch until merged | `handoffs/master/research/` | on branches |
| Budget tools | `measure.py` (tokens from local transcripts) and `ledger.csv` (samples of plan % against tokens) | `tools/budget/` | yes |
| Runner | Scheduled task `iori-master-runner`, daily 17:05 (dispatched about 17:19), runs only while the app is open | `~/.claude/scheduled-tasks/iori-master-runner/SKILL.md`; copy kept in `handoffs/master/runner/` | the copy, yes |
| Probe | Ad-hoc scheduled task `iori-master-probe` (answered 2026-11-10; kept as a record) | same, copy in `handoffs/master/runner/` | the copy, yes |
| Memory | Claude's notes about iori and the projects, loaded into every session in this folder | `~/.claude/projects/-Users-iori-Desktop-code-iori/memory/` | **no** |
| Work sessions | `RUN · …`, `RESEARCH · …`, `ASK · …`, each in its own worktree under `.claude/worktrees/` on a `claude/master-*` branch | the app + local git | branches are **local only** until pushed |

### 7.2 How work flows

1. iori tells the master thread what is wanted, or the runner's daily report proposes a queue.
2. The master thread writes the item into section 6 and decides its kind: **plan first** (large, visual
   or architectural: research and a plan before any code, then a discussion with iori), **RUN**
   (clear and safe), **ASK** (needs iori's choice), **research** (when the queue runs short).
3. The master thread starts sessions, in a turn iori began. Each gets a full brief (task, files, what
   done looks like, the never-list from section 4), its own worktree and branch, Auto permission mode,
   and the model the work calls for: Opus 5.5 for design and engine work, Sonnet 5.5 or Haiku 5.5
   for mechanical passes. Planning and review stay on Fable in the master thread.
4. A session ends with a short report. The master thread then checks the branch itself (commits,
   files touched, that `main` is untouched, that nothing was pushed) before telling iori anything,
   and says plainly what it did not verify.
5. iori reviews in the master thread. Merging, pushing and deploying happen there, with iori.
6. A large project gets its **own master-style thread** once its plan exists (the fractal engine has
   one; the Iris fly-down stretch gets one when its brief is in). That thread plans, starts and merges
   its own side sessions; the IORI MASTER thread only tracks it on the agenda. Work that touches the
   same files as such a stretch (for Iris: the "1b remainder") runs inside that thread, not beside it.

### 7.3 What the app allows and refuses (found by testing, 2026-11-10)

- A session opened by the scheduler has **no `start_session`**. It can leave cards (`spawn_task`) and
  can use subagents. So unattended work is done by the runner's subagents; real sessions are started
  from the master thread while iori is there.
- In Auto mode the safety classifier **refuses creating or running a scheduled task whose job is to
  start sessions**. iori switches the thread to manual for those calls, or presses Run now in the app.
- A scheduled run uses the app's current default model (the first runner pass ran on Fable and spent
  Fable weekly budget). Pin the runner's model by editing the task in the app.
- The runner task is saved in Auto mode. A task created while the thread is on manual is saved with
  no mode and may pause for approvals.
- `get_usage` gives the plan percentages; only this computer's Claude Code transcripts are counted by
  `measure.py`.
- Sessions stop when the computer sleeps.

### 7.4 Lessons so far

- The 5-hour window binds before the week does, and short context-heavy sessions cost window without
  producing output. Five small sessions moved the week by about 2 points; closing the gap needs
  fewer, larger tasks.
- "This asset is large" is not a safe unattended task when the asset is visually central (the 3die
  HDR). Anything that changes how a page looks is an ASK.
- A task list left with pending items does not mean unfinished work; a session's last report and its
  branch are the truth. Old "not merged" reports go stale once a later session merges the branch.
- Untracked files in the main checkout are the one thing a stray session could destroy for good.
  Commit the master files.

### 7.5 Moving to another computer

Before leaving this one:

1. Commit `handoffs/master/` and `tools/budget/` on `main` and push.
2. Push every branch still under review, or they stay behind: on 2026-11-11 these were
   `claude/jaro-vrba-1d9ddd`, `claude/master-run-timeline-p3-b4ca1c`,
   `claude/master-run-deploy-audit-cd0d2a`, `claude/master-research-4d-splats-923997`,
   `claude/master-research-peerjs-turn-45b110`, `claude/master-research-iris-surface-e9a924`
   (and the rejected `claude/master-run-hdr-shrink-41081e`, which can be dropped).
   The Jaro mirror's pictures (315 MB) are gitignored: re-fetch them from `jaro/reference/MANIFEST.md`.
3. Copy the two folders that are not in git: `~/.claude/projects/-Users-iori-Desktop-code-iori/memory/`
   and `~/.claude/scheduled-tasks/`. Also `splats/` (2.6 GB, untracked) if splat work continues.
4. Session transcripts (`~/.claude/projects/**.jsonl`) do not need to move; the ledger carries the
   calibration. Conversations themselves do not transfer between computers.

On the new one:

1. Clone the repository to the **same path** if possible (`~/Desktop/code/iori`): the memory folder's
   name is derived from the path, so a different path or user name means renaming the memory folder
   to match (`~/.claude/projects/<path with slashes as dashes>/memory/`).
2. Put the memory folder and `scheduled-tasks/` back. If the scheduled tasks do not appear in the
   app, recreate them from `handoffs/master/runner/*.SKILL.md` (schedule `5 17 * * *`, Auto mode,
   model pinned), with the thread on manual.
3. Open a session in the repository, title it IORI MASTER, pin it, and have it read `AGENTS.md`, this
   file and the newest daily report. It then continues from section 6.
4. Run `python3 tools/budget/measure.py` once; the first ledger rows on the new computer start a new
   calibration, since only local transcripts are counted.
5. Both computers draw on the same plan limits. Run the runner on one of them only.

### 7.6 Next discussion (planned with iori for the days after 2026-11-11)

Task planning and development of the harness itself: whose budget the filler aims at, a morning
pass, lifting the small-night caps, pinning the runner's model, fewer and larger tasks, the folders
to add to the scope, and how project master threads report back to this one.
