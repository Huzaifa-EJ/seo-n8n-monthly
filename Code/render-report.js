// n8n Code node: "Render report" (workflow: SEO Monthly: Audit)
// Paste into the node's JavaScript field. Mode: runOnceForAllItems.

const r = $input.first().json;
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sevColor = { Critical: '#B42318', High: '#B54708', Medium: '#7A6A00', Low: '#3E5C76' };
const chip = s => `<span style="font:700 11px Arial;color:#fff;background:${sevColor[s]};padding:2px 6px;border-radius:3px">${s}</span>`;
const sign = v => v == null ? '—' : (v > 0 ? '+' : '') + v;
const fmt = n => n == null ? '—' : Number(n).toLocaleString('en-US');
const names = { technical: 'Technical SEO', content: 'Content quality', onpage: 'On-page SEO', schema: 'Schema', performance: 'Performance (CWV)', geo: 'AI search readiness', images: 'Images', local: 'Local / NAP', offpage: 'Backlinks', traffic: 'Search traffic' };
const scoreKeys = Object.keys(names).filter(k => k !== 'traffic' && k !== 'offpage');
const td = 'padding:8px 10px;border-bottom:1px solid #E3E8E6;font:14px Arial;vertical-align:top';

const changeHtml = r.baseline
  ? '<p>This is the first report for this site, so it sets the baseline. From the next report, this section shows new, resolved and regressed issues.</p>'
  : `<p><b>${r.new_count}</b> new · <b>${r.resolved.length}</b> resolved · <b>${r.regressed.length}</b> categories down 5+ points since ${esc(String(r.previous_date).slice(0, 10))}</p>`
    + (r.resolved.length ? '<p><b>Resolved:</b> ' + r.resolved.map(f => esc(f.title)).join('; ') + '</p>' : '');

const t = r.traffic;
const span = t && t.date_range ? Math.round((Date.parse(t.date_range.end) - Date.parse(t.date_range.start)) / 864e5) + 1 : null;
const pctHtml = v => v == null ? '' : ` <span style="font-size:12px;color:${v < 0 ? '#B42318' : '#1F7A4D'}">${sign(v)}%</span>`;
const trafficHtml = !t ? '' : `<h2 style="font:700 20px Arial;margin-top:28px">Search traffic</h2>
<p style="color:#44524F;margin:0 0 8px">${span ? 'Last ' + span + ' days' : 'Recent period'}${t.date_range ? `, ${esc(t.date_range.start)} to ${esc(t.date_range.end)}` : ''}. Changes compare with the previous report.</p>
<table style="border-collapse:collapse;width:100%"><tr><th style="${td};text-align:left">Search clicks</th><th style="${td};text-align:left">Impressions</th><th style="${td};text-align:left">CTR</th><th style="${td};text-align:left">Avg position</th><th style="${td};text-align:left">Organic sessions</th></tr>
<tr><td style="${td}">${fmt(t.clicks)}${pctHtml(t.clicks_change_pct)}</td><td style="${td}">${fmt(t.impressions)}${pctHtml(t.impressions_change_pct)}</td><td style="${td}">${t.ctr == null ? '—' : t.ctr + '%'}</td><td style="${td}">${t.position ?? '—'}</td><td style="${td}">${fmt(t.sessions)}${pctHtml(t.sessions_change_pct)}</td></tr></table>
${t.top_queries.length ? '<p><b>Top searches by impressions:</b> ' + [...t.top_queries].sort((a, b) => (b.impressions || 0) - (a.impressions || 0)).slice(0, 6).map(q => `${esc(q.query)} (${fmt(q.impressions)} impr., ${fmt(q.clicks)} clicks)`).join(' · ') + '</p>' : ''}`;

