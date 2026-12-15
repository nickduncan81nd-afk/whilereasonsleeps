#!/usr/bin/env python3
"""Refresh the three "While you were asleep" panels (Capability, Consequence, Incident).

Run by .github/workflows/update-feeds.yml. For each panel it asks Claude, with live web
search, whether a newer development meets that panel's test. A new item replaces the old
one only if it passes every check below; otherwise the old item stays with its own date.

    python3 scripts/update_feeds.py            # update data/asleep.json
    python3 scripts/update_feeds.py --dry-run  # show what would change, write nothing

Needs the ANTHROPIC_API_KEY environment variable. Optional: FEEDS_MODEL.
"""
import argparse
import datetime as dt
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
MODEL = os.environ.get('FEEDS_MODEL', 'claude-sonnet-5-5')
SEARCH_TOOL = os.environ.get('FEEDS_SEARCH_TOOL', 'web_search_20250305')
PANELS = ['Capability', 'Consequence', 'Incident']

STATUSES = ['Confirmed', 'Reported claim', 'Machine-checked', 'Independently verified', 'Developer-reported',
            'Peer-reviewed', 'Official data', 'Under investigation', 'Disputed']

LIMITS = {'headline': 120, 'summary': 340, 'what': 460, 'why': 340, 'basis': 150, 'source': 90}

RULES = {
    'Capability': (
        'A newly demonstrated or measured AI capability: a benchmark or evaluation result, a research '
        'result, or a task AI has done that it could not before. Prefer a primary source (the lab\'s '
        'paper or post, an independent evaluator such as Epoch AI, METR or a university). Say plainly '
        'whether the result was independently checked or is the developer\'s own report. Report what was '
        'observed, never what is predicted.'),
    'Consequence': (
        'A real-world effect of AI on people, work, the economy or institutions that has already '
        'happened: layoffs a company attributes to AI, a regulator\'s decision, a court ruling, official '
        'statistics. Prefer the company statement, the filing, the regulator or official data. If AI is '
        'only one of several reasons given, say so. Never report forecasts or opinion pieces.'),
    'Incident': (
        'A security event, harm or failure involving AI that has already happened: AI-enabled attacks, '
        'fraud, data leaks, AI system failures. Prefer the victim\'s or investigator\'s own report '
        '(a vendor\'s threat research, a regulator, a court, a government agency). State who established '
        'the AI\'s role. Do not include lawsuits that only allege harm.'),
}

SYSTEM = (
    'You maintain one panel of a public AI-observatory website, whilereasonsleeps.com. Accuracy matters '
    'more than novelty: a wrong or overstated item damages the site. Use web search to find the most recent '
    'development that meets the panel\'s test, check it against its primary source, and report it plainly. '
    'Write in plain British English for a general reader, with no hype and no estimates. Do not invent '
    'anything: every claim must come from a page you actually found. Reply with a single JSON object and '
    'nothing else.')

PROMPT = """Today is {today} (UK).

PANEL: {panel}
TEST: {rule}

CURRENT ITEM (keep it unless something newer qualifies):
  date: {cur_date}
  headline: {cur_headline}
  link: {cur_url}

OTHER PANELS' CURRENT HEADLINES (do not repeat these stories):
{others}

{extra}
Search for a development from the last 7 days that meets the test and is newer than the current item.
Decide:
- If nothing newer clearly qualifies, or you cannot confirm it against a primary or reliable source, reply:
  {{"decision": "keep", "reason": "<one short sentence>"}}
- Otherwise reply:
  {{"decision": "replace", "item": {{
     "date": "YYYY-MM-DD (when it happened or was published)",
     "headline": "<= {h} characters, states what happened",
     "summary": "exactly two sentences, <= {s} characters",
     "what": "what happened, 2-3 sentences, <= {w} characters",
     "why": "why it matters and what is NOT yet known, <= {y} characters",
     "status": "one of: {statuses}",
     "basis": "<= {b} characters: what the status rests on, e.g. who checked it",
     "source": "<= {src} characters: the publisher or person",
     "url": "https link to the page you found, exactly as it appeared in your search results",
     "ref": "{ref_hint}"}}}}
"""


def log(msg):
    print(msg, flush=True)


def today_utc():
    return dt.datetime.now(dt.timezone.utc)


def load(name):
    return json.loads((DATA / f'{name}.json').read_text(encoding='utf-8'))


def result_urls(content):
    """Every URL that appeared in the web-search results of a response."""
    urls = set()
    for block in content:
        if getattr(block, 'type', '') == 'web_search_tool_result':
            body = getattr(block, 'content', None)
            if isinstance(body, list):
                for hit in body:
                    u = getattr(hit, 'url', None) or (hit.get('url') if isinstance(hit, dict) else None)
                    if u:
                        urls.add(u)
    return urls


def final_text(content):
    return ''.join(getattr(b, 'text', '') for b in content if getattr(b, 'type', '') == 'text')


def parse_json(text):
    dec = json.JSONDecoder()
    for m in re.finditer(r'\{', text):
        try:
            obj, _ = dec.raw_decode(text[m.start():])
        except ValueError:
            continue
        if isinstance(obj, dict) and 'decision' in obj:
            return obj
    raise ValueError('no JSON decision in the reply')


