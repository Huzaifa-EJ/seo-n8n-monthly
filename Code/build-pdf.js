// n8n Code node: "Build PDF" (workflow: SEO Monthly: Audit)
// Paste into the node's JavaScript field. Mode: runOnceForAllItems.

// Node "Build PDF" (Code, Run Once for All Items). Sits after "Save run".
// Builds a print-ready HTML page in your agency's theme (same for every client)
// and the request for the runner's /pdf endpoint.

// ---- Agency theme: change these lines only ----
const THEME = {
  name: 'Your Agency',
  website: 'example.com',
  logo: '',           // https URL of your logo (leave empty for no logo)
  brand: '#0B1F3A',    // dark band and headings
  accent: '#2563EB',   // score ring, bars, links
};
// ---------------------------------------------------

const r = $('Render report').first().json;
const c = r.client || {};
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const { brand, accent, logo } = THEME;
const site = String(c.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
const name = c.report_name || site;

const sev = { Critical: '#B42318', High: '#C4320A', Medium: '#A15C07', Low: '#475467' };
const chip = s => `<span class="chip" style="background:${sev[s] || '#475467'}">${esc(s)}</span>`;
const sign = v => v == null ? '' : (v > 0 ? '+' : '') + v;
const fmt = n => n == null ? '—' : Number(n).toLocaleString('en-US');
const delta = v => v == null || v === 0 ? '' : `<span class="${v < 0 ? 'down' : 'up'}">${sign(v)}</span>`;
const pct = v => v == null ? '' : `<span class="${v < 0 ? 'down' : 'up'}">${sign(v)}%</span>`;
const names = { technical: 'Technical SEO', content: 'Content quality', onpage: 'On-page SEO', schema: 'Schema', performance: 'Performance', geo: 'AI search readiness', images: 'Images', local: 'Local / NAP' };
const date = d => { const x = new Date(String(d).slice(0, 10) + 'T00:00:00Z'); return isNaN(x) ? esc(d) : x.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }); };

// Score ring
const R = 54, C = 2 * Math.PI * R, ov = Math.max(0, Math.min(100, Number(r.overall) || 0));
const ring = `<svg width="148" height="148" viewBox="0 0 148 148">
  <circle cx="74" cy="74" r="${R}" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="12"/>
  <circle cx="74" cy="74" r="${R}" fill="none" stroke="${accent}" stroke-width="12" stroke-linecap="round"
    stroke-dasharray="${(C * ov / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 74 74)"/>
  <text x="74" y="80" text-anchor="middle" font-size="40" font-weight="700" fill="#fff">${ov}</text>
  <text x="74" y="102" text-anchor="middle" font-size="12" fill="rgba(255,255,255,.75)">out of 100</text></svg>`;

const counts = ['Critical', 'High', 'Medium', 'Low'].map(s => [s, r.findings.filter(f => f.severity === s).length]);
const bars = Object.keys(names).map(k => {
  const v = r.categories[k];
  return `<tr><td class="cat">${names[k]}</td>
    <td class="bar"><div class="track"><div class="fill" style="width:${v == null ? 0 : Math.max(2, v)}%"></div></div></td>
    <td class="num">${v ?? '<span class="muted">n/a</span>'}</td><td class="num">${r.baseline ? '' : delta(r.category_change[k])}</td></tr>`;
}).join('');

