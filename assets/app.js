(function () {
  const DAY = 864e5;
  const KINDS = ['Incident', 'Advisory', 'Report'];

  dash.calc('kpi', {
    inputs: ['incidents'],
    title: 'Headline counts',
    description: 'Counts of incidents on the site, incidents with AI use confirmed (evidence published, victim says AI used, or victim confirmed), severe incidents (severity 4), incidents where AI acted autonomously, incidents made public in the last 7 days, and in the last 30 days and the 30 before.',
    fn: (incidents) => {
      const now = Date.now();
      const age = (r) => (now - Date.parse(r.date + 'T12:00:00Z')) / DAY;
      const inc = incidents.filter((r) => r.kind === 'Incident');
      const last30 = inc.filter((r) => age(r) >= -1 && age(r) < 30).length;
      const prev30 = inc.filter((r) => age(r) >= 30 && age(r) < 60).length;
      return [{
        incidents: inc.length,
        confirmed: inc.filter((r) => ['Evidence published', 'Victim says AI used', 'Victim confirmed'].includes(r.basis)).length,
        last30: last30,
        prev30: prev30,
        change30: last30 - prev30,
        severe: inc.filter((r) => r.severity === 4).length,
        last7: inc.filter((r) => age(r) >= -1 && age(r) < 7).length,
        autonomous: inc.filter((r) => r.ai_mode === 'AI acted autonomously').length,
      }];
    },
  });

  dash.calc('activity', {
    inputs: ['incidents'],
    title: 'Items by activity type',
    description: 'Number of items of each activity type, with the date the first and latest became public.',
    fn: (incidents) => {
      const types = [
        ['breach', 'systems or data accessed'],
        ['attempt', 'probes and attacks blocked or unconfirmed'],
        ['fraud', 'money or benefits stolen'],
        ['disruption', 'services knocked offline'],
        ['supply-chain', 'poisoned software reaching many victims'],
        ['warning', 'government advisories'],
        ['research', 'threat reports and research disclosures'],
      ];
      return types.map(([a, desc]) => {
        const ds = incidents.filter((r) => r.activity === a).map((r) => r.date).sort();
        return { activity: a, description: desc, count: ds.length, first: ds[0] || '', last: ds[ds.length - 1] || '' };
      });
    },
  });

  dash.loader('wire', {
    description: 'Turns the web search answer into rows (title, link, date, snippet), drops duplicate links and sorts newest first.',
    fn: ({ answer, items }) => {
      const pool = [];
      const seen = new Set();
      function collect(x, depth) {
        if (x == null || depth > 6) return;
        if (typeof x === 'string') {
          const t = x.trim();
          if (t[0] === '{' || t[0] === '[') { try { collect(JSON.parse(t), depth + 1); } catch (e) { /* not JSON */ } }
          return;
        }
        if (Array.isArray(x)) { x.forEach((v) => collect(v, depth + 1)); return; }
        if (typeof x === 'object') {
          if (x.error) throw new Error(typeof x.error === 'string' ? x.error : (x.error.message || 'The search failed.'));
          if (typeof x.url === 'string' && (x.title || x.name)) { pool.push(x); return; }
          if (x.type === 'text' && typeof x.text === 'string') { collect(x.text, depth + 1); return; }
          Object.keys(x).forEach((k) => { if (typeof x[k] === 'object' || typeof x[k] === 'string') collect(x[k], depth + 1); });
        }
      }
      collect(answer, 0);
      (items || []).forEach((it) => collect(it, 0));
      const pick = (o, keys) => { for (const k of keys) { if (o[k] != null && o[k] !== '') return o[k]; } return null; };
      const rows = [];
      pool.forEach((r) => {
        const url = String(r.url);
        if (!/^https?:\/\//i.test(url)) return;
        const key = url.replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase();
        const tkey = 't:' + String(r.title || r.name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 70);
        if (seen.has(key) || seen.has(tkey)) return;
        seen.add(key); seen.add(tkey);
        let snip = pick(r, ['excerpts', 'snippet', 'description', 'summary', 'excerpt', 'text', 'content']);
        if (Array.isArray(snip)) snip = snip.join(' … ');
        snip = snip == null ? '' : String(snip)
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/https?:\/\/\S+/g, ' ')
          .replace(/[#*_>`|]+/g, ' ')
          .replace(/\s+/g, ' ').trim();
        const date = pick(r, ['publish_date', 'published_date', 'date', 'published', 'publishedAt', 'published_at', 'last_updated']);
        rows.push({ title: String(r.title || r.name).trim(), url: url, date: date == null ? '' : String(date), snippet: snip.slice(0, 400) });
      });
      if (!rows.length) {
        const sample = typeof answer === 'string' ? answer : JSON.stringify(answer);
        throw new Error('No search results could be read. Answer began: ' + String(sample).slice(0, 300));
      }
      rows.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
      return { columns: ['title', 'url', 'date', 'snippet'], rows: rows.slice(0, 20) };
    },
  });

  dash.calc('labs', {
    inputs: ['models'],
    title: 'Releases by lab',
    description: 'Releases on the site per lab, busiest first. Labs with fewer than three releases are grouped as "Other labs".',
    fn: (models) => {
      const n = {};
      models.forEach((r) => { n[r.lab] = (n[r.lab] || 0) + 1; });
      const lane = (lab) => (n[lab] >= 3 ? lab : 'Other labs');
      const lanes = {};
      models.forEach((r) => {
        const k = lane(r.lab);
        const o = lanes[k] || (lanes[k] = { lane: k, count: 0, open: 0, labs: new Set() });
        o.count += 1; if (r.access === 'Open weights') o.open += 1; o.labs.add(r.lab);
      });
      return Object.values(lanes)
        .map((o) => ({ lane: o.lane, count: o.count, open: o.open, labs: [...o.labs].sort().join(', ') }))
        .sort((a, b) => (a.lane === 'Other labs') - (b.lane === 'Other labs') || b.count - a.count || a.lane.localeCompare(b.lane));
    },
  });

  dash.calc('measureChange', {
    inputs: ['measures'],
    title: 'Change in each outside measure',
    description: 'For each measure, the later value divided by the earlier one, and the same as a percentage rise.',
    fn: (measures) => {
      const ids = [...new Set(measures.map((r) => r.id))];
      return ids.map((id) => {
        const rs = measures.filter((r) => r.id === id).sort((a, b) => a.order - b.order);
        const from = +rs[0].value, to = +rs[rs.length - 1].value;
        return { id: id, multiple: Math.round(to / from * 10) / 10, pct_up: Math.round((to / from - 1) * 100) };
      });
    },
  });

  const CATEGORIES = [
    ['Loss of life', 'deaths a court or government investigation found AI caused or contributed to'],
    ['AI-assisted cyberattack', 'people using AI tools to hack or write malware'],
    ['Autonomous-agent security incident', 'AI agents attacking, or agents and their tools attacked'],
    ['Fraud and impersonation', 'deepfakes and AI-driven scams'],
    ['Misinformation and manipulation', 'synthetic media used to deceive the public'],
    ['Data leakage and privacy breach', 'AI systems exposing data or secrets'],
    ['AI system failure', 'harm from an AI system going wrong'],
    ['Physical-world or robotic incident', 'robots, vehicles and physical systems'],
    ['Safety and alignment failure', 'AI acting outside its intended limits'],
  ];
  const MODES = [
    ['Human used AI as a tool', 'a person directed it; AI did parts'],
    ['AI acted autonomously', 'a source shows AI ran most steps'],
    ['AI malfunction or failure', 'the AI system went wrong'],
    ['Attack on an AI system', 'the AI or its supply chain was the target'],
    ['AI-enabled, autonomy not established', 'AI use stated, but not how'],
  ];
  const SEV_LABEL = { 4: '4 · Severe', 3: '3 · Serious', 2: '2 · Moderate', 1: '1 · Limited' };
  const SEV_DESC = {
    4: '10M+ people, ~$100M+, national systems, or loss of life',
    3: '10,000+ people, $1M+, or a major service',
    2: 'one organisation; under $1M',
    1: 'blocked, failed or no confirmed harm',
  };
  const sevLabel = (s) => (s ? SEV_LABEL[s] : 'Not rated');

  dash.calc('capSummary', {
    inputs: ['metrics', 'capability'],
    title: 'Latest record for each capability measure',
    description: 'For each measure: the newest record (best score so far), its model and date, the first record in the series, and the change between them: percentage points for scores, a multiple for task length, and how many times cheaper for cost. Also the record as it stood 12 months ago and the change since then (points for scores, how many times longer for task length, how many times cheaper for cost).',
    fn: (metrics, capability) => metrics.map((m) => {
      const rs = capability.filter((c) => c.metric === m.key && (c.frontier === true || c.frontier === 'true')).sort((a, b) => a.date.localeCompare(b.date));
      const base = { key: m.key, name: m.name, area: m.area, unit: m.unit, scale: m.scale, better: m.better, status: m.status, records: rs.length };
      if (!rs.length) return { ...base, latest: null, latest_model: '', latest_date: '', first: null, first_date: '', change: null, change_kind: '' };
      const f = rs[0], l = rs[rs.length - 1];
      let change, kind;
      if (m.unit === '%') { change = Math.round((l.value - f.value) * 10) / 10; kind = 'points'; }
      else if (m.better === 'lower') { change = Math.round(f.value / l.value); kind = 'times cheaper'; }
      else { change = Math.round(l.value / f.value); kind = 'times longer'; }
      const cut = new Date(); cut.setUTCFullYear(cut.getUTCFullYear() - 1);
      const cutS = cut.toISOString().slice(0, 10);
      const before = rs.filter((r) => r.date <= cutS);
      const p = before.length ? before[before.length - 1] : null;
      let d12 = null;
      if (p) {
        if (m.unit === '%') d12 = Math.round((l.value - p.value) * 10) / 10;
        else if (m.better === 'lower') d12 = Math.round((p.value / l.value) * 10) / 10;
        else d12 = Math.round((l.value / p.value) * 10) / 10;
      }
      return { ...base, latest: l.value, latest_model: l.model, latest_date: l.date, first: f.value, first_date: f.date, change: change, change_kind: kind, prev12: p ? p.value : null, change12: d12 };
    }),
  });

  dash.calc('boardPeriods', {
    inputs: ['incidents'],
    title: "This site's incidents by quarter",
    description: "Incidents (not advisories or reports) in this board's own log, counted by the quarter they became public: all incidents, each harm category, each role of AI, serious or severe ones (severity 3–4), and the average severity. Before 2026 the log holds notable cases only, so these counts are not a consistent rate.",
    fn: (incidents) => {
      const inc = incidents.filter((r) => r.kind === 'Incident');
      const now = new Date();
      const out = [];
      for (let y = 2022; y <= now.getUTCFullYear(); y++) {
        for (let q = 0; q < 4; q++) {
          const start = new Date(Date.UTC(y, q * 3, 1));
          if (start > now) break;
          const end = new Date(Date.UTC(y, q * 3 + 3, 0));
          const s = start.toISOString().slice(0, 10), e = end.toISOString().slice(0, 10);
          const rs = inc.filter((r) => r.date >= s && r.date <= e);
          const partial = end > now;
          const label = 'Q' + (q + 1) + ' ' + y;
          const row = (key, name, value) => out.push({ key: key, name: name, start: s, date: e, label: label, value: value, partial: partial, coverage: y < 2026 ? 'notable cases only' : 'tracked' });
          row('log_all', 'This site: all incidents', rs.length);
          CATEGORIES.forEach(([c]) => row('log_cat:' + c, 'This site: ' + c, rs.filter((r) => r.category === c).length));
          MODES.forEach(([m]) => row('log_mode:' + m, 'This site: ' + m, rs.filter((r) => r.ai_mode === m).length));
          const rated = rs.filter((r) => r.severity);
          row('log_sev34', 'This site: serious or severe incidents (severity 3–4)', rated.filter((r) => r.severity >= 3).length);
          row('log_sevmean', 'This site: average severity (1–4)', rated.length ? Math.round(d3.mean(rated, (r) => r.severity) * 100) / 100 : null);
        }
      }
      return out;
    },
  });

  dash.calc('byCategory', {
    inputs: ['incidents'],
    title: 'Items by harm category',
    description: 'Number of items in each of the nine harm categories, including categories with none logged.',
    fn: (incidents) => CATEGORIES.map(([c, desc]) => {
      const ds = incidents.filter((r) => r.category === c).map((r) => r.date).sort();
      return { category: c, description: desc, count: ds.length, first: ds[0] || '', last: ds[ds.length - 1] || '' };
    }),
  });

  dash.calc('byMode', {
    inputs: ['incidents'],
    title: 'Items by role of AI',
    description: 'Number of items for each role AI played: a tool used by a person, acting autonomously, malfunctioning, being attacked, or used in a way not yet established.',
    fn: (incidents) => MODES.map(([m, desc]) => ({ ai_mode: m, description: desc, count: incidents.filter((r) => r.ai_mode === m).length })),
  });

  dash.calc('bySeverity', {
    inputs: ['incidents'],
    title: 'Incidents by severity',
    description: 'Number of incidents at each severity level, 4 (severe) to 1 (limited). Advisories and reports are not rated.',
    fn: (incidents) => [4, 3, 2, 1].map((s) => ({ severity: SEV_LABEL[s], level: s, description: SEV_DESC[s], count: incidents.filter((r) => r.kind === 'Incident' && r.severity === s).length })),
  });

  dash.calc('aiidGrowth', {
    inputs: ['incident_rates'],
    title: 'Growth in reported AI incidents worldwide',
    description: 'All reported AI incidents in the AI Incident Database: the first and last complete years available, their counts and the multiple between them, plus the percentage change on the year before the last.',
    fn: (rates) => {
      const rs = rates.filter((r) => r.series === 'aiid_all' && !r.partial && r.partial !== 'true').sort((a, b) => a.year - b.year);
      if (rs.length < 2) return [];
      const f = rs[0], l = rs[rs.length - 1];
      const pv = rs[rs.length - 2];
      return [{ first_year: f.year, first: f.value, last_year: l.year, last: l.value, multiple: Math.round(l.value / f.value * 10) / 10, prev_year: pv.year, prev: pv.value, pct_change: Math.round((l.value / pv.value - 1) * 100) }];
    },
  });

  // ---- shared state and helpers ----
  window.AW = window.AW || { vector: '', region: '', basis: '', activity: '', category: '', mode: '', severity: '', q: '' };
  if (window.AW.activity == null) window.AW.activity = '';
  const AW = window.AW;
  const enc = (s) => String(s).replace(/%/g, '%25').replace(/&/g, '%26').replace(/=/g, '%3D');
  const fmtDate = d3.utcFormat('%-d %b %Y');
  const asDate = (s) => new Date(s + 'T00:00:00Z');
  const kindColor = (k) => dash.colors[Math.max(0, KINDS.indexOf(k))];
  const BASIS_CLASS = {
    'Evidence published': 'b-ev', 'Victim says AI used': 'b-vs', 'Reported, unconfirmed': 'b-rep',
    'Alleged (charges)': 'b-al', 'Official advisory': 'b-off', 'Victim confirmed': 'b-vc',
  };
  const BASIS_ORDER = ['Evidence published', 'Victim says AI used', 'Victim confirmed', 'Official advisory', 'Reported, unconfirmed', 'Alleged (charges)'];
  const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u)) ? u : null;

  function mk(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function mark(e, field, id) {
    e.setAttribute('data-source', 'incidents');
    e.setAttribute('data-field', field);
    e.setAttribute('data-where', 'id=' + enc(id));
    return e;
  }
  function filtered(rows) {
    const q = AW.q;
    return rows.filter((r) =>
      (!AW.vector || r.vector === AW.vector) &&
      (!AW.activity || r.activity === AW.activity) &&
      (!AW.region || r.region === AW.region) &&
      (!AW.basis || r.basis === AW.basis) &&
      (!AW.category || r.category === AW.category) &&
      (!AW.mode || r.ai_mode === AW.mode) &&
      (!AW.severity || sevLabel(r.severity) === AW.severity) &&
      (!q || [r.title, r.target, r.summary, r.impact, r.tool, r.country, r.region, r.source, r.sector, r.category, r.ai_mode].join(' ').toLowerCase().includes(q))
    ).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  }
  function redrawLog() {
    ['filter-activity', 'filter-category', 'filter-mode', 'filter-severity', 'filter-region', 'filter-basis', 'count', 'feed', 'rows', 'breakdown', 'chart-activity', 'chart-category', 'chart-mode', 'chart-severity'].forEach((n) => dash.draw(n));
  }
  window.AWsetVector = function (v) { AW.vector = v; redrawLog(); };

  function card(r, pinned) {
    const c = mk('article', 'aw-card' + (pinned ? ' is-pinned' : ''));
    c.id = 'rec-' + String(r.id).replace(/[^a-zA-Z0-9_-]/g, '_');
    const col = kindColor(r.kind);
    if (pinned) c.style.borderTopColor = col; else c.style.borderLeftColor = col;
    const top = mk('div', 'aw-card-top');
    const kind = mark(mk('span', 'aw-kind', r.kind), 'kind', r.id);
    kind.style.color = col;
    top.append(kind, mark(mk('time', '', fmtDate(asDate(r.date))), 'date', r.id),
      ...(r.severity ? [mark(mk('span', 'aw-sev s' + r.severity, 'SEV ' + r.severity), 'severity', r.id)] : []),
      mark(mk('span', 'aw-tag', r.category || r.vector), r.category ? 'category' : 'vector', r.id),
      ...(r.activity ? [mark(mk('span', 'aw-tag aw-mono', r.activity), 'activity', r.id)] : []),
      mark(mk('span', 'aw-basis ' + (BASIS_CLASS[r.basis] || ''), r.basis), 'basis', r.id));
    c.append(top);
    if (r.ai_mode) c.append(mark(mk('span', 'aw-mode', 'AI role: ' + r.ai_mode), 'ai_mode', r.id));
    const h = mk('h3');
    const url = safeUrl(r.url);
    const t = url ? mk('a', '', r.title) : mk('span', '', r.title);
    if (url) { t.href = url; t.target = '_blank'; t.rel = 'noopener noreferrer'; }
    h.append(mark(t, 'title', r.id));
    c.append(h);
    const meta = mk('div', 'aw-card-meta');
    meta.append(mark(mk('span', '', r.target), 'target', r.id), document.createTextNode(' · '),
      mark(mk('span', '', r.country), 'country', r.id));
    if (r.tool && r.tool !== '-') {
      meta.append(document.createTextNode(' · Tool: '), mark(mk('span', '', r.tool), 'tool', r.id));
    }
    c.append(meta);
    if (!pinned) {
      c.append(mark(mk('p', '', r.summary), 'summary', r.id));
      const imp = mk('p', 'aw-impact');
      imp.append(mk('strong', '', 'Impact: '), mark(mk('span', '', r.impact), 'impact', r.id));
      c.append(imp);
    } else {
      c.append(mark(mk('p', '', r.summary), 'summary', r.id));
    }
    const src = mk('div', 'aw-card-src');
    src.append(document.createTextNode('Source: '));
    const s = url ? mk('a', '', r.source + ' ↗') : mk('span', '', r.source);
    if (url) { s.href = url; s.target = '_blank'; s.rel = 'noopener noreferrer'; }
    src.append(mark(s, 'source', r.id), document.createTextNode(' · Activity: '), mark(mk('span', '', r.when), 'when', r.id));
    c.append(src);
    return c;
  }

  function statusFill(el, d, what) {
    el.classList.toggle('dash-skeleton', d.status === 'loading');
    if (d.status === 'ok') return false;
    el.replaceChildren();
    if (d.status === 'error' || d.status === 'missing') el.append(mk('div', 'aw-err', 'Couldn’t load ' + what + '.'));
    else el.textContent = '—';
    return true;
  }

  document.querySelectorAll('.aw [data-aw-refresh]').forEach((b) => {
    b.addEventListener('click', () => { dash.refresh('wire'); });
  });

  // legend swatches
  document.querySelectorAll('.aw [data-swatch]').forEach((el) => { el.style.background = dash.colors[+el.getAttribute('data-swatch')] || ''; });

  // search + clear (listeners only)
  document.querySelectorAll('.aw .aw-search').forEach((inp) => {
    inp.addEventListener('input', () => { AW.q = inp.value.trim().toLowerCase(); redrawLog(); });
  });
  document.querySelectorAll('.aw [data-aw-clear]').forEach((b) => {
    b.addEventListener('click', () => {
      AW.vector = ''; AW.region = ''; AW.basis = ''; AW.activity = ''; AW.category = ''; AW.mode = ''; AW.severity = ''; AW.q = '';
      document.querySelectorAll('.aw .aw-search').forEach((i) => { i.value = ''; });
      redrawLog();
    });
  });

  // ---- drawings ----
  dash.draw('kpi-num', (el) => {
    const d = dash.data('kpi');
    el.classList.toggle('dash-skeleton', d.status === 'loading');
    el.classList.remove('aw-up', 'aw-down');
    if (d.status !== 'ok' || !d.data || !d.data[0]) { el.textContent = '—'; return; }
    const f = el.getAttribute('data-field');
    const v = d.data[0][f];
    if (el.getAttribute('data-fmt') === 'signed') {
      el.textContent = v > 0 ? '+' + v : String(v);
      if (v > 0) el.classList.add('aw-up'); else if (v < 0) el.classList.add('aw-down');
    } else {
      el.textContent = d3.format(',')(v);
    }
  });

  dash.draw('checked', (el) => {
    const d = dash.data('incidents');
    if (d.status !== 'ok') { el.textContent = '—'; return; }
    const meta = Array.isArray(d.meta) ? d.meta : [];
    const item = meta.find((m) => m && m.label === 'Last checked');
    const t = item ? Date.parse(item.value) : NaN;
    el.textContent = isNaN(t) ? '—' : new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  });

  function fillSelect(sel, allLabel, values, current) {
    sel.replaceChildren(new Option(allLabel, ''), ...values.map((v) => new Option(v.label, v.value)));
    sel.value = current || '';
  }
  dash.draw('filter-region', (sel) => {
    const d = dash.data('incidents');
    const rows = d.status === 'ok' ? d.data : [];
    const vs = [...new Set(rows.map((r) => r.region))].sort();
    fillSelect(sel, 'All regions', vs.map((v) => ({ value: v, label: v })), AW.region);
    sel.onchange = () => { AW.region = sel.value; redrawLog(); };
  });
  dash.draw('filter-basis', (sel) => {
    const d = dash.data('incidents');
    const rows = d.status === 'ok' ? d.data : [];
    const have = new Set(rows.map((r) => r.basis));
    const vs = BASIS_ORDER.filter((b) => have.has(b)).concat([...have].filter((b) => !BASIS_ORDER.includes(b)));
    fillSelect(sel, 'Any level of proof', vs.map((v) => ({ value: v, label: v })), AW.basis);
    sel.onchange = () => { AW.basis = sel.value; redrawLog(); };
  });

  dash.draw('count', (el) => {
    const d = dash.data('incidents');
    if (d.status !== 'ok') { el.textContent = '—'; return; }
    const n = filtered(d.data).length;
    const shown = AW.showAll ? n : Math.min(n, 15);
    el.textContent = (n === d.data.length ? n + ' records' : n + ' of ' + d.data.length + ' match') + (shown < n ? ' · newest ' + shown + ' shown' : ' · newest first');
  });

  dash.draw('feed', (el) => {
    const d = dash.data('incidents');
    if (statusFill(el, d, 'the incident log')) return;
    el.replaceChildren();
    const rows = filtered(d.data);
    if (!rows.length) { el.append(mk('div', 'aw-empty', 'No items match these filters.')); return; }
    const LIMIT = 12;
    (AW.showAll ? rows : rows.slice(0, LIMIT)).forEach((r) => el.append(card(r, false)));
    if (rows.length > LIMIT) {
      const b = mk('button', 'aw-btn aw-feed-more', AW.showAll ? 'Show the newest ' + LIMIT : 'Show all ' + rows.length + ' records');
      b.type = 'button';
      b.addEventListener('click', () => { AW.showAll = !AW.showAll; dash.draw('feed'); dash.draw('count'); });
      el.append(b);
    }
  });

  dash.draw('measures', (el) => {
    const d = dash.data('measures');
    const c = dash.data('measureChange');
    if (statusFill(el, d, 'these measures')) return;
    el.replaceChildren();
    const rows = Array.isArray(d.data) ? d.data : [];
    const changes = c.status === 'ok' && Array.isArray(c.data) ? c.data : [];
    const ids = [...new Set(rows.map((r) => r.id))];
    ids.forEach((id, k) => {
      const rs = rows.filter((r) => r.id === id).sort((a, b) => a.order - b.order);
      const max = d3.max(rs, (r) => +r.value) || 1;
      const box = mk('div', 'aw-measure');
      const h = mk('h3', '', rs[0].measure);
      h.setAttribute('data-source', 'measures'); h.setAttribute('data-field', 'measure'); h.setAttribute('data-where', 'key=' + enc(rs[0].key));
      box.append(h);
      rs.forEach((r, i) => {
        const row = mk('div', 'aw-mrow');
        const lab = mk('span', 'aw-mrow-label', r.period);
        lab.setAttribute('data-source', 'measures'); lab.setAttribute('data-field', 'period'); lab.setAttribute('data-where', 'key=' + enc(r.key));
        const tr = mk('span', 'aw-mtrack');
        const f = mk('span', 'aw-mfill');
        f.style.width = Math.max(1.5, +r.value / max * 100) + '%';
        f.style.background = dash.colors[0];
        f.style.opacity = i === rs.length - 1 ? '1' : '0.45';
        tr.append(f);
        const v = mk('span', 'aw-mval');
        const num = mk('span', '', d3.format(',')(+r.value));
        num.setAttribute('data-source', 'measures'); num.setAttribute('data-field', 'value'); num.setAttribute('data-where', 'key=' + enc(r.key));
        v.append(r.implied ? document.createTextNode('≈') : document.createTextNode(''), num);
        row.append(lab, tr, v);
        box.append(row);
      });
      const ch = changes.find((x) => x.id === id);
      if (ch) {
        const badge = mk('span', 'aw-mchange');
        const big = ch.multiple >= 3;
        const n = mk('span', '', big ? String(ch.multiple) : String(ch.pct_up));
        n.setAttribute('data-source', 'measureChange'); n.setAttribute('data-field', big ? 'multiple' : 'pct_up'); n.setAttribute('data-where', 'id=' + enc(id));
        badge.append(document.createTextNode(big ? '▲ ' : '▲ +'), n, document.createTextNode(big ? ' times as many' : '% in a month'));
        box.append(badge);
      }
      const src = mk('div', 'aw-msrc');
      const url = safeUrl(rs[0].url);
      const a = url ? mk('a', '', 'Source: ' + rs[0].source + ' ↗') : mk('span', '', 'Source: ' + rs[0].source);
      if (url) { a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      src.append(a);
      if (rs.some((r) => r.implied)) src.append(document.createTextNode(' · ≈ worked back from the published growth rate'));
      box.append(src);
      el.append(box);
    });
  });

  // ---- the model race ----
  if (window.AW.model == null) window.AW.model = '';
  function mmark(e, field, id) {
    e.setAttribute('data-source', 'models'); e.setAttribute('data-field', field); e.setAttribute('data-where', 'id=' + enc(id));
    return e;
  }
  function modelRows() {
    const d = dash.data('models');
    return d.status === 'ok' && Array.isArray(d.data) ? d.data.slice().sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) : [];
  }
  function pickModel(id) {
    AW.model = id;
    dash.draw('model-race'); dash.draw('model-card');
  }

  dash.draw('model-race', (el) => {
    const d = dash.data('models');
    if (statusFill(el, d, 'the model race')) return;
    const L = dash.data('labs');
    el.replaceChildren();
    const rows = modelRows();
    if (!rows.length) { el.append(mk('div', 'aw-empty', 'No releases logged yet.')); return; }
    const lanes = L.status === 'ok' && Array.isArray(L.data) ? L.data : [];
    const laneOf = (lab) => (lanes.some((l) => l.lane === lab) ? lab : 'Other labs');
    if (!AW.model || !rows.some((r) => r.id === AW.model)) AW.model = rows[rows.length - 1].id;
    const W = Math.max(300, el.clientWidth || 600);
    const narrow = W < 520;
    const laneH = narrow ? 34 : 38;
    const m = { t: 22, r: 30, b: 6, l: narrow ? 84 : 150 };
    const H = m.t + lanes.length * laneH + m.b;
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    const start = d3.utcMonth.offset(d3.utcMonth.floor(asDate(rows[0].date)), -1);
    const x = d3.scaleUtc().domain([start, d3.utcDay.offset(today, 12)]).range([m.l, W - m.r]);
    const yLane = (k) => m.t + lanes.findIndex((l) => l.lane === k) * laneH + laneH / 2;
    const svg = d3.select(el).append('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('width', W).attr('height', H)
      .attr('role', 'group').attr('aria-label', 'AI model releases by lab since ' + d3.utcFormat('%B %Y')(asDate(rows[0].date)) + '. Each mark is a release; choose one to see its details below.');
    const yrs = d3.utcYear.range(d3.utcYear.ceil(start), today);
    const yg = svg.append('g').attr('class', 'aw-yr');
    yg.selectAll('line').data(yrs).join('line').attr('x1', (t) => x(t)).attr('x2', (t) => x(t)).attr('y1', m.t - 6).attr('y2', H - m.b);
    yg.selectAll('text').data(yrs).join('text').attr('x', (t) => x(t) + 4).attr('y', 11).text((t) => d3.utcFormat('%Y')(t));
    const now = svg.append('g').attr('class', 'aw-now');
    now.append('line').attr('x1', x(today)).attr('x2', x(today)).attr('y1', m.t - 6).attr('y2', H - m.b);
    now.append('text').attr('x', x(today)).attr('y', 11).attr('text-anchor', 'end').attr('dx', -4).text('NOW');
    lanes.forEach((l, i) => {
      const y = yLane(l.lane);
      const col = dash.colors[i % dash.colors.length];
      svg.append('line').attr('class', 'aw-lane-line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y).attr('y2', y);
      const FAM = { OpenAI: 'GPT · o-series', Anthropic: 'Claude', Google: 'Gemini', Meta: 'Llama', DeepSeek: 'V3 · R1 · V4', xAI: 'Grok', 'Other labs': 'Mistral · Kimi · Qwen' };
      const nm = svg.append('text').attr('class', 'aw-lane-name').attr('x', 0).attr('y', y).attr('dy', narrow || !FAM[l.lane] ? '0.32em' : '-0.12em')
        .text(narrow && l.lane === 'Other labs' ? 'Others' : l.lane);
      if (!narrow && FAM[l.lane]) svg.append('text').attr('class', 'aw-lane-fam').attr('x', 0).attr('y', y).attr('dy', '1.05em').text(FAM[l.lane]);
      nm.attr('data-source', 'labs').attr('data-field', 'lane').attr('data-where', 'lane=' + enc(l.lane));
      svg.append('circle').attr('cx', m.l - 10).attr('cy', y).attr('r', 3).style('fill', col);
      svg.append('text').attr('class', 'aw-lane-count').attr('x', W).attr('y', y).attr('dy', '0.32em').attr('text-anchor', 'end')
        .text(l.count).attr('data-source', 'labs').attr('data-field', 'count').attr('data-where', 'lane=' + enc(l.lane));
    });
    const tip = mk('div', 'aw-tip'); tip.hidden = true; el.append(tip);
    const lastX = {};
    const R = narrow ? 5 : 6;
    rows.forEach((r) => {
      const k = laneOf(r.lab);
      const li = lanes.findIndex((l) => l.lane === k);
      const col = dash.colors[Math.max(0, li) % dash.colors.length];
      const cx = x(asDate(r.date));
      const prev = lastX[k];
      let dy = 0;
      if (prev && cx - prev.x < R * 2.2) dy = prev.dy === 0 ? -R * 1.3 : (prev.dy < 0 ? R * 1.3 : 0);
      lastX[k] = { x: cx, dy: dy };
      const cy = yLane(k) + dy;
      const g = svg.append('g').attr('class', 'aw-rel' + (r.id === AW.model ? ' is-on' : '')).attr('tabindex', 0).attr('role', 'button')
        .attr('aria-label', r.name + ', ' + r.lab + ', ' + fmtDate(asDate(r.date)) + ', ' + r.access)
        .attr('aria-pressed', String(r.id === AW.model));
      g.append('circle').attr('class', 'aw-hit').attr('cx', cx).attr('cy', cy).attr('r', R + 5);
      g.append('circle').attr('class', 'aw-ring').attr('cx', cx).attr('cy', cy).attr('r', R + 3.5);
      if (r.access === 'Restricted') {
        g.append('rect').attr('x', cx - R * 0.8).attr('y', cy - R * 0.8).attr('width', R * 1.6).attr('height', R * 1.6)
          .attr('transform', 'rotate(45 ' + cx + ' ' + cy + ')').style('fill', col);
      } else if (r.access === 'Open weights') {
        g.append('circle').attr('cx', cx).attr('cy', cy).attr('r', R - 0.8).style('fill', 'var(--color-panel)').style('stroke', col).style('stroke-width', 2);
      } else {
        g.append('circle').attr('cx', cx).attr('cy', cy).attr('r', R).style('fill', col);
      }
      g.on('click', () => pickModel(r.id))
        .on('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickModel(r.id); } })
        .on('pointerenter', () => {
          tip.replaceChildren(mk('div', '', r.name), mk('div', '', fmtDate(asDate(r.date))));
          tip.hidden = false;
          const tw = tip.offsetWidth;
          tip.style.left = Math.max(0, Math.min(el.clientWidth - tw, cx - tw / 2)) + 'px';
          tip.style.top = Math.max(0, cy - 52) + 'px';
        })
        .on('pointerleave', () => { tip.hidden = true; });
    });
  });

  dash.draw('model-card', (el) => {
    const d = dash.data('models');
    el.classList.toggle('dash-skeleton', d.status === 'loading');
    if (d.status !== 'ok') { el.replaceChildren(); return; }
    const rows = modelRows();
    if (!rows.length) { el.replaceChildren(); return; }
    let i = rows.findIndex((r) => r.id === AW.model);
    if (i < 0) i = rows.length - 1;
    const r = rows[i];
    el.replaceChildren();
    const top = mk('div', 'aw-model-top');
    const lab = mmark(mk('span', 'aw-model-lab', r.lab), 'lab', r.id);
    top.append(lab, mmark(mk('time', '', fmtDate(asDate(r.date))), 'date', r.id),
      mmark(mk('span', 'aw-tag', r.access), 'access', r.id), mmark(mk('span', '', r.country), 'country', r.id));
    const h = mmark(mk('h3', '', r.name), 'name', r.id);
    const nav = mk('div', 'aw-model-nav');
    const btn = (label, j, aria) => {
      const b = mk('button', 'aw-btn', label);
      b.type = 'button'; b.setAttribute('aria-label', aria);
      b.disabled = j < 0 || j >= rows.length;
      b.addEventListener('click', () => pickModel(rows[j].id));
      return b;
    };
    nav.append(btn('← Earlier', i - 1, 'Previous release'), btn('Later →', i + 1, 'Next release'));
    const dl = mk('dl');
    dl.append(mk('dt', '', 'Strengths'), mmark(mk('dd', '', r.strengths), 'strengths', r.id));
    if (r.milestone) dl.append(mk('dt', '', 'Why it mattered'), mmark(mk('dd', '', r.milestone), 'milestone', r.id));
    const src = mk('div', 'aw-model-src');
    const url = safeUrl(r.url);
    const a = url ? mk('a', '', 'Source: ' + r.source + ' ↗') : mk('span', '', 'Source: ' + r.source);
    if (url) { a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    src.append(mmark(a, 'source', r.id));
    el.append(top, h, nav, dl, src);
  });

  // ---- voices (chat box) ----
  const KIND_COLOR = { Government: 0, Agency: 0, Testimony: 1, Industry: 2, 'AI lab': 3, Researcher: 4 };
  function initials(n) {
    const parts = String(n).trim().split(/\s+/);
    return (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : String(n).slice(0, 2)).toUpperCase();
  }
  function vmark(e, field, id) {
    e.setAttribute('data-source', 'voices'); e.setAttribute('data-field', field); e.setAttribute('data-where', 'id=' + enc(id));
    return e;
  }
  dash.draw('voices', (el) => {
    const d = dash.data('voices');
    if (statusFill(el, d, 'the voices')) return;
    el.replaceChildren();
    const rows = d.data.slice().sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    if (!rows.length) { el.append(mk('div', 'aw-empty', 'No remarks yet.')); return; }
    rows.forEach((r) => {
      const m = mk('div', 'aw-msg');
      const av = mk('div', 'aw-avatar', initials(r.name));
      av.setAttribute('aria-hidden', 'true');
      av.style.background = dash.colors[(KIND_COLOR[r.kind] ?? 5) % dash.colors.length];
      const b = mk('div', 'aw-bubble');
      const head = mk('div', 'aw-msg-head');
      const chk = mk('span', 'aw-check', '✓');
      chk.setAttribute('aria-label', 'Checked against source');
      head.append(vmark(mk('span', 'aw-msg-name', r.name), 'name', r.id), chk, vmark(mk('span', 'aw-msg-role', r.role), 'role', r.id));
      b.append(head);
      if (r.quote) b.append(vmark(mk('p', 'aw-say', '“' + r.quote + '”'), 'quote', r.id));
      const g = vmark(mk('p', 'aw-gist', r.gist), 'gist', r.id);
      b.append(g);
      const foot = mk('div', 'aw-msg-foot');
      foot.append(vmark(mk('time', '', fmtDate(asDate(r.date))), 'date', r.id), document.createTextNode(' · '));
      if (!r.quote) foot.append(mk('span', 'aw-para', 'paraphrased'), document.createTextNode(' · '));
      const url = safeUrl(r.url);
      const s = url ? mk('a', '', r.source + ' ↗') : mk('span', '', r.source);
      if (url) { s.href = url; s.target = '_blank'; s.rel = 'noopener noreferrer'; }
      foot.append(vmark(s, 'source', r.id));
      b.append(foot);
      m.append(av, b);
      el.append(m);
    });
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
  });

  // ---- live wire ----
  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  function ago(t) {
    const ms = Date.now() - t;
    if (!(ms >= 0)) return '';
    const h = ms / 36e5;
    if (h < 1) return Math.max(1, Math.round(ms / 6e4)) + ' min ago';
    if (h < 48) return Math.round(h) + ' h ago';
    return Math.round(h / 24) + ' days ago';
  }
  dash.draw('wire', (el) => {
    const d = dash.data('wire');
    el.classList.toggle('dash-skeleton', d.status === 'loading');
    if (d.status === 'missing') {
      el.replaceChildren(mk('div', 'aw-empty', 'The live wire switches on once a web search connector is connected.'));
      return;
    }
    if (statusFill(el, d, 'the live wire')) return;
    el.replaceChildren();
    const rows = (Array.isArray(d.data) ? d.data : []).filter((r) => r && safeUrl(r.url) && r.title);
    if (!rows.length) { el.append(mk('div', 'aw-empty', 'No fresh items right now.')); return; }
    rows.forEach((r, i) => {
      const it = mk('div', 'aw-wire-item');
      it.id = 'wire-' + i;
      const a = mk('a', '', r.title);
      a.href = safeUrl(r.url); a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.setAttribute('data-source', 'wire'); a.setAttribute('data-field', 'title'); a.setAttribute('data-row', String(i));
      const t = r.date ? Date.parse(r.date) : NaN;
      const meta = mk('div', 'aw-wire-meta', [hostOf(r.url), isNaN(t) ? '' : ago(t)].filter(Boolean).join(' · '));
      it.append(a, meta);
      if (r.snippet) {
        const sn = mk('p', 'aw-wire-snip', String(r.snippet).slice(0, 220) + (String(r.snippet).length > 220 ? '…' : ''));
        it.append(sn);
      }
      el.append(it);
    });
  });

  function phaseList(el, rows, o) {
    el.replaceChildren();
    const max = d3.max(rows, (r) => r.count) || 1;
    const total = d3.sum(rows, (r) => r.count) || 1;
    const tip = mk('div', 'aw-tip'); tip.hidden = true;
    rows.forEach((r, i) => {
      const col = dash.colors[i % dash.colors.length];
      const key = r[o.key];
      const b = mk('button', 'aw-ph');
      b.type = 'button';
      b.style.color = col;
      b.setAttribute('aria-pressed', String(o.current === key));
      b.setAttribute('aria-label', key + ': ' + r.count + ' items. Filter the log.');
      const top = mk('span', 'aw-ph-top');
      const name = mk('span', 'aw-ph-name', key);
      name.setAttribute('data-source', o.source); name.setAttribute('data-field', o.key); name.setAttribute('data-where', o.key + '=' + enc(key));
      const dot = mk('span', 'aw-ph-dot'); dot.style.background = col;
      const desc = mk('span', 'aw-ph-desc', r.description || '');
      if (r.description) { desc.setAttribute('data-source', o.source); desc.setAttribute('data-field', 'description'); desc.setAttribute('data-where', o.key + '=' + enc(key)); }
      const cnt = mk('span', 'aw-ph-count', d3.format(',')(r.count));
      cnt.style.color = 'var(--color-fg)';
      cnt.setAttribute('data-source', o.source); cnt.setAttribute('data-field', 'count'); cnt.setAttribute('data-where', o.key + '=' + enc(key));
      top.append(name, dot, desc, cnt);
      const track = mk('span', 'aw-ph-track');
      const fill = mk('span', 'aw-ph-fill');
      fill.style.width = (r.count / max * 100) + '%';
      fill.style.background = col;
      if (o.current && o.current !== key) fill.style.opacity = '0.3';
      track.append(fill);
      b.append(top, track);
      if (r.first) {
        const dts = mk('span', 'aw-ph-dates', fmtDate(asDate(r.first)) + ' → ' + fmtDate(asDate(r.last)));
        dts.style.display = 'block';
        b.append(dts);
      }
      b.addEventListener('click', () => o.onPick(o.current === key ? '' : key));
      b.addEventListener('pointerenter', () => {
        tip.textContent = key + ': ' + r.count + ' of ' + total + ' items (' + d3.format('.0%')(r.count / total) + ')';
        tip.hidden = false;
        tip.style.left = Math.max(0, el.clientWidth - tip.offsetWidth) + 'px';
        tip.style.top = Math.max(0, b.offsetTop - 30) + 'px';
      });
      b.addEventListener('pointerleave', () => { tip.hidden = true; });
      el.append(b);
    });
    el.append(tip);
  }

  dash.draw('chart-activity', (el) => {
    const d = dash.data('activity');
    if (statusFill(el, d, 'this chart')) return;
    const rows = (Array.isArray(d.data) ? d.data : []).filter((r) => r.count > 0);
    if (!rows.length) { el.replaceChildren(mk('div', 'aw-empty', 'No items yet.')); return; }
    phaseList(el, rows, { source: 'activity', key: 'activity', current: AW.activity, onPick: (v) => { AW.activity = v; redrawLog(); } });
  });

  dash.draw('act-num', (el) => {
    const d = dash.data('activity');
    el.classList.toggle('dash-skeleton', d.status === 'loading');
    if (d.status !== 'ok' || !Array.isArray(d.data)) { el.textContent = '—'; return; }
    const want = decodeURIComponent((el.getAttribute('data-where') || '').split('=')[1] || '');
    const r = d.data.find((x) => x.activity === want);
    el.textContent = r ? d3.format(',')(r.count) : '—';
  });

  dash.draw('filter-activity', (sel) => {
    const d = dash.data('incidents');
    const rows = d.status === 'ok' ? d.data : [];
    const vs = [...new Set(rows.map((r) => r.activity).filter(Boolean))].sort();
    fillSelect(sel, 'All activity', vs.map((v) => ({ value: v, label: v })), AW.activity);
    sel.onchange = () => { AW.activity = sel.value; redrawLog(); };
  });
  // ---- phase 3: shared helpers ----
  const isF = (r) => r.frontier === true || r.frontier === 'true';
  const today0 = () => new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
  function addMonths(d, n) { const x = new Date(d.getTime()); x.setUTCMonth(x.getUTCMonth() + n); return x; }
  function fmtCap(unit, v) {
    if (v == null || isNaN(v)) return '—';
    if (unit === '%') return (v >= 10 ? d3.format('.1f')(v) : d3.format('.2~f')(v)) + '%';
    if (unit === 'minutes') {
      if (v < 1) return Math.round(v * 60) + ' s';
      if (v < 60) return (v < 10 ? d3.format('.1f')(v) : Math.round(v)) + ' min';
      const h = v / 60;
      return (h < 10 ? d3.format('.1f')(h) : d3.format(',')(Math.round(h))) + ' h';
    }
    if (unit.indexOf('$') === 0) return '$' + (v >= 0.1 ? d3.format('.2f')(v) : d3.format('.2~r')(v));
    return d3.format(',.3~r')(v);
  }
  function fmtChange(s) {
    if (s.change == null) return '';
    if (s.change_kind === 'points') return (s.change >= 0 ? '+' : '') + d3.format('.1f')(s.change) + ' points';
    return '×' + d3.format(',')(s.change) + (s.change_kind === 'times cheaper' ? ' cheaper' : '');
  }
  const fmtMonth = d3.utcFormat('%b %Y');
  const TIME_TICKS = [0.25, 1, 4, 15, 60, 240, 960, 3840, 15360];
  function axisTicks(unit, y) {
    if (unit === 'minutes') {
      const [a, b] = y.domain();
      let t = TIME_TICKS.filter((v) => v >= Math.min(a, b) && v <= Math.max(a, b));
      while (t.length > 7) t = t.filter((v, i) => i % 2 === 0);
      return t;
    }
    return logTicks(y);
  }
  function tickFmt(unit, v) {
    if (unit === '%') return Math.round(v) + '%';
    if (unit === 'minutes') return v < 60 ? (v < 1 ? Math.round(v * 60) + ' s' : v + ' min') : (v / 60) + ' h';
    return fmtCap(unit, v);
  }
  const fmtMult = (v) => '×' + (v >= 10 ? d3.format(',.0f')(v) : d3.format('.1f')(v));
  function logTicks(y) { const t = y.ticks(8).filter((v) => /^[125]e/.test(d3.format('.0e')(v))); return t.length > 6 ? t.filter((v) => /^1e/.test(d3.format('.0e')(v))) : t; }
  function metricsRows() { const d = dash.data('metrics'); return d.status === 'ok' && Array.isArray(d.data) ? d.data : []; }
  function metricOf(key) { return metricsRows().find((m) => m.key === key) || null; }
  function capRows(key) {
    const d = dash.data('capability');
    if (d.status !== 'ok' || !Array.isArray(d.data)) return [];
    return d.data.filter((r) => r.metric === key).map((r) => ({ ...r, t: asDate(r.date) })).sort((a, b) => a.t - b.t);
  }
  function capAt(series, t) { let v = null; for (const r of series) { if (r.t <= t) v = r.value; else break; } return v; }
  function smark(e, src, field, where) {
    e.setAttribute('data-source', src); e.setAttribute('data-field', field); if (where) e.setAttribute('data-where', where);
    return e;
  }
  function link(text, url) {
    const u = safeUrl(url);
    const a = u ? mk('a', '', text) : mk('span', '', text);
    if (u) { a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    return a;
  }
  AW.cap = AW.cap || '';
  AW.vs = AW.vs || { cap: 'metr_th2', out: 'aiid_all', adopt: 'chatgpt_wau', range: '2024', lag: '0', view: 'panels' };
  if (AW.showAll == null) AW.showAll = false;
  ['category', 'mode', 'severity'].forEach((k) => { if (AW[k] == null) AW[k] = ''; });

  // ---- overview tiles ----
  function capSummaryRow(el) {
    const d = dash.data('capSummary');
    if (d.status !== 'ok' || !Array.isArray(d.data)) return null;
    const key = decodeURIComponent((el.getAttribute('data-where') || '').split('=')[1] || '');
    return d.data.find((r) => r.key === key) || null;
  }
  dash.draw('kpi-cap', (el) => {
    const d = dash.data('capSummary');
    el.classList.toggle('dash-skeleton', d.status === 'loading');
    const r = capSummaryRow(el);
    el.textContent = r && r.latest != null ? fmtCap(r.unit, r.latest) : '—';
  });
  dash.draw('kpi-cap-foot', (el) => {
    const r = capSummaryRow(el);
    el.replaceChildren();
    if (!r || r.latest == null) { el.textContent = '—'; return; }
    const w = 'key=' + enc(r.key);
    el.append(smark(mk('b', '', r.latest_model), 'capSummary', 'latest_model', w), document.createTextNode(' · METR · '),
      smark(mk('b', '', fmtChange(r)), 'capSummary', 'change', w), document.createTextNode(' since ' + fmtMonth(asDate(r.first_date))));
  });

  dash.draw('chart-quarterly', (el) => {
    const d = dash.data('boardPeriods');
    if (statusFill(el, d, 'this chart')) return;
    el.replaceChildren();
    const rows = d.data.filter((r) => r.key === 'log_all');
    if (!rows.length) { el.append(mk('div', 'aw-empty', 'No incidents yet.')); return; }
    const W = Math.max(220, el.clientWidth || 280), H = 110, m = { t: 6, r: 2, b: 18, l: 22 };
    const x = d3.scaleBand().domain(rows.map((r) => r.label)).range([m.l, W - m.r]).padding(0.18);
    const y = d3.scaleLinear().domain([0, d3.max(rows, (r) => r.value) || 1]).nice(3).range([H - m.b, m.t]);
    const svg = d3.select(el).append('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('width', W).attr('height', H)
      .attr('role', 'img').attr('aria-label', 'Incidents logged on this site per quarter since 2022.');
    const ticks = y.ticks(3).filter(Number.isInteger);
    svg.append('g').attr('class', 'aw-grid').selectAll('line').data(ticks).join('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', (t) => y(t)).attr('y2', (t) => y(t));
    svg.append('g').attr('class', 'aw-axis').selectAll('text').data(ticks).join('text').attr('x', m.l - 5).attr('y', (t) => y(t)).attr('dy', '0.32em').attr('text-anchor', 'end').text((t) => t);
    const g = svg.append('g').selectAll('rect').data(rows).join('rect')
      .attr('x', (r) => x(r.label)).attr('width', x.bandwidth()).attr('y', (r) => y(r.value)).attr('height', (r) => y(0) - y(r.value))
      .style('fill', dash.colors[0]).style('opacity', (r) => (r.coverage === 'tracked' ? 1 : 0.35));
    g.append('title').text((r) => r.label + ': ' + r.value + (r.value === 1 ? ' incident' : ' incidents') + (r.partial ? ' (quarter in progress)' : ''));
    svg.append('g').attr('class', 'aw-axis').selectAll('text').data(rows.filter((r) => r.label.indexOf('Q1') === 0)).join('text')
      .attr('x', (r) => x(r.label)).attr('y', H - 3).text((r) => r.label.slice(3));
  });

  // ---- AI capabilities ----
  function pickCap(key) {
    AW.cap = AW.cap === key ? '' : key; AW.capPoint = '';
    const view = document.getElementById('capability-chart');
    if (view) view.hidden = !AW.cap;
    ['cap-tabs', 'cap-chart', 'cap-info'].forEach((n) => dash.draw(n));
  }
  dash.draw('cap-tabs', (el) => {
    const d = dash.data('capSummary');
    if (statusFill(el, d, 'the capability measures')) return;
    el.replaceChildren();
    d.data.filter((r) => r.status === 'available' && r.latest != null).forEach((r) => {
      const b = mk('button', 'aw-captab' + (r.status !== 'available' ? ' is-na' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(AW.cap === r.key));
      const w = 'key=' + enc(r.key);
      b.append(smark(mk('span', 'aw-captab-area', r.area), 'capSummary', 'area', w), smark(mk('span', 'aw-captab-name', r.name), 'capSummary', 'name', w));
      if (r.latest != null) b.append(smark(mk('span', 'aw-captab-val', fmtCap(r.unit, r.latest)), 'capSummary', 'latest', w));
      else b.append(mk('span', 'aw-captab-val', 'No reliable data'));
      b.addEventListener('click', () => pickCap(r.key));
      el.append(b);
    });
  });

  dash.draw('cap-chart', (el) => {
    const d = dash.data('capability');
    if (statusFill(el, d, 'this chart')) return;
    el.replaceChildren();
    const m = metricOf(AW.cap);
    if (!m) return;
    if (m.status !== 'available') {
      const box = mk('div', 'aw-na');
      box.append(mk('strong', '', 'No reliable series'), smark(mk('p', '', m.limits), 'metrics', 'limits', 'key=' + enc(m.key)));
      el.append(box);
      return;
    }
    const START = new Date(Date.UTC(2024, 0, 1));
    const every = capRows(m.key);
    const all = every.filter((r) => r.t >= START);
    const before = every.filter((r) => r.t < START && isF(r));
    const carry = before.length ? { ...before[before.length - 1], t: START, carried: true } : null;
    const fr = (carry ? [carry] : []).concat(all.filter(isF));
    if (!fr.length) { el.append(mk('div', 'aw-empty', 'No results since 2024.')); return; }
    const W = Math.max(300, el.clientWidth || 600), H = 300, mg = { t: 14, r: 16, b: 24, l: 58 };
    const today = today0();
    const x = d3.scaleUtc().domain([START, today]).range([mg.l, W - mg.r]);
    const scope = carry ? all.concat([carry]) : all;
    let y;
    if (m.scale === 'log') {
      const lo = d3.min(scope, (r) => Math.min(r.value, r.ci_low || r.value)), hi = d3.max(scope, (r) => r.value);
      y = d3.scaleLog().domain([lo / 1.6, hi * 3]).range([H - mg.b, mg.t]).clamp(true);
    } else {
      y = d3.scaleLinear().domain([0, 100]).range([H - mg.b, mg.t]);
    }
    const svg = d3.select(el).append('svg').attr('viewBox', '0 0 ' + W + ' ' + H).attr('width', W).attr('height', H)
      .attr('role', 'group').attr('aria-label', m.name + ': best result so far by model release date since 2024. Each point is a model that set a new record; choose one for details.');
    const ytk = m.scale === 'log' ? axisTicks(m.unit, y) : [0, 25, 50, 75, 100];
    svg.append('g').attr('class', 'aw-grid').selectAll('line').data(ytk).join('line').attr('x1', mg.l).attr('x2', W - mg.r).attr('y1', (t) => y(t)).attr('y2', (t) => y(t));
    svg.append('g').attr('class', 'aw-axis').selectAll('text').data(ytk).join('text').attr('x', mg.l - 6).attr('y', (t) => y(t)).attr('dy', '0.32em').attr('text-anchor', 'end').text((t) => tickFmt(m.unit, t));
    const yrs = d3.utcYear.range(x.domain()[0], today);
    svg.append('g').attr('class', 'aw-axis').selectAll('text').data(yrs).join('text').attr('x', (t) => x(t)).attr('y', H - 6).attr('text-anchor', (t) => (+t <= +START ? 'start' : 'middle')).text((t) => d3.utcFormat('%Y')(t));
    if (m.human != null) {
      const hy = y(m.human);
      svg.append('line').attr('class', 'aw-ref').attr('x1', mg.l).attr('x2', W - mg.r).attr('y1', hy).attr('y2', hy);
      svg.append('text').attr('class', 'aw-ref-label').attr('x', mg.l + 4).attr('y', hy - 5).text(m.human_label || 'Human baseline');
    }
    const col = 'var(--cds-chart-status-critical)';
    const stepped = fr.concat([{ ...fr[fr.length - 1], t: today }]);
    svg.append('path').datum(stepped).attr('class', 'aw-line').style('stroke', col)
      .attr('d', d3.line().x((r) => x(r.t)).y((r) => y(r.value)).curve(d3.curveStepAfter));
    const pick = (id) => { AW.capPoint = id; dash.draw('cap-chart'); dash.draw('cap-info'); };
    all.forEach((r) => {
      const cx = x(r.t), cy = y(r.value);
      if (r.ci_low != null && r.ci_high != null) {
        svg.append('line').attr('class', 'aw-ci').attr('x1', cx).attr('x2', cx).attr('y1', y(r.ci_low)).attr('y2', y(r.ci_high));
      }
      const g = svg.append('g').attr('class', 'aw-pt' + (isF(r) ? '' : ' is-off') + (AW.capPoint === r.id ? ' is-on' : ''))
        .attr('tabindex', 0).attr('role', 'button').attr('aria-label', r.model + ', ' + fmtDate(r.t) + ': ' + fmtCap(m.unit, r.value));
      g.append('circle').attr('class', 'aw-hit').attr('cx', cx).attr('cy', cy).attr('r', 10);
      g.append('circle').attr('class', 'aw-dotm').attr('cx', cx).attr('cy', cy).attr('r', isF(r) ? 4.5 : 3.5);
      g.append('title').text(r.model + ' · ' + fmtDate(r.t) + ' · ' + fmtCap(m.unit, r.value));
      g.on('click', () => pick(r.id)).on('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(r.id); } });
    });
  });

  dash.draw('cap-info', (el) => {
    el.replaceChildren();
    const m = metricOf(AW.cap);
    const s = (dash.data('capSummary').data || []).find((r) => r.key === AW.cap);
    if (!m) return;
    const w = 'key=' + enc(m.key);
    el.append(smark(mk('h3', 'aw-capinfo-h', m.name), 'metrics', 'name', w));
    const dl = mk('dl', 'aw-dl');
    dl.append(mk('dt', '', 'What it measures'), smark(mk('dd', '', m.definition), 'metrics', 'definition', w));
    dl.append(mk('dt', '', 'Measured by'), smark(mk('dd', '', m.evaluator), 'metrics', 'evaluator', w));
    if (s && s.latest != null) {
      const dd = mk('dd');
      dd.append(smark(mk('b', 'aw-capinfo-big', fmtCap(s.unit, s.latest)), 'capSummary', 'latest', w), document.createTextNode(' '),
        smark(mk('span', '', s.latest_model), 'capSummary', 'latest_model', w), document.createTextNode(', ' + fmtMonth(asDate(s.latest_date))));
      dl.append(mk('dt', '', 'Latest record'), dd);
      const ch = mk('dd');
      ch.append(smark(mk('b', '', fmtChange(s)), 'capSummary', 'change', w), document.createTextNode(' since the first record (' + fmtMonth(asDate(s.first_date)) + '), across '),
        smark(mk('span', '', String(s.records)), 'capSummary', 'records', w), document.createTextNode(' records'));
      dl.append(mk('dt', '', 'Change'), ch);
    }
    el.append(dl);
    const p = AW.capPoint ? capRows(m.key).find((r) => r.id === AW.capPoint) : null;
    if (p) {
      const box = mk('div', 'aw-capinfo-pt');
      const pw = 'id=' + enc(p.id);
      box.append(mk('span', 'aw-kpi-label', 'Selected result'));
      const line = mk('p');
      line.append(smark(mk('b', '', p.model), 'capability', 'model', pw), document.createTextNode(' · ' + fmtDate(p.t) + ' · '),
        smark(mk('b', '', fmtCap(m.unit, p.value)), 'capability', 'value', pw));
      box.append(line);
      if (p.ci_low != null) box.append(mk('p', 'aw-note', '95% interval ' + fmtCap(m.unit, p.ci_low) + ' to ' + fmtCap(m.unit, p.ci_high)));
      if (p.note) box.append(smark(mk('p', 'aw-note', p.note), 'capability', 'note', pw));
      const src = mk('p', 'aw-note');
      src.append(smark(mk('span', '', p.status), 'capability', 'status', pw), document.createTextNode(' · '), link('Source ↗', p.url));
      box.append(src);
      el.append(box);
    }
    const ds = mk('p', 'aw-note');
    ds.append(link(m.dataset + ' ↗', m.url));
    el.append(ds);
  });

  // ---- incident breakdowns and filters ----
  dash.draw('chart-category', (el) => {
    const d = dash.data('byCategory');
    if (statusFill(el, d, 'this chart')) return;
    phaseList(el, d.data, { source: 'byCategory', key: 'category', current: AW.category, onPick: (v) => { AW.category = v; redrawLog(); } });
  });
  dash.draw('chart-mode', (el) => {
    const d = dash.data('byMode');
    if (statusFill(el, d, 'this chart')) return;
    phaseList(el, d.data, { source: 'byMode', key: 'ai_mode', current: AW.mode, onPick: (v) => { AW.mode = v; redrawLog(); } });
  });
  dash.draw('chart-severity', (el) => {
    const d = dash.data('bySeverity');
    if (statusFill(el, d, 'this chart')) return;
    phaseList(el, d.data, { source: 'bySeverity', key: 'severity', current: AW.severity, onPick: (v) => { AW.severity = v; redrawLog(); } });
  });
  dash.draw('filter-category', (sel) => {
    fillSelect(sel, 'All harm categories', CATEGORIES.map(([c]) => ({ value: c, label: c })), AW.category);
    sel.onchange = () => { AW.category = sel.value; redrawLog(); };
  });
  dash.draw('filter-mode', (sel) => {
    fillSelect(sel, 'Any role of AI', MODES.map(([m]) => ({ value: m, label: m })), AW.mode);
    sel.onchange = () => { AW.mode = sel.value; redrawLog(); };
  });
  dash.draw('filter-severity', (sel) => {
    fillSelect(sel, 'Any severity', [4, 3, 2, 1].map((s) => ({ value: SEV_LABEL[s], label: SEV_LABEL[s] })).concat([{ value: 'Not rated', label: 'Not rated (advisories, reports)' }]), AW.severity);
    sel.onchange = () => { AW.severity = sel.value; redrawLog(); };
  });

  // ---- capability vs consequence ----
  const MIN_CHANGES = 8;
  function outRows(key) {
    if (key.indexOf('log_') === 0) {
      const d = dash.data('boardPeriods');
      if (d.status !== 'ok') return [];
      return d.data.filter((r) => r.key === key).map((r) => ({ ...r, src: 'boardPeriods', t0: asDate(r.start), t1: asDate(r.date), curated: true }));
    }
    const d = dash.data('incident_rates');
    if (d.status !== 'ok') return [];
    return d.data.filter((r) => r.series === key).sort((a, b) => a.year - b.year)
      .map((r) => ({ ...r, key: r.series, name: r.series_name, label: String(r.year) + (r.partial ? ' (part)' : ''), src: 'incident_rates', t0: new Date(Date.UTC(r.year, 0, 1)), t1: asDate(r.date), curated: false }));
  }
  function adoptRows(key) {
    const d = dash.data('adoption');
    if (!key || d.status !== 'ok') return [];
    return d.data.filter((r) => r.series === key).map((r) => ({ ...r, t: asDate(r.date) })).sort((a, b) => a.t - b.t);
  }
  function vsState() {
    const s = AW.vs;
    const start = new Date(Date.UTC(+s.range, 0, 1));
    const lag = +s.lag || 0;
    const m = metricOf(s.cap);
    const cap = capRows(s.cap).filter(isF);
    const outs = outRows(s.out).filter((r) => r.t1 >= start);
    const ad = adoptRows(s.adopt).filter((r) => r.t >= start);
    const aligned = outs.map((p) => ({ p: p, c: capAt(cap, addMonths(p.t1, -lag)) }));
    return { s: s, start: start, lag: lag, m: m, cap: cap, outs: outs, ad: ad, aligned: aligned };
  }
  function vsRedraw() { ['versus', 'vs-stats', 'vs-defs'].forEach((n) => dash.draw(n)); }

  dash.draw('vs-cap', (sel) => {
    const ms = metricsRows().filter((m) => m.status === 'available');
    fillSelect(sel, 'Choose a measure', ms.map((m) => ({ value: m.key, label: m.name })), AW.vs.cap);
    sel.options[0].disabled = true;
    sel.onchange = () => { AW.vs.cap = sel.value; vsRedraw(); };
  });
  dash.draw('vs-out', (sel) => {
    const r = dash.data('incident_rates'), b = dash.data('boardPeriods');
    const opts = [];
    if (r.status === 'ok') [...new Map(r.data.map((x) => [x.series, x.series_name])).entries()].forEach(([k, n]) => opts.push({ value: k, label: n }));
    if (b.status === 'ok') [...new Map(b.data.map((x) => [x.key, x.name])).entries()].forEach(([k, n]) => opts.push({ value: k, label: n }));
    fillSelect(sel, 'Choose a series', opts, AW.vs.out);
    sel.options[0].disabled = true;
    sel.onchange = () => { AW.vs.out = sel.value; vsRedraw(); };
  });
  dash.draw('vs-adopt', (sel) => {
    const d = dash.data('adoption');
    const opts = d.status === 'ok' ? [...new Map(d.data.map((x) => [x.series, x.series_name])).entries()].map(([k, n]) => ({ value: k, label: n })) : [];
    fillSelect(sel, 'None', opts, AW.vs.adopt);
    sel.onchange = () => { AW.vs.adopt = sel.value; vsRedraw(); };
  });

  dash.draw('versus', (el) => {
    const need = ['capability', 'metrics', 'incident_rates', 'boardPeriods'].map((n) => dash.data(n));
    el.classList.toggle('dash-skeleton', need.some((d) => d.status === 'loading'));
    if (need.some((d) => d.status === 'error' || d.status === 'missing')) { el.replaceChildren(mk('div', 'aw-err', 'Couldn’t load this comparison.')); return; }
    if (need.some((d) => d.status !== 'ok')) return;
    el.replaceChildren();
    const st = vsState();
    const { m, cap, outs, ad, lag, start } = st;
    if (!m) return;
    const today = today0();
    const W = Math.max(320, el.clientWidth || 700);
    const mg = { l: 62, r: 14 };
    const x = d3.scaleUtc().domain([start, d3.utcDay.offset(today, 20)]).range([mg.l, W - mg.r]);
    const capS = cap.map((r) => ({ ...r, ts: addMonths(r.t, lag) }));
    const capVis = capS.filter((r) => r.ts <= today);
    const capLine = (() => {
      const before = capS.filter((r) => r.ts <= start);
      const pts = (before.length ? [{ ...before[before.length - 1], ts: start }] : []).concat(capVis.filter((r) => r.ts > start));
      return pts.length ? pts.concat([{ ...pts[pts.length - 1], ts: today }]) : [];
    })();
    const capFmt = (v) => fmtCap(m.unit, v);
    const outName = outs.length ? outs[0].name : '';
    const adName = ad.length ? ad[0].series_name : '';
    const svgH = (h) => d3.select(el).append('svg').attr('width', W).attr('height', h).attr('viewBox', '0 0 ' + W + ' ' + h);
    const capColor = 'var(--cds-chart-status-critical)', outColor = dash.colors[1] || '#888', adColor = dash.colors[2] || '#aaa';
    const releases = (dash.data('models').data || []).filter((r) => asDate(r.date) >= start);
    const severe = (dash.data('incidents').data || []).filter((r) => r.kind === 'Incident' && r.severity === 4 && asDate(r.date) >= start);
    const yearTicks = d3.utcYear.range(d3.utcYear.ceil(start), today);
    const xTicks = yearTicks.length >= 2 ? yearTicks : d3.utcMonth.range(start, today, 2);
    const xFmt = yearTicks.length >= 2 ? d3.utcFormat('%Y') : d3.utcFormat('%b');

    function axisX(svg, y) {
      svg.append('g').attr('class', 'aw-axis').selectAll('text').data(xTicks).join('text').attr('x', (t) => x(t)).attr('y', y).attr('text-anchor', (t) => (+t <= +start ? 'start' : 'middle')).text(xFmt);
    }
    function gridY(svg, y, ticks, fmt, x0) {
      svg.append('g').attr('class', 'aw-grid').selectAll('line').data(ticks).join('line').attr('x1', mg.l).attr('x2', W - mg.r).attr('y1', (t) => y(t)).attr('y2', (t) => y(t));
      svg.append('g').attr('class', 'aw-axis').selectAll('text').data(ticks).join('text').attr('x', x0 || mg.l - 6).attr('y', (t) => y(t)).attr('dy', '0.32em').attr('text-anchor', 'end').text(fmt);
    }
    function panelTitle(svg, text, color, y) {
      const g = svg.append('g').attr('class', 'aw-ptitle');
      g.append('rect').attr('x', mg.l).attr('y', y - 8).attr('width', 8).attr('height', 8).attr('rx', 2).style('fill', color);
      g.append('text').attr('x', mg.l + 14).attr('y', y).text(text);
    }

    if (st.s.view === 'index') {
      const H = 340, t0 = 12, b0 = 24;
      const legend = mk('ul', 'aw-legend');
      el.append(legend);
      const svg = svgH(H).attr('role', 'img').attr('aria-label', 'Indexed comparison: ' + m.name + ', ' + outName + (adName ? ', ' + adName : '') + '. Each series equals 100 at its first value in the period shown; log scale.');
      const series = [];
      const idx = (pts, get) => { const v = pts.filter((p) => get(p) > 0); if (!v.length) return []; const b = get(v[0]); return v.map((p) => ({ t: p.__t, v: get(p) / b * 100 })); };
      series.push({ name: m.name + (lag ? ' (+' + lag + ' months)' : ''), color: capColor, pts: idx(capLine.map((r) => ({ ...r, __t: r.ts })), (r) => r.value), step: true });
      series.push({ name: outName, color: outColor, pts: idx(outs.filter((p) => p.value != null && !p.partial).map((p) => ({ ...p, __t: p.t1 })), (p) => p.value) });
      if (ad.length) series.push({ name: adName, color: adColor, pts: idx(ad.map((p) => ({ ...p, __t: p.t })), (p) => p.value), dashed: true });
      const allv = series.flatMap((s) => s.pts.map((p) => p.v));
      if (!allv.length) { el.replaceChildren(mk('div', 'aw-empty', 'No data in this period.')); return; }
      const y = d3.scaleLog().domain([Math.min(50, d3.min(allv) / 1.3), d3.max(allv) * 1.4]).range([H - b0, t0]);
      gridY(svg, y, logTicks(y), (t) => d3.format(',')(t));
      svg.append('line').attr('class', 'aw-ref').attr('x1', mg.l).attr('x2', W - mg.r).attr('y1', y(100)).attr('y2', y(100));
      series.forEach((s, i) => {
        if (!s.pts.length) return;
        svg.append('path').datum(s.pts).attr('class', 'aw-line' + (s.dashed ? ' is-dashed' : '')).style('stroke', s.color)
          .attr('d', d3.line().x((p) => x(p.t)).y((p) => y(p.v)).curve(s.step ? d3.curveStepAfter : d3.curveMonotoneX));
        if (!s.step) svg.append('g').selectAll('circle').data(s.pts).join('circle').attr('cx', (p) => x(p.t)).attr('cy', (p) => y(p.v)).attr('r', 3).style('fill', s.color)
          .append('title').text((p) => s.name + ' · ' + fmtDate(p.t) + ' · index ' + d3.format(',.0f')(p.v));
        const li = mk('li'); const sw = mk('span', 'aw-sw' + (s.dashed ? ' is-dashed' : '')); sw.style.background = s.color; li.append(sw, document.createTextNode(s.name)); legend.append(li);
      });
      axisX(svg, H - 6);
      return;
    }

    // separate panels
    const hasAd = ad.length > 0;
    const capH = 150, outH = 150, adH = hasAd ? 110 : 0, gap = 34, top = 30, bot = 22;
    const H = top + capH + gap + outH + (hasAd ? gap + adH : 0) + bot;
    const svg = svgH(H).attr('role', 'img').attr('aria-label', 'Comparison in separate panels: ' + m.name + ' (top), ' + outName + (hasAd ? ', ' + adName + ' (bottom)' : ' (bottom)') + '.');
    // releases band
    const rel = svg.append('g').attr('class', 'aw-rels');
    releases.forEach((r) => {
      const xx = x(asDate(r.date));
      rel.append('line').attr('x1', xx).attr('x2', xx).attr('y1', 6).attr('y2', 16).append('title').text(r.name + ' · ' + r.lab + ' · ' + fmtDate(asDate(r.date)));
    });
    svg.append('text').attr('class', 'aw-rels-label').attr('x', mg.l - 6).attr('y', 14).attr('text-anchor', 'end').text('Releases');
    // capability panel
    const cy0 = top, cy1 = top + capH;
    const cvals = capLine.map((r) => r.value);
    let yc;
    if (!cvals.length) yc = d3.scaleLinear().domain([0, 1]).range([cy1, cy0 + 14]);
    else if (m.scale === 'log') yc = d3.scaleLog().domain([d3.min(cvals) / 1.5, d3.max(cvals) * 1.5]).range([cy1, cy0 + 14]);
    else yc = d3.scaleLinear().domain([0, 100]).range([cy1, cy0 + 14]);
    gridY(svg, yc, m.scale === 'log' ? axisTicks(m.unit, yc) : [0, 50, 100], (t) => tickFmt(m.unit, t));
    panelTitle(svg, m.name + (lag ? ' · shifted ' + lag + ' months later' : ''), capColor, cy0 + 6);
    if (capLine.length) {
      svg.append('path').datum(capLine).attr('class', 'aw-line').style('stroke', capColor).attr('d', d3.line().x((r) => x(r.ts)).y((r) => yc(r.value)).curve(d3.curveStepAfter));
      svg.append('g').selectAll('circle').data(capVis.filter((r) => r.ts >= start)).join('circle').attr('cx', (r) => x(r.ts)).attr('cy', (r) => yc(r.value)).attr('r', 3.5).style('fill', capColor)
        .append('title').text((r) => r.model + ' · released ' + fmtDate(r.t) + ' · ' + capFmt(r.value));
    } else {
      svg.append('text').attr('class', 'aw-na-text').attr('x', (mg.l + W) / 2).attr('y', (cy0 + cy1) / 2).attr('text-anchor', 'middle').text('No results for this measure in this period');
    }
    // consequence panel
    const oy0 = cy1 + gap, oy1 = oy0 + outH;
    const ovals = outs.map((p) => p.value).filter((v) => v != null);
    const yo = d3.scaleLinear().domain([0, (d3.max(ovals) || 1) * 1.1]).nice(4).range([oy1, oy0 + 14]);
    gridY(svg, yo, yo.ticks(4), (t) => d3.format(',')(t));
    panelTitle(svg, outName || 'No series', outColor, oy0 + 6);
    const bars = svg.append('g').selectAll('rect').data(outs.filter((p) => p.value != null)).join('rect')
      .attr('x', (p) => x(p.t0 < start ? start : p.t0) + 1).attr('width', (p) => Math.max(1.5, x(p.t1) - x(p.t0 < start ? start : p.t0) - 2))
      .attr('y', (p) => yo(p.value)).attr('height', (p) => yo(0) - yo(p.value))
      .attr('class', (p) => 'aw-bar' + (p.partial ? ' is-partial' : '') + (p.curated && p.coverage !== 'tracked' ? ' is-curated' : ''))
      .style('fill', outColor);
    bars.append('title').text((p) => p.label + ': ' + d3.format(',')(p.value) + (p.partial ? ' (incomplete period)' : '') + (p.curated && p.coverage !== 'tracked' ? ' (notable cases only)' : ''));
    const sev = svg.append('g').attr('class', 'aw-sevmarks');
    severe.forEach((r) => {
      const xx = x(asDate(r.date));
      sev.append('path').attr('d', d3.symbol(d3.symbolDiamond, 34)()).attr('transform', 'translate(' + xx + ',' + (oy1 + 9) + ')').style('fill', capColor)
        .append('title').text('Severe incident: ' + r.title + ' · ' + fmtDate(asDate(r.date)));
    });
    // adoption panel
    if (hasAd) {
      const ay0 = oy1 + gap, ay1 = ay0 + adH;
      const ya = d3.scaleLinear().domain([0, d3.max(ad, (p) => p.value) * 1.1]).nice(3).range([ay1, ay0 + 14]);
      const unit = ad[0].unit;
      gridY(svg, ya, ya.ticks(3), (t) => (unit === '%' ? t + '%' : d3.format(',')(t) + 'M'));
      panelTitle(svg, adName, adColor, ay0 + 6);
      svg.append('path').datum(ad).attr('class', 'aw-line is-dashed').style('stroke', adColor).attr('d', d3.line().x((p) => x(p.t)).y((p) => ya(p.value)));
      svg.append('g').selectAll('circle').data(ad).join('circle').attr('cx', (p) => x(p.t)).attr('cy', (p) => ya(p.value)).attr('r', 3).style('fill', adColor)
        .append('title').text((p) => p.label + ': ' + (unit === '%' ? p.value + '%' : d3.format(',')(p.value) + ' million') + ' · ' + p.source);
    }
    axisX(svg, H - 4);
  });

  function pearson(a, b) {
    const n = a.length, ma = d3.mean(a), mb = d3.mean(b);
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
    return da && db ? num / Math.sqrt(da * db) : null;
  }
  dash.draw('vs-stats', (el) => {
    el.replaceChildren();
    if (['capability', 'metrics', 'incident_rates', 'boardPeriods'].some((n) => dash.data(n).status !== 'ok')) return;
    const st = vsState();
    const { m, aligned, lag } = st;
    if (!m) return;
    const usable = aligned.filter((a) => a.c != null && a.p.value != null && !a.p.partial);
    el.append(mk('span', 'aw-kpi-label', 'What the numbers show'));
    const big = mk('div', 'aw-vs-n');
    big.append(mk('b', '', String(usable.length)), mk('span', '', usable.length === 1 ? ' complete period with both series' : ' complete periods with both series'));
    el.append(big);
    if (usable.length >= 2) {
      const f = usable[0], l = usable[usable.length - 1];
      const capTxt = m.unit === '%' ? fmtCap(m.unit, f.c) + ' → ' + fmtCap(m.unit, l.c) : fmtCap(m.unit, f.c) + ' → ' + fmtCap(m.unit, l.c) + ' (' + (m.better === 'lower' ? fmtMult(f.c / l.c) + ' cheaper' : fmtMult(l.c / f.c)) + ')';
      const outTxt = d3.format(',')(f.p.value) + ' → ' + d3.format(',')(l.p.value) + (f.p.value > 0 ? ' (' + fmtMult(l.p.value / f.p.value) + ')' : '');
      const dl = mk('dl', 'aw-dl');
      dl.append(mk('dt', '', 'Capability' + (lag ? ' (' + lag + ' months earlier)' : '')), mk('dd', '', capTxt));
      dl.append(mk('dt', '', f.p.label + ' → ' + l.p.label), mk('dd', '', outTxt));
      el.append(dl);
    }
    const box = mk('div', 'aw-corr');
    box.append(mk('span', 'aw-kpi-label', 'Correlation of growth rates'));
    const curated = aligned.some((a) => a.p.curated);
    const pairs = usable.filter((a) => a.c > 0 && a.p.value > 0);
    const changes = [];
    for (let i = 1; i < pairs.length; i++) {
      const a = pairs[i - 1], b = pairs[i];
      changes.push([m.unit === '%' ? b.c - a.c : Math.log(b.c / a.c), Math.log(b.p.value / a.p.value)]);
    }
    if (curated) {
      box.append(mk('p', 'aw-corr-msg', 'Not calculated. This site’s records are a checked selection, not a systematic count, and before 2026 hold notable cases only.'));
    } else if (changes.length < MIN_CHANGES) {
      box.append(mk('p', 'aw-corr-msg', 'Not enough comparable observations: ' + changes.length + ' period-on-period ' + (changes.length === 1 ? 'change' : 'changes') + ' available, ' + MIN_CHANGES + ' needed.'));
    } else {
      const r = pearson(changes.map((c) => c[0]), changes.map((c) => c[1]));
      box.append(mk('b', 'aw-corr-r', r == null ? '—' : 'r = ' + d3.format('+.2f')(r)), mk('p', 'aw-note', 'Across ' + changes.length + ' changes. A correlation does not show that one causes the other.'));
    }
    el.append(box);
    const warn = [];
    if (aligned.some((a) => a.p.partial)) warn.push('The latest period is incomplete and is left out of these figures.');
    if (aligned.some((a) => a.c == null)) warn.push('The capability series starts later than some periods shown; those periods are left out.');
    if (!curated && st.s.out.indexOf('aiid') === 0) warn.push('Database totals for recent years keep rising as late reports are added.');
    if (warn.length) { const ul = mk('ul', 'aw-warnlist'); warn.forEach((w) => ul.append(mk('li', '', w))); el.append(ul); }
  });

  dash.draw('vs-defs', (el) => {
    el.replaceChildren();
    if (['metrics', 'incident_rates', 'boardPeriods', 'adoption'].some((n) => dash.data(n).status !== 'ok')) return;
    const st = vsState();
    const items = [];
    if (st.m) items.push(['Capability', st.m.name, st.m.definition, st.m.url, 'metrics', 'definition', 'key=' + enc(st.m.key)]);
    const o = outRows(st.s.out)[0];
    if (o) {
      if (o.src === 'boardPeriods') items.push(['Consequence', o.name, 'Incidents in this site’s verified records, by the quarter they became public. Before 2026 the records hold notable cases only.', '', null]);
      else items.push(['Consequence', o.name, o.note, o.url, 'incident_rates', 'note', 'id=' + enc(o.id)]);
    }
    const a = adoptRows(st.s.adopt)[0];
    if (a) items.push(['Adoption', a.series_name, a.note || 'Dated statements as published.', a.url, 'adoption', 'note', 'id=' + enc(a.id)]);
    items.forEach(([k, n, txt, url, src, field, where]) => {
      const b = mk('div', 'aw-vs-def');
      b.append(mk('span', 'aw-kpi-label', k));
      const p = mk('p');
      p.append(mk('b', '', n + '. '));
      const t = mk('span', '', txt || '');
      if (src) smark(t, src, field, where);
      p.append(t);
      if (safeUrl(url)) { p.append(document.createTextNode(' ')); p.append(link('Source ↗', url)); }
      b.append(p);
      el.append(b);
    });
  });

  // ---- research & methodology ----
  dash.draw('methods-metrics', (el) => {
    const d = dash.data('metrics');
    if (statusFill(el, d, 'the measures')) return;
    el.replaceChildren();
    const t = mk('table', 'aw-table');
    const th = mk('tr');
    ['Measure', 'Area', 'Run by', 'Coverage', 'Limits', 'Data'].forEach((h) => th.append(mk('th', '', h)));
    t.append(mk('thead')); t.tHead.append(th);
    const tb = mk('tbody');
    d.data.forEach((m) => {
      const w = 'key=' + enc(m.key);
      const tr = mk('tr');
      tr.append(smark(mk('td', '', m.name), 'metrics', 'name', w), smark(mk('td', '', m.area), 'metrics', 'area', w), smark(mk('td', '', m.evaluator), 'metrics', 'evaluator', w));
      tr.append(mk('td', 'aw-nowrap', m.status === 'available' ? fmtMonth(asDate(m.start)) + ' – ' + fmtMonth(asDate(m.end)) : 'Unavailable'));
      tr.append(smark(mk('td', '', m.limits), 'metrics', 'limits', w));
      const td = mk('td'); if (safeUrl(m.url)) td.append(link('Open ↗', m.url)); tr.append(td);
      tb.append(tr);
    });
    t.append(tb);
    el.append(t);
  });
  dash.draw('methods-sources', (el) => {
    const r = dash.data('incident_rates'), a = dash.data('adoption');
    if (statusFill(el, r.status !== 'ok' ? r : a, 'the sources')) return;
    el.replaceChildren();
    const groups = new Map();
    r.data.forEach((x) => { const g = groups.get(x.series) || { name: x.series_name, kind: 'Incidents', source: x.source, url: x.url, dates: [] }; g.dates.push(String(x.year)); groups.set(x.series, g); });
    a.data.forEach((x) => { const g = groups.get(x.series) || { name: x.series_name, kind: 'Adoption', source: x.source, url: x.url, dates: [] }; g.dates.push(x.date.slice(0, 7)); groups.set(x.series, g); });
    const t = mk('table', 'aw-table');
    const th = mk('tr');
    ['Series', 'Type', 'Source', 'Coverage', 'Points'].forEach((h) => th.append(mk('th', '', h)));
    t.append(mk('thead')); t.tHead.append(th);
    const tb = mk('tbody');
    groups.forEach((g) => {
      const tr = mk('tr');
      const ds = g.dates.slice().sort();
      tr.append(mk('td', '', g.name), mk('td', '', g.kind));
      const td = mk('td'); td.append(link(g.source + ' ↗', g.url)); tr.append(td);
      tr.append(mk('td', 'aw-nowrap', ds[0] + ' – ' + ds[ds.length - 1]), mk('td', '', String(ds.length)));
      tb.append(tr);
    });
    t.append(tb);
    el.append(t);
  });
  dash.draw('methods-updated', (el) => {
    el.replaceChildren();
    const names = [['incidents', 'Incidents'], ['capability', 'Capability'], ['incident_rates', 'Incident counts'], ['adoption', 'Adoption'], ['models', 'Releases'], ['voices', 'Commentary']];
    const dl = mk('dl', 'aw-dl aw-dl-tight');
    names.forEach(([n, label]) => {
      const d = dash.data(n);
      const meta = d && Array.isArray(d.meta) ? d.meta : [];
      const item = meta.find((x) => x && x.label === 'Last checked');
      const t = item ? Date.parse(item.value) : NaN;
      dl.append(mk('dt', '', label), mk('dd', '', isNaN(t) ? '—' : new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })));
    });
    el.append(mk('span', 'aw-kpi-label', 'Last checked'), dl);
  });

  // ---- listeners: navigation and comparison controls ----
  document.querySelectorAll('.aw [data-aw-nav]').forEach((a) => {
    a.addEventListener('click', (ev) => {
      const id = (a.getAttribute('href') || '').slice(1);
      const t = document.getElementById(id);
      if (t) { ev.preventDefault(); t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    });
  });
  {
    // highlight the section whose heading has reached the top, just under the sticky bars
    const navs = [...document.querySelectorAll('.aw [data-aw-nav]')];
    const targets = navs.map((a) => document.getElementById((a.getAttribute('href') || '').slice(1)));
    let lock = 0;
    const setOn = (i) => navs.forEach((a, k) => a.classList.toggle('is-on', k === i));
    const spy = () => {
      if (Date.now() < lock) return;
      const nav = document.querySelector('.aw-nav');
      const line = (nav ? nav.getBoundingClientRect().bottom : 0) + 140;
      let on = -1;
      targets.forEach((t, i) => { if (t && t.getBoundingClientRect().top <= line) on = i; });
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) on = targets.length - 1;
      setOn(on);
    };
    navs.forEach((a, i) => a.addEventListener('click', () => { setOn(i); lock = Date.now() + 900; setTimeout(spy, 950); }));
    let ticking = false;
    window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; spy(); }); } }, { passive: true });
    window.addEventListener('resize', spy);
    spy();
  }
  document.querySelectorAll('.aw [data-aw-vs]').forEach((sel) => {
    const k = sel.getAttribute('data-aw-vs');
    sel.value = AW.vs[k];
    sel.addEventListener('change', () => { AW.vs[k] = sel.value; vsRedraw(); });
  });

  // ---- overview stat strip ----
  function delta(dir, main, period, src, field, where) {
    const e = mk('span', 'aw-delta ' + (dir > 0 ? 'is-up' : dir < 0 ? 'is-down' : 'is-flat'));
    e.append(mk('span', 'aw-delta-a', dir > 0 ? '▲' : dir < 0 ? '▼' : '●'));
    const n = mk('b', '', main);
    if (src) smark(n, src, field, where);
    e.append(n, mk('span', 'aw-delta-p', '(' + period + ')'));
    e.setAttribute('aria-label', (dir > 0 ? 'Up ' : dir < 0 ? 'Down ' : 'No change ') + main + ' over ' + period);
    return e;
  }
  const STAT_CAP = {
    horizon: { key: 'metr_th2', label: 'Task length', show: 'change' },
    cyber: { key: 'cybench', label: 'Hacking skill', show: 'latest' },
    cost: { key: 'cost_gpqa75', label: 'Cost of expertise', show: 'change' },
  };
  dash.draw('stat', (el) => {
    const kind = el.getAttribute('data-stat');
    const src = el.getAttribute('data-source');
    const d = dash.data(src);
    el.classList.toggle('dash-skeleton', d.status === 'loading');
    el.replaceChildren();
    const lab = (t) => mk('span', 'aw-stat-k', t);
    const val = (t, field, where, dl) => { const row = mk('span', 'aw-stat-row'); row.append(smark(mk('span', 'aw-stat-v', t), src, field, where)); if (dl) row.append(dl); return row; };
    const foot = mk('span', 'aw-stat-f');
    const b = (t, field, where) => smark(mk('b', '', t), src, field, where);
    const txt = (t) => document.createTextNode(t);
    if (d.status !== 'ok' || !Array.isArray(d.data)) { el.append(lab(' '), mk('span', 'aw-stat-v', '—')); return; }
    if (STAT_CAP[kind]) {
      const c = STAT_CAP[kind];
      const r = d.data.find((x) => x.key === c.key);
      if (!r || r.latest == null) { el.append(lab(c.label), mk('span', 'aw-stat-v', '—')); return; }
      const w = 'key=' + enc(r.key);
      const since = fmtMonth(asDate(r.first_date));
      if (kind === 'horizon') {
        const dh = r.change12 != null ? delta(r.change12 > 1 ? 1 : r.change12 < 1 ? -1 : 0, fmtMult(r.change12), '12 months', src, 'change12', w) : null;
        el.append(lab(c.label), val(fmtMult(r.change), 'change', w, dh));
        const hrs = (v) => (v >= 60 ? d3.format(',')(Math.round(v / 60)) + ' hours' : Math.round(v) + ' minutes');
        foot.append(txt('AI agents finish tasks that take a skilled person '), b(hrs(r.latest), 'latest', w), txt(', half the time; '), b(hrs(r.first), 'first', w), txt(' in ' + since + ' · METR'));
      } else if (kind === 'cyber') {
        const dc = r.change12 != null ? delta(Math.sign(r.change12), (r.change12 > 0 ? '+' : '') + d3.format('.0f')(r.change12) + ' pts', '12 months', src, 'change12', w) : null;
        el.append(lab(c.label), val(Math.round(r.latest) + '%', 'latest', w, dc));
        foot.append(txt('of professional hacking challenges solved unaided, from '), b(fmtCap(r.unit, r.first), 'first', w), txt(' in ' + since + ' · Cybench'));
      } else {
        const dk = r.change12 != null ? delta(r.change12 > 1 ? -1 : r.change12 < 1 ? 1 : 0, (r.change12 >= 1 ? fmtMult(r.change12) + ' cheaper' : fmtMult(1 / r.change12) + ' dearer'), '12 months', null) : null;
        if (dk) smark(dk.querySelector('b'), src, 'change12', w);
        el.append(lab(c.label), val(fmtMult(r.change), 'change', w, dk));
        foot.append(txt('cheaper to get 75% on PhD-level science questions than in ' + since + ' · Epoch AI'));
      }
    } else if (kind === 'last30' || kind === 'verified') {
      const r = d.data[0];
      if (!r) return;
      const w = null;
      if (kind === 'last30') {
        const row = mk('span', 'aw-stat-row');
        row.append(smark(mk('span', 'aw-stat-v', d3.format(',')(r.last30)), 'kpi', 'last30', null),
          delta(Math.sign(r.change30), (r.change30 > 0 ? '+' : '') + r.change30, 'vs prior 30 days', 'kpi', 'change30', null));
        el.append(lab('Last 30 days'), row);
        foot.append(txt('verified AI incidents made public'));
      } else {
        const row = mk('span', 'aw-stat-row');
        row.append(smark(mk('span', 'aw-stat-v', d3.format(',')(r.incidents)), 'kpi', 'incidents', null),
          delta(Math.sign(r.last7), '+' + r.last7, '7 days', 'kpi', 'last7', null));
        el.append(lab('Verified incidents'), row);
        foot.append(smark(mk('b', '', String(r.severe)), 'kpi', 'severe', null), txt(' severe · '), smark(mk('b', '', String(r.autonomous)), 'kpi', 'autonomous', null), txt(' run by AI acting autonomously'));
      }
      el.querySelectorAll('[data-source="kpi"]').forEach((e) => e.setAttribute('data-row', '0'));
    } else if (kind === 'world') {
      const r = d.data[0];
      if (!r) { el.append(lab('Reported worldwide'), mk('span', 'aw-stat-v', '—')); return; }
      const row = mk('span', 'aw-stat-row');
      row.append(smark(mk('span', 'aw-stat-v', fmtMult(r.multiple)), 'aiidGrowth', 'multiple', null),
        delta(Math.sign(r.pct_change), (r.pct_change > 0 ? '+' : '') + r.pct_change + '%', r.last_year + ' vs ' + r.prev_year, 'aiidGrowth', 'pct_change', null));
      el.append(lab('Reported worldwide'), row);
      foot.append(txt('AI incidents a year, '), smark(mk('b', '', d3.format(',')(r.first)), 'aiidGrowth', 'first', null), txt(' in ' + r.first_year + ' to '),
        smark(mk('b', '', d3.format(',')(r.last)), 'aiidGrowth', 'last', null), txt(' in ' + r.last_year + ' · AI Incident Database'));
      el.querySelectorAll('[data-source="aiidGrowth"]').forEach((e) => e.setAttribute('data-row', '0'));
    }
    el.append(foot);
  });

  // ---- bottom news ticker ----
  const domId = (pre, id) => pre + String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
  function flash(t) {
    if (!t) return;
    t.scrollIntoView({ behavior: 'smooth', block: 'center' });
    t.classList.remove('is-flash'); void t.offsetWidth; t.classList.add('is-flash');
    setTimeout(() => t.classList.remove('is-flash'), 2600);
  }
  function tickerGo(it) {
    if (it.kind === 'rec') {
      const all = dash.data('incidents').data || [];
      if (!filtered(all).some((x) => x.id === it.id)) {
        AW.vector = ''; AW.region = ''; AW.basis = ''; AW.activity = ''; AW.category = ''; AW.mode = ''; AW.severity = ''; AW.q = '';
        document.querySelectorAll('.aw .aw-search').forEach((i) => { i.value = ''; });
      }
      if (filtered(all).findIndex((x) => x.id === it.id) >= 15) AW.showAll = true;
      AW.openRec = it.id;
      redrawLog();
      requestAnimationFrame(() => requestAnimationFrame(() => flash(document.getElementById(domId('rec-', it.id)))));
    } else {
      flash(document.getElementById('wire-' + it.i));
    }
  }
  function tickWhen(t) {
    if (!t || isNaN(t)) return '';
    const days = Math.floor((today0() - new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()))) / DAY);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : d3.utcFormat('%-d %b')(t);
  }
  dash.draw('ticker', (el) => {
    const inc = dash.data('incidents'), w = dash.data('wire');
    el.classList.toggle('dash-skeleton', inc.status === 'loading' && w.status === 'loading');
    el.replaceChildren();
    const label = mk('span', 'aw-tk-label');
    el.append(label);
    const items = [];
    if (inc.status === 'ok' && Array.isArray(inc.data)) {
      inc.data.slice().sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)).slice(0, 10)
        .forEach((r) => items.push({ kind: 'rec', id: r.id, url: safeUrl(r.url), t: asDate(r.date), title: r.title, sev: r.severity, sort: r.date }));
    }
    if (w.status === 'ok' && Array.isArray(w.data)) {
      w.data.forEach((r, i) => {
        if (i >= 8 || !r || !r.title || !safeUrl(r.url)) return;
        const t = r.date ? new Date(r.date) : null;
        const ok = t && !isNaN(t);
        items.push({ kind: 'wire', i: i, t: ok ? t : null, timed: ok && !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date).trim()), title: r.title, sort: ok ? t.toISOString().slice(0, 10) : '' });
      });
    }
    items.sort((a, b) => b.sort.localeCompare(a.sort));
    const todayS = new Date().toISOString().slice(0, 10);
    const in24 = (it) => (it.kind === 'wire' && it.timed ? Date.now() - it.t.getTime() <= DAY && Date.now() >= it.t.getTime() - 36e5 : it.sort === todayS);
    const recent = items.filter(in24);
    const use24 = recent.length >= 3;
    if (use24) { items.length = 0; recent.forEach((it) => items.push(it)); }
    label.append(mk('span', 'aw-dot'), document.createTextNode(use24 ? 'Last 24 hrs' : 'Latest'));
    label.title = use24 ? 'Verified items dated today and live-feed items from the last 24 hours' : 'Fewer than three items in the last 24 hours, so showing the newest';
    if (!items.length) { el.append(mk('span', 'aw-tk-empty', inc.status === 'loading' ? 'Loading the latest…' : 'No new items')); return; }
    const vp = mk('div', 'aw-tk-vp');
    const track = mk('div', 'aw-tk-track');
    const make = (it, dup) => {
      const isLink = it.kind === 'rec' && it.url;
      const b = mk(isLink ? 'a' : 'button', 'aw-tk-item');
      if (isLink) { b.href = it.url; b.target = '_blank'; b.rel = 'noopener noreferrer'; } else b.type = 'button';
      if (dup) { b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); }
      const when = tickWhen(it.t);
      if (when) b.append(mk('span', 'aw-tk-time', when));
      const tag = it.kind === 'rec' ? (it.sev === 4 ? 'Severe' : 'Verified') : 'Unverified';
      b.append(mk('span', 'aw-tk-tag ' + (it.kind === 'rec' ? (it.sev === 4 ? 'is-sev' : 'is-ver') : 'is-unv'), tag));
      const t = mk('span', 'aw-tk-title', it.title);
      if (!dup) {
        if (it.kind === 'rec') smark(t, 'incidents', 'title', 'id=' + enc(it.id));
        else { t.setAttribute('data-source', 'wire'); t.setAttribute('data-field', 'title'); t.setAttribute('data-row', String(it.i)); }
      }
      b.append(t);
      if (!isLink) b.addEventListener('click', () => tickerGo(it));
      return b;
    };
    items.forEach((it) => track.append(make(it, false)));
    items.forEach((it) => track.append(make(it, true)));
    const chars = items.reduce((n, it) => n + it.title.length + 22, 0);
    track.style.animationDuration = Math.max(40, Math.round(chars * 0.13)) + 's';
    vp.append(track);
    el.append(vp);
  });

  // ---- while you were asleep: three independent latest items ----
  dash.draw('asleep', (el) => {
    const d = dash.data('asleep');
    if (statusFill(el, d, 'the latest developments')) return;
    el.replaceChildren();
    AW.asOpen = AW.asOpen || {};
    const days = (s) => Math.max(0, Math.round((today0() - asDate(s)) / 864e5));
    ['Capability', 'Consequence', 'Incident'].forEach((p) => {
      const r = d.data.find((x) => x.panel === p);
      if (!r) return;
      const w = 'id=' + enc(r.id);
      const open = !!AW.asOpen[p];
      const c = mk('article', 'aw-as' + (open ? ' is-open' : ''));
      const n = days(r.date);
      const ago = n === 0 ? 'today' : n === 1 ? '1 day ago' : n + ' days ago';
      const meta = mk('div', 'aw-as-m');
      meta.append(mk('span', 'aw-as-s', r.status), mk('b', '', fmtDate(asDate(r.date))), mk('span', '', ago));
      c.append(mk('span', 'aw-as-k', p),
        smark(mk('h3', 'aw-as-h', r.headline), 'asleep', 'headline', w),
        smark(mk('p', 'aw-as-p', r.summary || r.what), 'asleep', 'summary', w),
        meta);
      const btn = mk('button', 'aw-as-more', open ? 'Less ▴' : 'Why it matters and sources ▾');
      btn.type = 'button'; btn.setAttribute('aria-expanded', String(open));
      btn.addEventListener('click', () => { AW.asOpen[p] = !open; dash.draw('asleep'); });
      c.append(btn);
      const more = mk('div', open ? 'aw-as-detail' : 'aw-as-detail is-empty');
      if (open) {
        more.append(smark(mk('p', 'aw-as-p', r.what), 'asleep', 'what', w));
        const why = mk('p', 'aw-as-p'); why.append(mk('b', '', 'Why it matters. '), document.createTextNode(r.why));
        more.append(smark(why, 'asleep', 'why', w));
        const ev = mk('p', 'aw-as-p'); ev.append(mk('b', '', 'Evidence. '), document.createTextNode(r.basis + '. '), link(r.source + ' ↗', r.url));
        more.append(ev);
      }
      c.append(more);
      el.append(c);
    });
  });
  // ---- freshness: when the feed last changed ----
  dash.draw('freshness', (el) => {
    const ts = ['incidents', 'wire', 'asleep'].map((n) => {
      const m = (dash.data(n).meta || []).find((x) => x && x.label === 'Last checked');
      return m ? Date.parse(m.value) : NaN;
    }).filter((t) => !isNaN(t));
    el.replaceChildren();
    if (!ts.length) return;
    const t = Math.max(...ts);
    const mins = Math.max(0, Math.round((Date.now() - t) / 6e4));
    const ago = mins < 60 ? mins + ' min ago' : mins < 2880 ? Math.round(mins / 60) + ' h ago' : Math.round(mins / 1440) + ' days ago';
    const state = mins <= 1560 ? 'is-fresh' : mins <= 3000 ? 'is-aging' : 'is-stale'; // daily update: green within 26 h, amber within 50 h
    el.className = 'aw-fresh ' + state;
    const when = new Date(t).toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    el.append(mk('span', 'aw-fresh-dot'), mk('span', '', 'Intelligence feed last updated '), mk('b', '', when + ' UK'), mk('span', 'aw-fresh-ago', ' · ' + ago));
  });
  setInterval(() => dash.draw('freshness'), 60000);

  // ---- simple incident view: breakdown bars and one-line records ----
  const CAT_SHORT = { 'Loss of life': 'Loss of life', 'AI-assisted cyberattack': 'Cyberattack', 'Autonomous-agent security incident': 'Agent security', 'Fraud and impersonation': 'Fraud',
    'Misinformation and manipulation': 'Misinformation', 'Data leakage and privacy breach': 'Data leak', 'AI system failure': 'AI failure',
    'Physical-world or robotic incident': 'Physical', 'Safety and alignment failure': 'Safety failure' };
  const MODE_SHORT = { 'Human used AI as a tool': 'AI as a tool', 'AI acted autonomously': 'Autonomous AI', 'AI malfunction or failure': 'Malfunction',
    'Attack on an AI system': 'AI targeted', 'AI-enabled, autonomy not established': 'Unclear' };
  const SEV_SHORT = { '4 · Severe': 'Severe', '3 · Serious': 'Serious', '2 · Moderate': 'Moderate', '1 · Limited': 'Limited' };
  const SEV_FILL = { 4: 'var(--cds-chart-status-critical)', 3: 'color-mix(in srgb, var(--cds-chart-status-critical) 68%, var(--color-panel))',
    2: 'color-mix(in srgb, var(--cds-chart-status-critical) 38%, var(--color-panel))', 1: 'color-mix(in srgb, var(--color-fg-muted) 55%, var(--color-panel))' };
  const LIFE = 'Loss of life', LIFE_COL = '#9b1c22';
  dash.draw('breakdown', (el) => {
    const dims = [
      { label: 'Harm', src: 'byCategory', key: 'category', state: 'category', short: CAT_SHORT, color: (r, i) => (r.category === LIFE ? LIFE_COL : dash.colors[(i - 1) % dash.colors.length]) },
      { label: 'AI’s role', src: 'byMode', key: 'ai_mode', state: 'mode', short: MODE_SHORT, color: (r, i) => dash.colors[(i + 3) % dash.colors.length] },
      { label: 'Severity', src: 'bySeverity', key: 'severity', state: 'severity', short: SEV_SHORT, color: (r) => SEV_FILL[r.level] },
    ];
    const ds = dims.map((d) => dash.data(d.src));
    el.classList.toggle('dash-skeleton', ds.some((d) => d.status === 'loading'));
    if (ds.some((d) => d.status === 'error' || d.status === 'missing')) { el.replaceChildren(mk('div', 'aw-err', 'Couldn’t load the breakdown.')); return; }
    if (ds.some((d) => d.status !== 'ok')) return;
    el.replaceChildren();
    dims.forEach((dim, k) => {
      const rows = ds[k].data.map((r, i) => ({ ...r, col: dim.color(r, i) })).filter((r) => r.count > 0)
        .sort((a, b) => (dim.key === 'severity' ? b.level - a.level : b.count - a.count));
      const total = d3.sum(rows, (r) => r.count) || 1;
      const line = mk('div', 'aw-brk');
      line.append(mk('span', 'aw-brk-k', dim.label));
      const bar = mk('div', 'aw-brk-bar');
      const chips = mk('div', 'aw-brk-chips');
      rows.forEach((r) => {
        const val = r[dim.key];
        const on = AW[dim.state] === val, dim0 = AW[dim.state] && !on;
        const w = dim.key + '=' + enc(val);
        const seg = mk('span', 'aw-brk-seg');
        seg.style.width = (r.count / total * 100) + '%';
        seg.style.background = r.col;
        if (dim0) seg.style.opacity = '0.25';
        seg.title = (dim.short[val] || val) + ': ' + r.count;
        bar.append(seg);
        const isLife = val === LIFE;
        const open = AW.brkOpen && AW.brkOpen.k === k && AW.brkOpen.v === val;
        const chip = mk('button', 'aw-chip aw-chip-open' + (isLife ? ' aw-chip-deaths' : '') + (open ? ' is-open' : ''));
        chip.type = 'button'; chip.setAttribute('aria-expanded', String(open));
        chip.title = val + (r.description ? ' — ' + r.description : '') + ' · click to list';
        chip.addEventListener('click', () => { AW.brkOpen = open ? null : { k: k, v: val, all: false }; dash.draw('breakdown'); });
        const dot = mk('span', 'aw-chip-dot'); dot.style.background = r.col;
        chip.append(dot, smark(mk('span', '', dim.short[val] || val), dim.src, dim.key, w), smark(mk('b', '', String(r.count)), dim.src, 'count', w));
        chip.append(mk('span', 'aw-chip-arrow', open ? '▴' : '▾'));
        chips.append(chip);
      });
      line.append(bar, chips);
      if (AW.brkOpen && AW.brkOpen.k === k) openList(line, dim, rows.find((r) => r[dim.key] === AW.brkOpen.v));
      el.append(line);
    });
  });
  // a chip opens the records behind it, under its own row
  const OPEN_LIMIT = 3;
  function openList(line, dim, r) {
    const dd = dash.data('incidents');
    if (!r || dd.status !== 'ok') return;
    const val = r[dim.key];
    const match = dim.key === 'category' ? (x) => x.category === val
      : dim.key === 'ai_mode' ? (x) => x.ai_mode === val
      : (x) => x.kind === 'Incident' && x.severity === r.level;
    const rows = dd.data.filter(match).sort((a, b) => b.date.localeCompare(a.date));
    if (!rows.length) return;
    const box = mk('div', 'aw-dbox' + (val === LIFE ? ' is-life' : ''));
    const head = mk('p', 'aw-brk-note');
    head.append(mk('b', '', (dim.short[val] || val) + ' · ' + rows.length + (rows.length === 1 ? ' record' : ' records') + '. '));
    if (val === LIFE) head.append(document.createTextNode('One death each. Counted only where a court or government investigation found AI caused or contributed to the death. Chatbot lawsuits are not counted: none has a finding yet.'));
    else if (r.description) head.append(document.createTextNode(r.description.charAt(0).toUpperCase() + r.description.slice(1) + '.'));
    box.append(head);
    const ul = mk('ul', 'aw-dlist');
    (AW.brkOpen.all ? rows : rows.slice(0, OPEN_LIMIT)).forEach((x) => {
      const w = 'id=' + enc(x.id);
      const li = mk('li');
      li.append(mk('span', 'aw-dlist-d', fmtMonth(asDate(x.date))));
      const t = mk('span', 'aw-dlist-t');
      const tags = [x.kind !== 'Incident' ? x.kind : (x.severity ? SEV_SHORT[sevLabel(x.severity)] || '' : ''), x.basis].filter(Boolean).join(' · ');
      t.append(smark(mk('b', '', x.title), 'incidents', 'title', w), document.createTextNode(' '),
        smark(mk('span', 'aw-dlist-f', x.summary + ' '), 'incidents', 'summary', w), link(x.source + ' ↗', x.url),
        mk('span', 'aw-dlist-tag', tags));
      li.append(t);
      ul.append(li);
    });
    box.append(ul);
    if (rows.length > OPEN_LIMIT) {
      const more = mk('button', 'aw-chip aw-dlist-more', AW.brkOpen.all ? 'Show fewer' : 'Show all ' + rows.length + '…');
      more.type = 'button';
      more.addEventListener('click', () => { AW.brkOpen.all = !AW.brkOpen.all; dash.draw('breakdown'); });
      box.append(more);
    }
    line.append(box);
  }

  const ROW_LIMIT = 15;
  const fmtDay = d3.utcFormat('%-d %b %Y');
  dash.draw('rows', (el) => {
    const d = dash.data('incidents');
    if (statusFill(el, d, 'the records')) return;
    el.replaceChildren();
    const rows = filtered(d.data);
    if (!rows.length) { el.append(mk('div', 'aw-empty', 'No incidents match.')); return; }
    (AW.showAll ? rows : rows.slice(0, ROW_LIMIT)).forEach((r) => {
      const art = mk('article', 'aw-row' + (AW.openRec === r.id ? ' is-open' : ''));
      art.id = domId('rec-', r.id);
      const head = mk('button', 'aw-row-head');
      head.type = 'button';
      head.setAttribute('aria-expanded', String(AW.openRec === r.id));
      head.append(mark(mk('time', 'aw-row-date', fmtDay(asDate(r.date))), 'date', r.id));
      if (r.kind === 'Incident' && r.severity) {
        const sv = mark(mk('span', 'aw-row-sev', String(r.severity)), 'severity', r.id);
        sv.style.background = SEV_FILL[r.severity];
        sv.title = sevLabel(r.severity);
        head.append(sv);
      } else head.append(mark(mk('span', 'aw-row-kind', r.kind === 'Advisory' ? 'ADV' : 'RPT'), 'kind', r.id));
      head.append(mark(mk('span', 'aw-row-title', r.title), 'title', r.id));
      const tags = mk('span', 'aw-row-tags');
      if (r.category) tags.append(mark(mk('span', 'aw-row-tag', CAT_SHORT[r.category] || r.category), 'category', r.id));
      if (r.ai_mode) tags.append(mark(mk('span', 'aw-row-tag is-mode', MODE_SHORT[r.ai_mode] || r.ai_mode), 'ai_mode', r.id));
      head.append(tags, mk('span', 'aw-row-chev', '›'));
      head.addEventListener('click', () => { AW.openRec = AW.openRec === r.id ? '' : r.id; dash.draw('rows'); });
      art.append(head);
      if (AW.openRec === r.id) {
        const body = mk('div', 'aw-row-body');
        body.append(mark(mk('p', '', r.summary), 'summary', r.id));
        if (r.impact) { const p = mk('p', 'aw-row-impact'); p.append(mk('b', '', 'Impact '), mark(mk('span', '', r.impact), 'impact', r.id)); body.append(p); }
        const meta = mk('p', 'aw-row-meta');
        const bits = [[r.target, 'target'], [r.country, 'country'], [r.tool && r.tool !== '-' ? 'Tool: ' + r.tool : '', 'tool'], [r.basis, 'basis'], [r.when ? 'Happened: ' + r.when : '', 'when'], [r.ai_mode, 'ai_mode']].filter((b) => b[0]);
        bits.forEach(([t, f], i) => { if (i) meta.append(document.createTextNode(' · ')); meta.append(mark(mk('span', '', t), f, r.id)); });
        body.append(meta);
        const src = mk('p', 'aw-row-meta');
        const u = safeUrl(r.url);
        const a = u ? mk('a', '', r.source + ' ↗') : mk('span', '', r.source);
        if (u) { a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
        src.append(document.createTextNode('Source: '), mark(a, 'source', r.id));
        body.append(src);
        art.append(body);
      }
      el.append(art);
    });
    if (rows.length > ROW_LIMIT) {
      const b = mk('button', 'aw-btn aw-feed-more', AW.showAll ? 'Show the newest ' + ROW_LIMIT : 'Show all ' + rows.length);
      b.type = 'button';
      b.addEventListener('click', () => { AW.showAll = !AW.showAll; dash.draw('rows'); dash.draw('count'); });
      el.append(b);
    }
  });
})();
