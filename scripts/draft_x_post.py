#!/usr/bin/env python3
"""Draft one X (Twitter) post a day from the site's own data. Never posts anything.

Run by .github/workflows/x-draft.yml after the daily feed update. It reads
data/asleep.json (the three "While you were asleep" panels), picks the most significant
item that is new and has not been drafted before, and writes a draft for you to review.

    python3 scripts/draft_x_post.py --data data --out drafts            # write a draft
    python3 scripts/draft_x_post.py --data data --out /tmp/x --dry-run  # show it, write nothing

No network access, no API key, no third-party packages. It only reads and writes files.
"""
import argparse
import datetime as dt
import hashlib
import json
import pathlib
import re
import sys

SITE = 'https://whilereasonsleeps.com'
MAX_CHARS = 280            # counted conservatively: the full URL counts, although X counts any link as 23
MAX_AGE_DAYS = 7           # ignore items older than this (by the item's own date)
DUPLICATE_SIMILARITY = 0.6  # headlines this alike (0-1) count as the same story
HISTORY_KEEP = 500

# How much we trust the item's evidence. Statuses missing here are never drafted
# (for example "Disputed" and "Under investigation": too uncertain for a post).
STATUS_WEIGHT = {
    'Confirmed': 3, 'Official data': 3, 'Independently verified': 3, 'Peer-reviewed': 3,
    'Machine-checked': 2, 'Developer-reported': 2, 'Reported claim': 1,
}
# The wording that goes into the post, so the post never claims more than the site does.
STATUS_NOTE = {
    'Confirmed': 'Confirmed.',
    'Official data': 'Official data.',
    'Independently verified': 'Independently verified.',
    'Peer-reviewed': 'Peer-reviewed.',
    'Machine-checked': 'Machine-checked, not yet peer-reviewed.',
    'Developer-reported': "Developer's own report, not independently checked.",
    'Reported claim': 'Reported, not independently confirmed.',
}
# Tie-break between panels when scores are equal (higher wins). Edit to taste.
PANEL_WEIGHT = {'Consequence': 3, 'Incident': 2, 'Capability': 1}


def log(msg):
    print(msg, file=sys.stderr)


def words(text):
    return set(re.findall(r'[a-z0-9]+', text.lower()))


def similar(a, b):
    wa, wb = words(a), words(b)
    return len(wa & wb) / len(wa | wb) if wa and wb else 0.0


def url_key(url):
    return re.sub(r'^https?://(www\.)?', '', (url or '').strip().lower()).split('#')[0].rstrip('/')


def clean(text):
    # no @mentions or hashtags from source text, single spaces only
    return re.sub(r'\s+', ' ', (text or '').replace('@', '').replace('#', '')).strip()


def first_sentence(text):
    m = re.match(r'(.+?[.!?])(\s|$)', clean(text))
    return m.group(1) if m else ''


def load_json(path, default):
    try:
        return json.loads(pathlib.Path(path).read_text(encoding='utf-8'))
    except FileNotFoundError:
        return default


def candidates(data_dir, today):
    doc = load_json(pathlib.Path(data_dir) / 'asleep.json', {'rows': []})
    out = []
    for r in doc.get('rows', []):
        try:
            d = dt.date.fromisoformat(r['date'])
        except (KeyError, ValueError):
            continue
        age = (today - d).days
        if age < 0 or age > MAX_AGE_DAYS:
            continue
        status = r.get('status', '')
        if status not in STATUS_WEIGHT or not r.get('headline') or not str(r.get('url', '')).startswith('https://'):
            continue
        breakdown = {
            'evidence': STATUS_WEIGHT[status] * 10,
            'recency': max(0, MAX_AGE_DAYS - age),
            'concrete figure in headline': 2 if re.search(r'\d', r['headline']) else 0,
            'panel tie-break': PANEL_WEIGHT.get(r.get('panel'), 0),
        }
        out.append({'row': r, 'age': age, 'score': sum(breakdown.values()), 'breakdown': breakdown})
    out.sort(key=lambda c: (-c['score'], c['row'].get('panel', '')))
    return out


def seen_before(row, history):
    key, head = url_key(row['url']), clean(row['headline'])
    for h in history:
        if h.get('url_key') == key:
            return 'same source link already drafted on ' + h.get('drafted', '?')
        if similar(head, h.get('headline', '')) >= DUPLICATE_SIMILARITY:
            return 'headline too similar to one drafted on ' + h.get('drafted', '?')
    return ''