// Real-user speed (Chrome UX Report) and backlinks panels
const cx = r.crux, L = r.links;
const cwvVal = (m) => m.p75 == null ? '—' : (m.label === 'CLS' ? m.p75 : m.label === 'LCP' ? (m.p75 / 1000).toFixed(1) + ' s' : m.p75 + ' ms');
const cwvRate = (m) => m.p75 == null ? '' : m.p75 <= m.good_threshold ? '<span style="color:#1F7A4D">Good</span>' : m.p75 <= m.poor_threshold ? '<span style="color:#B54708">Needs work</span>' : '<span style="color:#B42318">Poor</span>';
const trendTxt = (m) => ({ improving: 'improving', degrading: 'getting worse', stable: 'stable' }[m.trend] || 'not enough data') + (m.change_pct && m.trend !== 'stable' ? ` (${sign(m.change_pct)}%)` : '');
const cwvKeys = ['largest_contentful_paint', 'interaction_to_next_paint', 'cumulative_layout_shift'];
const cruxHtml = !cx || cx.error || !cx.metrics ? '' : `<h2 style="font:700 20px Arial;margin-top:28px">Real-user speed</h2>
<p style="color:#44524F;margin:0 0 8px">Chrome visitors on ${cx.form_factor === 'PHONE' ? 'phones' : 'all devices'}, ${cx.weeks} weeks to ${esc(cx.period_end)}. Google uses this data for its page experience signals.</p>
<table style="border-collapse:collapse;width:100%"><tr><th style="${td};text-align:left">Metric</th><th style="${td};text-align:left">75% of visits</th><th style="${td};text-align:left">Rating</th><th style="${td};text-align:left">Good visits</th><th style="${td};text-align:left">Trend</th></tr>
${cwvKeys.filter(k => cx.metrics[k]).map(k => { const m = cx.metrics[k]; return `<tr><td style="${td}">${m.label}</td><td style="${td}">${cwvVal(m)}</td><td style="${td}">${cwvRate(m)}</td><td style="${td}">${m.good_pct == null ? '—' : m.good_pct + '%'}</td><td style="${td}">${trendTxt(m)}</td></tr>`; }).join('')}</table>`;
const ccTxt = c => !c || c.error ? '—' : c.in_rankings ? '#' + fmt(c.pagerank_rank) : c.in_crawl ? 'Below ranking threshold' : 'Not in Common Crawl';
const linksHtml = !L ? '' : `<h2 style="font:700 20px Arial;margin-top:28px">Backlinks</h2>
<table style="border-collapse:collapse;width:100%"><tr><th style="${td};text-align:left">Referring domains</th><th style="${td};text-align:left">Links sampled</th><th style="${td};text-align:left">Authority rank (Common Crawl)</th></tr>
<tr><td style="${td}">${L.referring_domains == null ? '—' : fmt(L.referring_domains)}${pctHtml(L.referring_domains_change_pct)}</td><td style="${td}">${L.links_sampled == null ? '—' : fmt(L.links_sampled)}</td><td style="${td}">${ccTxt(L.commoncrawl)}</td></tr></table>
${L.top_referring_domains.length ? '<p><b>Top linking sites:</b> ' + L.top_referring_domains.slice(0, 8).map(x => `${esc(x.name)} (${x.links})`).join(' · ') + '</p>' : ''}
${L.top_anchors.length ? '<p><b>Top anchor texts:</b> ' + L.top_anchors.slice(0, 6).map(x => `${esc(x.name)} (${x.links})`).join(' · ') + '</p>' : ''}`;

