#!/usr/bin/env python3
"""Check the site's data files before they are published.

Run from the repository root:  python3 scripts/check_data.py
Exits with code 1 and lists every problem if anything is wrong, so a bad
update is never committed.
"""
import datetime as dt
import json
import pathlib
import re
import sys

DATA = pathlib.Path(__file__).resolve().parent.parent / 'data'

CATEGORIES = {
    'Loss of life',
    'AI-assisted cyberattack', 'Autonomous-agent security incident', 'Fraud and impersonation',
    'Misinformation and manipulation', 'Data leakage and privacy breach', 'AI system failure',
    'Physical-world or robotic incident', 'Safety and alignment failure',
}
MODES = {
    'Human used AI as a tool', 'AI acted autonomously', 'AI malfunction or failure',
    'Attack on an AI system', 'AI-enabled, autonomy not established',
}
KINDS = {'Incident', 'Advisory', 'Report'}

# Fields every row must have (non-empty), by file.
REQUIRED = {
    'incidents': ['id', 'date', 'kind', 'title', 'summary', 'url', 'source', 'basis'],
    'wire': ['title', 'url'],
    'voices': ['id', 'date', 'name', 'role', 'kind', 'gist', 'source', 'url'],
    'models': ['id', 'date', 'name', 'lab', 'access', 'url'],
    'capability': ['id', 'metric', 'date', 'model', 'value', 'url'],
    'metrics': ['key', 'name', 'better'],
    'adoption': ['id', 'series', 'date', 'value', 'source', 'url'],
    'incident_rates': ['id', 'series', 'value', 'source', 'url'],
    'measures': ['id', 'measure', 'value', 'source', 'url'],
    'asleep': ['id', 'panel', 'date', 'headline', 'summary', 'what', 'why', 'status', 'basis', 'source', 'url'],
}
NEEDS_ID = ({k for k, v in REQUIRED.items() if 'id' in v} | {'metrics'}) - {'measures'}  # measures hold a before and an after row per id
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}')

problems = []


def bad(file, row, msg):
    rid = row.get('id') or row.get('key') or row.get('title') or '?'
    problems.append(f'{file}.json [{str(rid)[:60]}]: {msg}')


tomorrow = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).date().isoformat()

for name, fields in REQUIRED.items():
    path = DATA / f'{name}.json'
    if not path.exists():
        problems.append(f'{name}.json is missing')
        continue
    try:
        doc = json.loads(path.read_text(encoding='utf-8'))
    except ValueError as e:
        problems.append(f'{name}.json is not valid JSON: {e}')
        continue
    rows = doc.get('rows') if isinstance(doc, dict) else None
    if not isinstance(rows, list):
        problems.append(f'{name}.json has no "rows" list')
        continue
    if name != 'wire' and not rows:
        problems.append(f'{name}.json has no rows')
    seen = set()
    for r in rows:
        if not isinstance(r, dict):
            problems.append(f'{name}.json has a row that is not an object')
            continue
        for f in fields:
            if r.get(f) in (None, ''):
                bad(name, r, f'missing "{f}"')
        key = r.get('id') or r.get('key')
        if name in NEEDS_ID and key:
            if key in seen:
                bad(name, r, 'duplicate id')
            seen.add(key)
        url = r.get('url')
        if url and not re.match(r'^https?://[^\s]+$', str(url)):
            bad(name, r, f'bad link {url!r}')
        d = r.get('date')
        if d not in (None, '') and name != 'wire':
            if not DATE_RE.match(str(d)):
                bad(name, r, f'bad date {d!r}')
            elif str(d)[:10] > tomorrow:
                bad(name, r, f'date {d} is in the future')
        if name == 'incidents':
            if r.get('kind') not in KINDS:
                bad(name, r, f'unknown kind {r.get("kind")!r}')
            if r.get('kind') == 'Incident':
                if r.get('category') not in CATEGORIES:
                    bad(name, r, f'unknown category {r.get("category")!r}')
                if r.get('ai_mode') not in MODES:
                    bad(name, r, f'unknown AI role {r.get("ai_mode")!r}')
                if r.get('severity') not in (1, 2, 3, 4):
                    bad(name, r, f'severity must be 1-4, got {r.get("severity")!r}')
            elif r.get('severity') is not None:
                bad(name, r, 'advisories and reports are not rated for severity')
        if name == 'metrics' and r.get('status') != 'unavailable' and not r.get('unit'):
            bad(name, r, 'missing "unit"')
        if name in ('capability', 'adoption', 'incident_rates') and not isinstance(r.get('value'), (int, float)):
            bad(name, r, f'value must be a number, got {r.get("value")!r}')
        if name == 'voices' and r.get('quote') and len(str(r['quote']).split()) > 25:
            bad(name, r, 'quote is longer than 25 words; paraphrase it in "gist" instead')

if problems:
    print(f'{len(problems)} problem(s) found:')
    for p in problems:
        print(' -', p)
    sys.exit(1)
print('All data files look good.')
