// n8n Code node: "Score and compare" (workflow: SEO Monthly: Audit)
// Paste into the node's JavaScript field. Mode: runOnceForAllItems.

const ai = $input.first().json;   // output of Read Claude reply
const d = $('Extract facts').first().json;
const catalog = Object.fromEntries($('Get checks').all().map(i => [i.json.check_id, i.json]));
const last = $('Get last run').first().json || {};
const parse = v => typeof v === 'string' ? JSON.parse(v) : (v || null);
const prev = parse(last.findings) || [];
const prevCats = parse(last.categories) || {};
const run = d.run_date;
const SEV = { Low: 0, Medium: 1, High: 2, Critical: 3 };
const norm = u => String(u || '').replace(/[?#].*$/, '').replace(/\/$/, '');

// 0. Keep finding IDs stable: if Claude invented a new other- ID for an issue that was in the
//    previous report under another ID, put the old ID back (same category, similar title)
const words = s => new Set((String(s || '').toLowerCase().match(/[a-z0-9]{4,}/g) || []).map(w => w.replace(/s$/, '')));
const similar = (a, b) => { const A = words(a), B = words(b); const n = [...A].filter(w => B.has(w)).length; return n / Math.max(1, Math.min(A.size, B.size)); };
const prevIds = new Set(prev.map(f => f.id));
const usedIds = new Set(ai.findings.map(f => f.id));
for (const f of ai.findings) {
  if (prevIds.has(f.id) || catalog[f.id]) continue;
  const match = prev.filter(p => !usedIds.has(p.id) && p.category === f.category)
    .map(p => [p, similar(p.title, f.title)]).sort((x, y) => y[1] - x[1])[0];
  if (match && match[1] >= 0.6) { usedIds.delete(f.id); f.id = match[0].id; usedIds.add(f.id); }
}

// 0b. A code check that Claude filed under an other- ID (same category, a shared URL) takes the
//     catalog ID when the titles match the check; alias keeps the old ID's history (first seen, open/new status)
const alias = {};
for (const c of d.code_findings) {
  if (ai.findings.some(f => f.id === c.id)) continue;
  const cat = catalog[c.id]?.category;
  if (!cat) continue;
  const curls = new Set((c.urls || []).map(norm));
  const f = ai.findings.find(f => f.id.startsWith('other-') && f.category === cat && (f.urls || []).some(u => curls.has(norm(u)))
    && similar(f.title, catalog[c.id].fires_when) >= 0.3);
  if (f) { alias[c.id] = f.id; f.id = c.id; }
}

// 1. Make sure no code-detected finding was silently lost
const found = new Set(ai.findings.map(f => f.id));
const dropped = new Set((ai.dropped || []).map(x => x.id));
d.code_findings.filter(c => !found.has(c.id) && !dropped.has(c.id)).forEach(c => ai.findings.push({
  id: c.id, severity: catalog[c.id]?.severity || 'Medium',
  category: catalog[c.id]?.category || { links: 'offpage', perf: 'performance', img: 'images', schema: 'schema', geo: 'geo', onpage: 'onpage', content: 'content', local: 'local', gsc: 'onpage' }[c.id.split('-')[0]] || 'technical',
  title: catalog[c.id]?.fires_when || c.id, urls: c.urls, evidence: c.notes.join('; ') || c.urls.join(', '),
  fix: 'See the check definition.', observation: '', depends_on: '',
  failure_check: 'Next run: this check no longer fires.', leading_indicator: ''
}));

// 2. Performance score from PSI
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const mob = avg(d.psi.filter(p => p.lab && p.strategy === 'mobile').map(p => p.lab.score));
const desk = avg(d.psi.filter(p => p.lab && p.strategy === 'desktop').map(p => p.lab.score));
const performance = mob == null ? null : Math.round(desk == null ? mob : 0.7 * mob + 0.3 * desk);
const categories = { ...ai.category_scores, performance };

// 3. Health score, re-normalised if a category is missing
const W = { technical: 22, content: 23, onpage: 20, schema: 10, performance: 10, geo: 10, images: 5 };
let num = 0, den = 0;
for (const [k, w] of Object.entries(W)) if (categories[k] != null) { num += categories[k] * w; den += w; }
const overall = Math.round(num / den);

// 4. Search traffic vs the previous run (only when Google is connected)
const a = d.analytics || {};
const prevA = parse(last.analytics) || {};
const pct = (now, before) => (now != null && before) ? Math.round((now - before) / before * 100) : null;
const gscT = a.gsc?.totals || null, ga4T = a.ga4?.totals || null;
const traffic = (gscT || ga4T) ? {
  date_range: a.gsc?.date_range || a.ga4?.date_range || null,
  clicks: gscT?.clicks ?? null, impressions: gscT?.impressions ?? null,
  ctr: gscT?.ctr ?? null, position: gscT?.position ?? null,
  sessions: ga4T?.sessions ?? null,
  clicks_change_pct: pct(gscT?.clicks, prevA.gsc?.totals?.clicks),
  impressions_change_pct: pct(gscT?.impressions, prevA.gsc?.totals?.impressions),
  sessions_change_pct: pct(ga4T?.sessions, prevA.ga4?.totals?.sessions),
  top_queries: (a.gsc?.top_queries || []).slice(0, 10),
  top_pages: (a.gsc?.pages || []).slice(0, 10)
} : null;
const drops = traffic ? [['Search clicks', traffic.clicks_change_pct], ['Organic sessions', traffic.sessions_change_pct]]
  .filter(([, v]) => v != null && v <= -20) : [];
if (drops.length && !ai.findings.some(f => f.id === 'traffic-drop')) ai.findings.push({
  id: 'traffic-drop', severity: 'High', category: 'traffic',
  title: 'Organic search traffic fell 20% or more since the last report',
  urls: [d.client.domain],
  evidence: drops.map(([n, v]) => `${n} ${v}%`).join('; ') + ` (period to ${traffic.date_range?.end || 'n/a'}, vs the previous report)`,
  fix: 'In Search Console, check Pages (indexing), Manual actions and which pages lost clicks. Compare the dates with confirmed Google updates and recent site changes.',
  observation: 'A site-wide drop usually has one cause: an indexing problem, a site change or a Google update.',
  depends_on: 'Needs two runs with Google connected.',
  failure_check: 'Next report: clicks and sessions are still 20%+ below the earlier level.',
  leading_indicator: 'Daily clicks in Search Console over the next 7 days.'
});
// 4b. Off-site data: real-user speed (Chrome UX Report) and backlinks (Bing, Common Crawl)
const off = d.offsite || {};
const prevOff = prevA.offsite || {};
const bing = off.backlinks?.bing || null;
const cc = off.backlinks?.commoncrawl || null;
const bingOk = !!bing && ['success', 'partial'].includes(bing.status);
const prevBing = prevOff.backlinks?.bing;
const prevRef = prevBing && ['success', 'partial'].includes(prevBing.status) ? prevBing.referring_domains : null;
const links = (bing || cc) ? {
  bing_status: bing?.status || null, bing_error: bing?.error || null,
  referring_domains: bingOk ? bing.referring_domains : null,
  referring_domains_change_pct: bingOk ? pct(bing.referring_domains, prevRef) : null,
  links_sampled: bingOk ? bing.links_sampled : null,
  inbound_links_total: bingOk ? bing.inbound_links_total : null,
  top_referring_domains: bingOk ? bing.top_referring_domains || [] : [],
  top_anchors: bingOk ? bing.top_anchors || [] : [],
  commoncrawl: cc
} : null;
if (links && links.referring_domains_change_pct != null && links.referring_domains_change_pct <= -20 && prevRef >= 5
    && !ai.findings.some(f => f.id === 'links-referring-domains-drop')) ai.findings.push({
  id: 'links-referring-domains-drop', severity: 'High', category: 'offpage',
  title: 'Referring domains fell 20% or more since the last report',
  urls: [d.client.domain],
  evidence: `Bing shows ${links.referring_domains} referring domains, down from ${prevRef} (${links.referring_domains_change_pct}%).`,
  fix: 'In Bing Webmaster Tools > Backlinks, check which domains stopped linking. Ask for lost links to be restored and check for removed or redirected pages that used to earn links.',
  observation: 'Links from other sites are a main signal of trust; losing many at once usually means removed pages or a lost partner.',
  depends_on: 'Needs two runs with Bing connected.',
  failure_check: 'Next report: referring domains are still 20%+ below the earlier level.',
  leading_indicator: 'Referring domain count in Bing Webmaster Tools over the next month.'
});
const crux = off.crux || null;
const clickMap = Object.fromEntries((a.gsc?.pages || []).map(p => [norm(p.url), p.clicks]));
const clicksFor = f => (f.urls || []).reduce((s, u) => s + (clickMap[norm(u)] || 0), 0);

// 5. Compare findings with the previous report
const prevById = Object.fromEntries(prev.map(f => [f.id, f]));
const weeks = from => Math.floor((Date.parse(run) - Date.parse(from)) / (7 * 864e5)) + 1;
const findings = ai.findings.map(f => {
  const p = prevById[f.id] || prevById[alias[f.id]];
  const first_seen = p ? p.first_seen : run;
  const status = !p ? 'new' : (SEV[f.severity] > SEV[p.severity] ? 'worse' : 'open');
  return { ...f, first_seen, weeks_open: weeks(first_seen), status, search_clicks: clicksFor(f) || null };
});
const checked = new Set(d.facts.map(f => f.url));
const ids = new Set([...findings.map(f => f.id), ...Object.values(alias)]);
const resolved = [];
prev.filter(p => !ids.has(p.id)).forEach(p => {
  if ((p.urls || []).some(u => checked.has(u))) resolved.push({ id: p.id, title: p.title, severity: p.severity, first_seen: p.first_seen });
  else findings.push({ ...p, status: 'not re-checked', weeks_open: weeks(p.first_seen) });
});
// most severe first; among equals, the pages that earn the most search clicks
findings.sort((x, y) => SEV[y.severity] - SEV[x.severity] || (y.search_clicks || 0) - (x.search_clicks || 0) || y.weeks_open - x.weeks_open);

const change = {};
for (const k of Object.keys(categories)) change[k] = categories[k] != null && prevCats[k] != null ? categories[k] - prevCats[k] : null;

return [{ json: {
  client: d.client, run_date: run,
  baseline: last.overall == null,
  previous_date: last.run_date || null,
  overall, overall_change: last.overall != null ? overall - last.overall : null,
  categories, category_change: change,
  regressed: Object.entries(change).filter(([, v]) => v != null && v <= -5).map(([k, v]) => ({ category: k, change: v })),
  new_count: findings.filter(f => f.status === 'new').length,
  resolved,
  findings, top10: findings.filter(f => f.status !== 'not re-checked').slice(0, 10),
  traffic, links, crux,
  analytics: (d.analytics || d.offsite) ? { ...(d.analytics || {}), offsite: d.offsite || null } : null,
  analytics_errors: a.errors || [],
  what_works: ai.what_works, summary: ai.summary, business_type: ai.business_type,
  psi: d.psi, pages_checked: d.facts.length, sitemap_count: d.sitemap_count, usage: ai.usage
} }];