// PageSpeed Insights lab results per page
const psiRows = {};
for (const p of r.psi || []) { (psiRows[p.url] = psiRows[p.url] || {})[p.strategy] = p; }
const sec = ms => ms == null ? '—' : (ms / 1000).toFixed(1) + ' s';
const psiScore = s => s == null ? '—' : `<span style="font-weight:700;color:${s >= 90 ? '#1F7A4D' : s >= 50 ? '#B54708' : '#B42318'}">${Math.round(s)}</span>`;
const opps = [...new Set((r.psi || []).flatMap(p => p.top_opportunities || []))].slice(0, 5);
const psiHtml = !Object.keys(psiRows).length ? '' : `<h2 style="font:700 20px Arial;margin-top:28px">Page speed (PageSpeed Insights)</h2>
<p style="color:#44524F;margin:0 0 8px">Google Lighthouse lab tests. Score out of 100 (90+ good, under 50 poor). LCP is how long the main content takes to appear; under 2.5 s is good.</p>
<table style="border-collapse:collapse;width:100%"><tr><th style="${td};text-align:left">Page</th><th style="${td};text-align:left">Mobile score</th><th style="${td};text-align:left">Mobile LCP</th><th style="${td};text-align:left">Desktop score</th><th style="${td};text-align:left">Desktop LCP</th></tr>
${Object.entries(psiRows).map(([u, s]) => `<tr><td style="${td}">${esc(u.replace(/^https?:\/\/[^/]+/, '') || '/')}</td><td style="${td}">${s.mobile?.lab ? psiScore(s.mobile.lab.score) : 'error'}</td><td style="${td}">${sec(s.mobile?.lab?.lcp_ms)}</td><td style="${td}">${s.desktop?.lab ? psiScore(s.desktop.lab.score) : 'error'}</td><td style="${td}">${sec(s.desktop?.lab?.lcp_ms)}</td></tr>`).join('')}</table>
${opps.length ? '<p><b>Biggest speed fixes:</b> ' + opps.map(esc).join(' · ') + '</p>' : ''}`;

const score = scoreKeys.map(k => `<tr><td style="${td}">${names[k]}</td><td style="${td}">${r.categories[k] ?? 'not measured'}</td><td style="${td}">${r.baseline ? 'baseline' : sign(r.category_change[k])}</td></tr>`).join('');

const block = (f, i) => `<div style="border:1px solid #D6DDDA;border-radius:6px;padding:12px 14px;margin:10px 0">
  <p style="margin:0 0 6px;font:600 15px Arial">${i != null ? (i + 1) + '. ' : ''}${chip(f.severity)} ${esc(f.title)}
    <span style="font:12px monospace;color:#6B7975"> ${esc(f.id)} · ${esc(f.status)}${f.first_seen && f.first_seen !== r.run_date ? ' · open since ' + esc(String(f.first_seen).slice(0, 10)) : ''}${f.search_clicks ? ' · ' + fmt(f.search_clicks) + ' search clicks affected' : ''}</span></p>
  <p style="margin:4px 0;font:14px Arial"><b>Evidence:</b> ${esc(f.evidence)} <span style="color:#6B7975">${(f.urls || []).slice(0, 5).map(esc).join(', ')}</span></p>
  <p style="margin:4px 0;font:14px Arial"><b>Fix:</b> ${esc(f.fix)}</p>
  <p style="margin:4px 0;font:13px Arial;color:#44524F"><b>Why:</b> ${esc(f.observation)} <b>Depends on:</b> ${esc(f.depends_on)} <b>Failed if:</b> ${esc(f.failure_check)} <b>Watch:</b> ${esc(f.leading_indicator)}</p>
</div>`;

const byCat = Object.keys(names).map(k => {
  const list = r.findings.filter(f => f.category === k);
  return list.length ? `<h3 style="font:600 16px Arial;margin:22px 0 4px">${names[k]}</h3>` + list.map(f => block(f)).join('') : '';
}).join('');