const t = r.traffic;
const span = t && t.date_range ? Math.round((Date.parse(t.date_range.end) - Date.parse(t.date_range.start)) / 864e5) + 1 : null;
const traffic = !t ? '' : `<h2>Search traffic</h2>
<p class="muted small">${span ? 'Last ' + span + ' days' : 'Recent period'}${t.date_range ? `, ${esc(t.date_range.start)} to ${esc(t.date_range.end)}` : ''}. Changes compare with the previous report.</p>
<div class="tiles">
  <div class="tile"><b>${fmt(t.clicks)}</b><span>Search clicks ${pct(t.clicks_change_pct)}</span></div>
  <div class="tile"><b>${fmt(t.impressions)}</b><span>Impressions ${pct(t.impressions_change_pct)}</span></div>
  <div class="tile"><b>${t.ctr == null ? '—' : t.ctr + '%'}</b><span>Click-through rate</span></div>
  <div class="tile"><b>${t.position ?? '—'}</b><span>Average position</span></div>
  <div class="tile"><b>${fmt(t.sessions)}</b><span>Organic sessions ${pct(t.sessions_change_pct)}</span></div>
</div>
${(t.top_queries || []).length ? '<p class="small"><b>Top searches by impressions:</b> ' + [...t.top_queries].sort((a, b) => (b.impressions || 0) - (a.impressions || 0)).slice(0, 6).map(q => `${esc(q.query)} <span class="muted">(${fmt(q.impressions)} impr., ${fmt(q.clicks)} clicks)</span>`).join(' · ') + '</p>' : ''}`;

const changed = r.baseline
  ? '<p>This is the first report for this site, so it sets the baseline. From the next report, this section lists new, resolved and regressed issues.</p>'
  : `<div class="tiles three"><div class="tile"><b>${r.new_count}</b><span>New issues</span></div>
     <div class="tile"><b>${r.resolved.length}</b><span>Resolved</span></div>
     <div class="tile"><b>${r.regressed.length}</b><span>Categories down 5+</span></div></div>`
    + (r.resolved.length ? '<p class="small"><b>Resolved:</b> ' + r.resolved.map(f => esc(f.title)).join('; ') + '</p>' : '');

const works = Array.isArray(r.what_works) && r.what_works.length
  ? `<h2>What's working</h2><ul class="works">${r.what_works.slice(0, 6).map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : '';

const card = (f, i) => `<div class="card">
  <div class="card-h">${i != null ? `<span class="idx">${i + 1}</span>` : ''}${chip(f.severity)}<span class="title">${esc(f.title)}</span></div>
  <div class="meta">${esc(f.id)} · ${esc(f.status)}${f.first_seen && f.first_seen !== r.run_date ? ' · open since ' + esc(date(f.first_seen)) : ''}${f.search_clicks ? ' · ' + fmt(f.search_clicks) + ' search clicks affected' : ''}</div>
  <p><b>Evidence:</b> ${esc(f.evidence)}</p>
  ${(f.urls || []).length ? `<p class="urls">${f.urls.slice(0, 4).map(esc).join('<br>')}</p>` : ''}
  <p><b>Fix:</b> ${esc(f.fix)}</p>
  <table class="why"><tr><td><b>Why it matters</b>${esc(f.observation)}</td><td><b>Depends on</b>${esc(f.depends_on)}</td></tr>
  <tr><td><b>Failed if</b>${esc(f.failure_check)}</td><td><b>Early signal</b>${esc(f.leading_indicator)}</td></tr></table>