def ask(client, panel, rows, incidents):
    cur = next(r for r in rows if r['panel'] == panel)
    others = '\n'.join(f'  - {r["headline"]}' for r in rows if r['panel'] != panel) or '  (none)'
    extra, ref_hint = '', ''
    if panel == 'Incident':
        recent = sorted((r for r in incidents if r.get('kind') == 'Incident'), key=lambda r: r['date'], reverse=True)[:12]
        extra = ('If the incident is already in the site\'s log, use that id as "ref". Recent log entries:\n' +
                 '\n'.join(f'  {r["id"]}: {r["date"][:10]} {r["title"]}' for r in recent) + '\n')
        ref_hint = 'id from the log above if it is the same event, otherwise empty'
    prompt = PROMPT.format(today=today_utc().date().isoformat(), panel=panel, rule=RULES[panel],
                           cur_date=cur['date'], cur_headline=cur['headline'], cur_url=cur['url'], others=others,
                           extra=extra, h=LIMITS['headline'], s=LIMITS['summary'], w=LIMITS['what'], y=LIMITS['why'],
                           b=LIMITS['basis'], src=LIMITS['source'], statuses=', '.join(STATUSES),
                           ref_hint=ref_hint or 'leave empty')
    messages = [{'role': 'user', 'content': prompt}]
    urls = set()
    for _ in range(5):  # a long search turn can pause; continue it
        resp = client.messages.create(
            model=MODEL, max_tokens=3000, system=SYSTEM, messages=messages,
            tools=[{'type': SEARCH_TOOL, 'name': 'web_search', 'max_uses': 6}])
        urls |= result_urls(resp.content)
        if resp.stop_reason != 'pause_turn':
            break
        messages = [messages[0], {'role': 'assistant', 'content': resp.content}]
    return parse_json(final_text(resp.content)), urls


def url_alive(url):
    """True unless the page is clearly gone. Sites that block bots (403/429) are given the benefit of the doubt."""
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; WhileReasonSleeps-checker)'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status < 400
    except urllib.error.HTTPError as e:
        return e.code in (401, 403, 429)
    except Exception:
        return False


def validate(item, panel, rows, seen_urls, check_url=True):
    """Return (clean_item, None) or (None, reason)."""
    cur = next(r for r in rows if r['panel'] == panel)
    need = ['date', 'headline', 'summary', 'what', 'why', 'status', 'basis', 'source', 'url']
    for k in need:
        if not isinstance(item.get(k), str) or not item[k].strip():
            return None, f'missing {k}'
    item = {k: (item[k].strip() if isinstance(item.get(k), str) else item.get(k)) for k in item}
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', item['date']):
        return None, 'bad date'
    if item['date'] > (today_utc() + dt.timedelta(days=1)).date().isoformat():
        return None, 'date in the future'
    if item['date'] < cur['date']:
        return None, 'older than the current item'
    if item['status'] not in STATUSES:
        return None, f'unknown status {item["status"]!r}'
    for k, n in LIMITS.items():
        if len(item[k]) > n:
            return None, f'{k} too long ({len(item[k])} > {n})'
    if not 2 <= len(re.findall(r'[.!?](?:\s|$)', item['summary'])) <= 4:
        return None, 'summary is not two sentences'
    if not item['url'].startswith('https://'):
        return None, 'link is not https'
    others = [r for r in rows if r['panel'] != panel]
    if item['url'] == cur['url']:
        return None, 'same link as the current item'
    if any(item['url'] == r['url'] or item['headline'].lower() == r['headline'].lower() for r in others):
        return None, 'duplicates another panel'
    if item['url'] not in seen_urls:
        return None, 'link was not in the search results'
    if check_url and not url_alive(item['url']):
        return None, 'link does not load'
    item['ref'] = (item.get('ref') or '').strip() if panel == 'Incident' else ''
    return item, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    if not os.environ.get('ANTHROPIC_API_KEY'):
        sys.exit('ANTHROPIC_API_KEY is not set')
    import anthropic
    client = anthropic.Anthropic()

    doc = load('asleep')
    rows = doc['rows']
    incidents = load('incidents')['rows']
    known_refs = {r['id'] for r in incidents}
    today = today_utc().date().isoformat()
    completed, changed = 0, 0

    for panel in PANELS:
        try:
            decision, urls = ask(client, panel, rows, incidents)
        except Exception as e:  # leave this panel as it is
            log(f'[{panel}] check failed, kept the old item: {type(e).__name__}: {e}')
            continue
        completed += 1
        cur = next(r for r in rows if r['panel'] == panel)
        cur['checked'] = today
        if decision.get('decision') != 'replace':
            log(f'[{panel}] kept: {decision.get("reason", "nothing newer qualifies")}')
            continue
        item, why = validate(decision.get('item') or {}, panel, rows, urls)
        if item and item['ref'] and item['ref'] not in known_refs:
            item['ref'] = ''
        if not item:
            log(f'[{panel}] rejected a candidate ({why}), kept the old item')
            continue
        item.update({'id': cur['id'], 'panel': panel, 'checked': today})
        rows[rows.index(cur)] = item
        changed += 1
        log(f'[{panel}] NEW {item["date"]}: {item["headline"]}')

    # "Last checked" moves only when all three checks ran, so a broken run shows as stale.
    if completed == len(PANELS):
        stamp = today_utc().strftime('%Y-%m-%dT%H:%M:%SZ')
        for m in doc.get('meta', []):
            if m.get('label') == 'Last checked':
                m['value'] = stamp
    else:
        log(f'only {completed} of {len(PANELS)} checks completed; "Last checked" not moved')

    if args.dry_run:
        log(f'dry run: {changed} panel(s) would change; nothing written')
        return
    (DATA / 'asleep.json').write_text(json.dumps(doc, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    log(f'wrote data/asleep.json ({changed} changed)')
    if completed == 0:
        sys.exit(1)


if __name__ == '__main__':
    main()
