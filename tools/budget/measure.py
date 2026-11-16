#!/usr/bin/env python3
"""Token spend from the local Claude Code transcripts (~/.claude/projects/**/*.jsonl).

  python3 tools/budget/measure.py                      # report for the current plan week
  python3 tools/budget/measure.py --week-start 2026-11-06T10:59Z
  python3 tools/budget/measure.py --sample 10 34 0 --h5-reset 2026-11-10T19:50Z
        # also append a ledger row: 5-hour %, weekly %, weekly Fable % and the
        # 5-hour window's resetsAt, all from get_usage (the window opened 5 h before it)

The plan percentages come only from the app (get_usage); this script supplies the
token side so the two can be calibrated against each other in ledger.csv.
Only this Mac's Claude Code is counted: claude.ai chat and other devices are not.
"""
import argparse, collections, csv, datetime as dt, glob, json, os, statistics, sys

ROOT = os.path.expanduser('~/.claude/projects')
HERE = os.path.dirname(os.path.abspath(__file__))
UTC = dt.timezone.utc

def parse(ts):
    return dt.datetime.fromisoformat(ts.replace('Z', '+00:00'))

def default_week_start(now):
    # the weekly window has reset on Fridays 10:59:59 UTC (seen 2026-11-10); override with --week-start
    d = now.replace(hour=11, minute=0, second=0, microsecond=0)
    while d.weekday() != 4 or d > now:
        d -= dt.timedelta(days=1)
    return d

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--week-start')
    ap.add_argument('--h5-reset')
    ap.add_argument('--sample', nargs=3, type=float, metavar=('H5', 'WEEK', 'FABLE'))
    a = ap.parse_args()
    now = dt.datetime.now(UTC)
    week0 = parse(a.week_start).replace(tzinfo=UTC) if a.week_start else default_week_start(now)
    h5 = (parse(a.h5_reset).replace(tzinfo=UTC) if a.h5_reset else now) - dt.timedelta(hours=5)
    seen = set()
    day = collections.defaultdict(collections.Counter)
    model = collections.defaultdict(collections.Counter)
    proj = collections.Counter(); sess = collections.Counter(); last5 = collections.Counter()
    for f in glob.glob(ROOT + '/**/*.jsonl', recursive=True):
        if os.path.getmtime(f) < week0.timestamp():
            continue
        p = f[len(ROOT) + 1:].split('/')[0]
        for line in open(f, errors='ignore'):
            if '"usage"' not in line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            m = d.get('message') or {}
            u, ts = m.get('usage'), d.get('timestamp')
            if not u or not ts:
                continue
            k = (m.get('id'), d.get('requestId'))
            if k in seen:
                continue
            seen.add(k)
            t = parse(ts)
            if t < week0:
                continue
            name = (m.get('model') or '?').replace('claude-', '')
            vals = dict(inp=u.get('input_tokens', 0), cw=u.get('cache_creation_input_tokens', 0),
                        cr=u.get('cache_read_input_tokens', 0), out=u.get('output_tokens', 0))
            model[name].update(vals); model[name]['n'] += 1
            day[t.astimezone().strftime('%m-%d %a')].update(vals)
            proj[p] += vals['out']; sess[d.get('sessionId') or f] += vals['out']
            if t >= h5:
                last5.update(vals)
    tot = collections.Counter()
    for c in model.values():
        tot.update(c)
    print('plan week from', week0.isoformat(), '— this Mac, Claude Code only')
    print('\nper day        out      cache-write  cache-read')
    for k in sorted(day):
        c = day[k]; print(f"{k}   {c['out']/1e3:7.0f}k  {c['cw']/1e6:8.1f}M  {c['cr']/1e6:8.0f}M")
    print('\nper model      calls     out      cache-write  cache-read')
    for k, c in sorted(model.items(), key=lambda x: -x[1]['out']):
        print(f"{k:14} {c['n']:5}  {c['out']/1e3:7.0f}k  {c['cw']/1e6:8.1f}M  {c['cr']/1e6:8.0f}M")
    print('\nper project (output)')
    for k, v in proj.most_common(8):
        print(f"{v/1e3:7.0f}k  {k[-58:]}")
    s = sorted(sess.values())
    if s:
        print(f"\nsessions this week: {len(s)}; output per session median {statistics.median(s)/1e3:.0f}k, "
              f"p75 {s[int(len(s)*.75)]/1e3:.0f}k, max {s[-1]/1e3:.0f}k")
    print(f"5-hour window: out {last5['out']/1e3:.0f}k, cache-write {last5['cw']/1e6:.1f}M, cache-read {last5['cr']/1e6:.0f}M")
    if a.sample:
        p5, pw, pf = a.sample
        path = os.path.join(HERE, 'ledger.csv')
        new = not os.path.exists(path)
        with open(path, 'a', newline='') as fh:
            w = csv.writer(fh)
            if new:
                w.writerow(['utc', 'pct_5h', 'pct_week', 'pct_week_fable', 'week_out', 'week_cache_write',
                            'week_cache_read', 'window5h_out', 'out_per_week_pct'])
            w.writerow([now.strftime('%Y-%m-%dT%H:%MZ'), p5, pw, pf, tot['out'], tot['cw'], tot['cr'],
                        last5['out'], round(tot['out'] / pw) if pw else ''])
        if pw:
            print(f"\nledger row added: 1% of the week ≈ {tot['out']/pw/1e3:.0f}k output tokens at this mix")
        if p5:
            print(f"                  1% of the 5-hour window ≈ {last5['out']/p5/1e3:.0f}k output tokens")

if __name__ == '__main__':
    main()