</div>`;


// PageSpeed Insights lab results per page
const psiRows = {};
for (const p of r.psi || []) { (psiRows[p.url] = psiRows[p.url] || {})[p.strategy] = p; }
const sec = ms => ms == null ? '—' : (ms / 1000).toFixed(1) + ' s';
const psiScore = s => s == null ? '—' : `<b style="color:${s >= 90 ? '#067647' : s >= 50 ? '#A15C07' : '#B42318'}">${Math.round(s)}</b>`;
const opps = [...new Set((r.psi || []).flatMap(p => p.top_opportunities || []))].slice(0, 5);
const pagespeed = !Object.keys(psiRows).length ? '' : `<h2>Page speed (PageSpeed Insights)</h2>
<p class="muted small">Google Lighthouse lab tests. Score out of 100 (90+ good, under 50 poor). LCP is how long the main content takes to appear; under 2.5 s is good.</p>
<table class="all"><tr class="grp"><td>Page</td><td>Mobile score</td><td>Mobile LCP</td><td>Desktop score</td><td>Desktop LCP</td></tr>
${Object.entries(psiRows).map(([u, s]) => `<tr><td>${esc(u.replace(/^https?:\/\/[^/]+/, '') || '/')}</td><td>${s.mobile?.lab ? psiScore(s.mobile.lab.score) : 'error'}</td><td>${sec(s.mobile?.lab?.lcp_ms)}</td><td>${s.desktop?.lab ? psiScore(s.desktop.lab.score) : 'error'}</td><td>${sec(s.desktop?.lab?.lcp_ms)}</td></tr>`).join('')}</table>
${opps.length ? `<p class="small"><b>Biggest speed fixes:</b> ${opps.map(esc).join(' · ')}</p>` : ''}`;

// Real-user speed (Chrome UX Report) and backlinks
const cx = r.crux, L = r.links;
const cwvVal = m => m.p75 == null ? '—' : (m.label === 'CLS' ? m.p75 : m.label === 'LCP' ? (m.p75 / 1000).toFixed(1) + ' s' : m.p75 + ' ms');
const cwvRate = m => m.p75 == null ? '' : m.p75 <= m.good_threshold ? '<span class="up">Good</span>' : m.p75 <= m.poor_threshold ? '<span style="color:#A15C07;font-weight:600">Needs work</span>' : '<span class="down">Poor</span>';
const trendTxt = m => ({ improving: 'Improving', degrading: 'Getting worse', stable: 'Stable' }[m.trend] || 'Not enough data') + (m.change_pct && m.trend !== 'stable' ? ` (${sign(m.change_pct)}%)` : '');
const cwvKeys = ['largest_contentful_paint', 'interaction_to_next_paint', 'cumulative_layout_shift'];
const speed = !cx || cx.error || !cx.metrics ? '' : `<h2>Real-user speed</h2>
<p class="muted small">Chrome visitors on ${cx.form_factor === 'PHONE' ? 'phones' : 'all devices'}, ${cx.weeks} weeks to ${esc(cx.period_end)}. Google uses this data for its page experience signals.</p>
<div class="tiles">${cwvKeys.filter(k => cx.metrics[k]).map(k => { const m = cx.metrics[k];
  return `<div class="tile"><b>${cwvVal(m)}</b><span>${m.label} · ${cwvRate(m)}<br>${m.good_pct == null ? '' : m.good_pct + '% good visits · '}${trendTxt(m)}</span></div>`; }).join('')}</div>`;
const ccTxt = c => !c || c.error ? '—' : c.in_rankings ? '#' + fmt(c.pagerank_rank) : c.in_crawl ? 'Below threshold' : 'Not listed';
const backlinks = !L ? '' : `<h2>Backlinks</h2>
<div class="tiles three">
  <div class="tile"><b>${L.referring_domains == null ? '—' : fmt(L.referring_domains)}</b><span>Referring domains ${pct(L.referring_domains_change_pct)}</span></div>
  <div class="tile"><b>${L.links_sampled == null ? '—' : fmt(L.links_sampled)}</b><span>Links sampled (Bing)</span></div>
  <div class="tile"><b>${ccTxt(L.commoncrawl)}</b><span>Authority rank (Common Crawl)</span></div>