def build_post(row):
    panel = row.get('panel', '')
    head = clean(row['headline'])
    note = STATUS_NOTE[row['status']]
    lead = 'While you were asleep' + (f' ({panel.lower()}):' if panel else ':')
    extra = first_sentence(row.get('summary', ''))

    def assemble(h, ex):
        parts = [lead, h]
        if ex:
            parts.append(ex)
        parts += [note, SITE]
        return '\n\n'.join(parts)

    text = assemble(head, extra)
    if len(text) > MAX_CHARS:
        text = assemble(head, '')
    if len(text) > MAX_CHARS:  # headline is capped at 120 on the site, so this is only a safety net
        room = MAX_CHARS - len(assemble('', '')) - 1
        head = head[:room].rsplit(' ', 1)[0].rstrip(',;:') + '…'
        text = assemble(head, '')
    return text


def render(today, post, chosen, others, skipped):
    r = chosen['row']
    lines = [
        f'# X post draft: {today.isoformat()}', '',
        '**Status: DRAFT. Nothing has been posted.** Review it, copy the text, and post it yourself on X.', '',
        f'## Post ({len(post)}/{MAX_CHARS} characters, full link counted)', '',
        '```text', post, '```', '',
        '## Why this story', '',
        f'- Panel: {r.get("panel", "?")}. Status on the site: {r["status"]}. Item date: {r["date"]}.',
        f'- Score {chosen["score"]}: ' + ', '.join(f'{k} {v}' for k, v in chosen['breakdown'].items()) + '.',
        f'- Source to check before posting: [{r.get("source", "source")}]({r["url"]})', '',
        '## Other candidates', '',
    ]
    lines += [f'- {c["row"].get("panel", "?")}: {c["row"]["headline"]} (score {c["score"]})' for c in others] or ['- none']
    if skipped:
        lines += ['', '## Skipped', ''] + [f'- {name}: {why}' for name, why in skipped]
    lines += ['', '## Before you post', '',
              '- [ ] Open the source link and check the claim still holds.',
              '- [ ] Read the post aloud once: does it claim more than the source does?',
              '- [ ] Post it manually on X. Nothing here ever posts for you.', '']
    return '\n'.join(lines)


README = '''# X post drafts

One draft a day, written by `scripts/draft_x_post.py` from the site's own data. Nothing here is ever
posted automatically. Open `latest.md`, check the source link, copy the post and publish it yourself.

- `latest.md`: the newest draft
- `YYYY-MM-DD.md`: every draft, one file per day
- `history.json`: what has been drafted, used to avoid repeats (a story you skipped is not drafted again)
'''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', default='data')
    ap.add_argument('--out', default='drafts')
    ap.add_argument('--today', help='YYYY-MM-DD, for testing')
    ap.add_argument('--dry-run', action='store_true', help='print the draft, write nothing')
    args = ap.parse_args()

    today = dt.date.fromisoformat(args.today) if args.today else dt.datetime.now(dt.timezone.utc).date()
    out = pathlib.Path(args.out)
    hist_path = out / 'history.json'
    history = load_json(hist_path, [])

    if any(h.get('drafted') == today.isoformat() for h in history) and not args.today:
        log('A draft already exists for today. Nothing to do.')
        return 0

    skipped, fresh = [], []
    for c in candidates(args.data, today):
        why = seen_before(c['row'], history)
        if why:
            skipped.append((c['row'].get('panel', '?'), why))
        else:
            fresh.append(c)
    if not fresh:
        log('No new qualifying story, so no draft today.' + ''.join(f'\n  skipped {n}: {w}' for n, w in skipped))
        return 0

    chosen, others = fresh[0], fresh[1:]
    post = build_post(chosen['row'])
    if len(post) > MAX_CHARS or SITE not in post:
        sys.exit(f'Refusing to write a bad draft ({len(post)} characters).')
    doc = render(today, post, chosen, others, skipped)
    print(doc)

    if args.dry_run:
        log('Dry run: nothing written.')
        return 0
    out.mkdir(parents=True, exist_ok=True)
    (out / f'{today.isoformat()}.md').write_text(doc, encoding='utf-8')
    (out / 'latest.md').write_text(doc, encoding='utf-8')
    if not (out / 'README.md').exists():
        (out / 'README.md').write_text(README, encoding='utf-8')
    r = chosen['row']
    history.append({'drafted': today.isoformat(), 'panel': r.get('panel', ''), 'item_date': r['date'],
                    'headline': clean(r['headline']), 'url': r['url'], 'url_key': url_key(r['url']),
                    'post_sha': hashlib.sha256(post.encode()).hexdigest()[:12]})
    hist_path.write_text(json.dumps(history[-HISTORY_KEEP:], indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    log(f'Draft written to {out}/{today.isoformat()}.md')
    return 0


if __name__ == '__main__':
    sys.exit(main())