const data = {
  date: r.run_date, overall: r.overall, categories: r.categories,
  traffic: t && { clicks: t.clicks, impressions: t.impressions, sessions: t.sessions },
  findings: r.findings.map(f => ({ id: f.id, title: f.title, severity: f.severity, category: f.category, url: (f.urls || [])[0] || '', first_seen: f.first_seen }))
};
const limits = [
  `${r.pages_checked} pages checked; the sitemap lists ${r.sitemap_count} (server HTML plus Chromium for JavaScript-built pages).`,
  `Lab speed tests from PageSpeed Insights on ${new Set(r.psi.filter(p => p.lab).map(p => p.url)).size} pages (${r.psi.filter(p => p.lab).length} tests, mobile and desktop).`,
  cx && !cx.error ? `Real-user speed from the Chrome UX Report (${cx.form_factor === 'PHONE' ? 'phones' : 'all devices'}, ${cx.weeks} weeks to ${cx.period_end}).`
    : (cx ? 'No real-user speed data: ' + cx.error : 'Real-user speed data is turned off.'),
  t ? 'Search Console and Google Analytics connected (Search Console data ends 3 days before the run).' : 'No Search Console or Google Analytics data for this site.',
  ...r.analytics_errors.map(e => 'Google data problem: ' + e),
  !L || !L.bing_status || L.bing_status === 'not_configured' ? 'No Bing backlink data (site not connected to Bing Webmaster Tools).'
    : (L.bing_status === 'error' ? 'Bing backlink data unavailable: ' + L.bing_error
      : `Backlinks from Bing Webmaster Tools (${L.links_sampled} links sampled${L.bing_status === 'partial' ? ', partial list' : ''}).`),
  L?.commoncrawl && !L.commoncrawl.error ? `Domain authority from Common Crawl's web graph (${L.commoncrawl.release}, updated quarterly).` : 'No Common Crawl authority data this run.'
];
const title = r.client.report_name;
const html = `<div style="max-width:760px;margin:0 auto;padding:16px;font:15px/1.55 Arial;color:#16201E">
<p style="font:600 12px Arial;letter-spacing:.08em;text-transform:uppercase;color:#6B7975;margin:0">Monthly SEO audit · ${esc(r.client.domain)}</p>
<h1 style="font:700 28px Arial;margin:6px 0">${esc(title)}</h1>
<p style="margin:0;color:#44524F">Run ${r.run_date} · claude-seo methodology · ${r.pages_checked} pages checked (${r.sitemap_count} in the sitemap)</p>
<p style="font:700 48px Arial;margin:16px 0 0">${r.overall}<span style="font-size:18px;color:#6B7975">/100</span>
  <span style="font:600 16px Arial;color:#0F6E64">${r.baseline ? 'baseline' : sign(r.overall_change) + ' vs last report'}</span></p>
<p>${esc(r.summary)}</p>${trafficHtml}${psiHtml}${cruxHtml}${linksHtml}
<h2 style="font:700 20px Arial;margin-top:28px">What changed since the last report</h2>${changeHtml}
<h2 style="font:700 20px Arial;margin-top:28px">Category scorecard</h2>
<table style="border-collapse:collapse;width:100%"><tr><th style="${td};text-align:left">Category</th><th style="${td};text-align:left">Score</th><th style="${td};text-align:left">Change</th></tr>${score}</table>
<h2 style="font:700 20px Arial;margin-top:28px">Top 10 actions</h2>${r.top10.map(block).join('')}
<h2 style="font:700 20px Arial;margin-top:28px">All findings</h2>${byCat}
<h2 style="font:700 20px Arial;margin-top:28px">Limits of this run</h2>
<ul style="color:#44524F">${limits.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
</div>
<script type="application/json" id="seo-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

const row = { client_id: r.client.client_id, run_date: r.run_date, overall: r.overall,
  categories: r.categories, findings: r.findings, report_html: html, analytics: r.analytics || null };
const s = unescape(encodeURIComponent(JSON.stringify(row)));   // UTF-8 bytes
let row_hex = '';
for (let i = 0; i < s.length; i++) row_hex += s.charCodeAt(i).toString(16).padStart(2, '0');

return [{ json: { ...r, html, row_hex, subject: `${title}: ${r.overall}/100 (${r.baseline ? 'baseline' : sign(r.overall_change)})` } }];