</div>
${L.top_referring_domains.length ? `<table class="all"><tr class="grp"><td>Top linking sites</td><td>Links</td><td>Top anchor texts</td><td>Links</td></tr>${
  Array.from({ length: Math.min(8, Math.max(L.top_referring_domains.length, L.top_anchors.length)) }, (_, i) => {
    const a = L.top_referring_domains[i], b = L.top_anchors[i];
    return `<tr><td>${a ? esc(a.name) : ''}</td><td>${a ? a.links : ''}</td><td>${b ? esc(b.name) : ''}</td><td>${b ? b.links : ''}</td></tr>`;
  }).join('')}</table>` : (L.commoncrawl?.note ? `<p class="small muted">${esc(L.commoncrawl.note)}</p>` : '')}`;

const groups = { ...names, offpage: 'Backlinks', traffic: 'Search traffic' };
const rows = Object.keys(groups).map(k => {
  const list = r.findings.filter(f => f.category === k);
  return list.length ? `<tr class="grp"><td colspan="3">${groups[k]}</td></tr>` + list.map(f =>
    `<tr><td>${chip(f.severity)}</td><td>${esc(f.title)}<div class="meta">${esc((f.urls || [])[0] || '')}</div></td><td class="meta">${esc(f.status)}</td></tr>`).join('') : '';
}).join('');

const limits = [
  `${r.pages_checked} pages checked; the sitemap lists ${r.sitemap_count} (server HTML plus Chromium for JavaScript-built pages).`,
  `Lab speed tests from PageSpeed Insights on ${new Set((r.psi || []).filter(p => p.lab).map(p => p.url)).size} pages (${(r.psi || []).filter(p => p.lab).length} tests, mobile and desktop).`,
  cx && !cx.error ? `Real-user speed from the Chrome UX Report (${cx.form_factor === 'PHONE' ? 'phones' : 'all devices'}, ${cx.weeks} weeks to ${cx.period_end}).`
    : (cx ? 'No real-user speed data: ' + cx.error : 'Real-user speed data is turned off.'),
  t ? 'Search Console and Google Analytics connected (Search Console data ends 3 days before the run).' : 'No Search Console or Google Analytics data for this site yet.',
  ...(r.analytics_errors || []).map(e => 'Google data problem: ' + e),
  !L || !L.bing_status || L.bing_status === 'not_configured' ? 'No Bing backlink data (site not connected to Bing Webmaster Tools).'
    : (L.bing_status === 'error' ? 'Bing backlink data unavailable: ' + L.bing_error
      : `Backlinks from Bing Webmaster Tools (${L.links_sampled} links sampled${L.bing_status === 'partial' ? ', partial list' : ''}).`),
  L?.commoncrawl && !L.commoncrawl.error ? `Domain authority from Common Crawl's web graph (${L.commoncrawl.release}, updated quarterly).` : 'No Common Crawl authority data this run.'
];

const html = `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
<style>
@page { size: A4; margin: 14mm 14mm 16mm; }
* { box-sizing: border-box; }
body { margin: 0; font: 10.5pt/1.5 Inter, 'Liberation Sans', Arial, sans-serif; color: #1D2939; }
h2 { font-size: 14pt; color: ${brand}; margin: 22px 0 8px; padding-bottom: 4px; border-bottom: 2px solid ${accent}; break-after: avoid; }
p { margin: 4px 0; }
.muted { color: #667085; } .small { font-size: 9pt; }
.up { color: #067647; font-weight: 600; } .down { color: #B42318; font-weight: 600; }
.cover { background: ${brand}; color: #fff; border-radius: 10px; padding: 22px 24px; display: flex; gap: 22px; align-items: center; }
.cover .left { flex: 1; }
.logo { background: #fff; border-radius: 8px; padding: 8px 12px; display: inline-block; margin-bottom: 14px; }
.logo img { height: 34px; display: block; }
.kicker { font-size: 8.5pt; letter-spacing: .12em; text-transform: uppercase; opacity: .75; }
.cover h1 { font-size: 22pt; margin: 4px 0 6px; line-height: 1.2; }
.cover .sub { opacity: .85; font-size: 10pt; }
.cover .change { margin-top: 10px; display: inline-block; background: rgba(255,255,255,.14); border-radius: 20px; padding: 3px 12px; font-size: 9.5pt; }
.sev { display: flex; gap: 8px; margin: 14px 0 4px; }
.sev div { flex: 1; border: 1px solid #EAECF0; border-radius: 8px; padding: 8px 10px; }
.sev b { font-size: 16pt; display: block; line-height: 1.1; }
.summary { background: #F9FAFB; border-left: 4px solid ${accent}; padding: 10px 14px; border-radius: 0 8px 8px 0; margin-top: 12px; }
table { border-collapse: collapse; width: 100%; }
.scores td { padding: 5px 6px; border-bottom: 1px solid #F2F4F7; }
.scores .cat { width: 34%; } .scores .num { width: 9%; text-align: right; font-weight: 600; }
.track { background: #EEF2F6; border-radius: 6px; height: 9px; } .fill { background: ${accent}; height: 9px; border-radius: 6px; }
.tiles { display: flex; gap: 8px; margin: 8px 0; } .tile { flex: 1; border: 1px solid #EAECF0; border-radius: 8px; padding: 8px 10px; }
.tile b { display: block; font-size: 14pt; color: ${brand}; } .tile span { font-size: 8.5pt; color: #475467; }
.chip { color: #fff; font-size: 7.5pt; font-weight: 700; padding: 2px 6px; border-radius: 4px; white-space: nowrap; }
.card { border: 1px solid #EAECF0; border-radius: 8px; padding: 10px 12px; margin: 8px 0; break-inside: avoid; }
.card-h { display: flex; align-items: center; gap: 8px; }
.card .title { font-weight: 600; font-size: 11pt; }
.idx { background: ${brand}; color: #fff; border-radius: 50%; width: 20px; height: 20px; font-size: 9pt; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; flex: none; }
.meta { font-size: 8pt; color: #667085; font-family: 'DejaVu Sans Mono', monospace; margin: 2px 0 4px; word-break: break-all; }
.urls { font-size: 8.5pt; color: ${accent}; word-break: break-all; }
.why { margin-top: 6px; font-size: 8.5pt; color: #475467; } .why td { width: 50%; vertical-align: top; padding: 4px 6px; background: #F9FAFB; border: 2px solid #fff; }
.why b { display: block; color: #344054; font-size: 7.5pt; text-transform: uppercase; letter-spacing: .05em; }
.all td { padding: 5px 6px; border-bottom: 1px solid #F2F4F7; vertical-align: top; font-size: 9.5pt; } .all tr { break-inside: avoid; }
.all .grp td { background: #F2F4F7; font-weight: 700; color: ${brand}; }
.works li { margin: 2px 0; }
.page-break { break-before: page; }
.keep { break-inside: avoid; }
</style></head><body>
<div class="cover"><div class="left">
  ${logo ? `<div class="logo"><img src="${esc(logo)}" alt=""></div>` : ''}
  <div class="kicker">Monthly SEO audit by ${esc(THEME.name)} · ${esc(site)}</div>
  <h1>${esc(name)}</h1>
  <div class="sub">${date(r.run_date)} · ${r.pages_checked} pages checked</div>
  <div class="change">${r.baseline ? 'Baseline report' : `${sign(r.overall_change) || '±0'} points vs ${date(r.previous_date)}`}</div>
</div>${ring}</div>
<div class="sev">${counts.map(([s, n]) => `<div><b style="color:${sev[s]}">${n}</b><span class="small muted">${s}</span></div>`).join('')}</div>
<div class="summary">${esc(r.summary)}</div>
<h2>Category scores</h2><table class="scores">${bars}</table>
<div class="keep">${traffic}</div>
<div class="keep">${pagespeed}</div>
<div class="keep">${speed}</div>
<div class="keep">${backlinks}</div>
<h2>What changed since the last report</h2>${changed}
${works}
<div class="page-break"></div>
<h2>Top 10 actions</h2>${r.top10.map(card).join('')}
<h2>All findings</h2><table class="all">${rows}</table>
<h2>Limits of this run</h2><ul class="small muted">${limits.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
</body></html>`;

const filename = `${String(c.client_id || 'seo').replace(/[^a-z0-9_-]/gi, '')}-seo-report-${String(r.run_date).slice(0, 10)}.pdf`;
return [{ json: { pdf_request: { html, filename, footer: `${name} · ${date(r.run_date)} · Prepared by ${THEME.name} · ${THEME.website}` } } }];
