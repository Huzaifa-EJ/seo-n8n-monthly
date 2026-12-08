// n8n Code node: "Build claude request" (workflow: SEO Monthly: Audit)
// Paste into the node's JavaScript field. Mode: runOnceForAllItems.

let d = $('Extract facts').first().json;
if (typeof d.data === 'string') d = JSON.parse(d.data);      // response came back as text
if (!d.client && d.body) d = d.body;                          // "include headers" wrapper
if (!d.client) throw new Error('Extract facts has no "client". Top-level keys: ' + Object.keys(d).join(', '));
const checks = $('Get checks').all().map(i => i.json);
const last = $('Get last run').first().json || {};
const prev = typeof last.findings === 'string' ? JSON.parse(last.findings) : (last.findings || []);
const cats = ['technical', 'content', 'onpage', 'schema', 'geo', 'images', 'local'];

const system = [
  'You are a senior technical SEO auditor following the claude-seo audit methodology.',
  'Base every finding only on the facts provided. Never guess. Quote the evidence and name the URL.',
  'Finding IDs must stay stable between reports. previous_findings lists the last report\'s issues: when a current issue is the same problem as one there (even if its wording, severity or URLs changed), reuse that exact id. Never rename an existing id (the only exception is the other- rule below).',
  'For a new issue, use a check ID from the catalog. Only if no catalog ID fits, use other- plus a short, generic kebab-case name for the problem type (e.g. other-wrong-brand-content), not for the page.',
  'Include every item in code_findings unless the facts show it is a false positive; list those in dropped with a reason.',
  'Add judgment findings: placeholder or demo text, typos, unsourced claims, weak E-E-A-T, weak titles, duplicate topics, stale content, NAP conflicts.',
  'Severity: Critical = blocks indexing or risks a penalty. High = significantly hurts rankings. Medium = optimization opportunity. Low = nice to have.',
  'Every finding needs: observation (the first-principle reason it matters), depends_on (what it blocks or needs first), failure_check (how we would know the fix failed), leading_indicator (what to watch without re-running the audit).',
  'If analytics is present, use facts[].traffic (search clicks, impressions, sessions) to judge impact: an issue on a page that earns traffic matters more, and the leading_indicator can name that page\'s clicks. Quote traffic numbers only from the data.',
  'offsite.crux is real-user Chrome data (Chrome UX Report) for the whole site; use it for performance findings and prefer it over lab tests when they disagree. offsite.backlinks has Bing Webmaster link data (referring domains, anchors) and the Common Crawl authority rank; use category offpage for link findings (few referring domains, spammy or irrelevant linking sites or anchors, links pointing at weak pages). If a source shows not_configured or an error, do not raise a finding about it.',
  'Score each category from 0 to 100 from the evidence. Do not score performance; code does that. Do not score offpage or traffic.',
  'Scores must be consistent between reports. previous_scores holds last report\'s category scores: keep each one unless the evidence for that category changed (issues fixed, new issues, more pages checked). Move a score by more than 5 points only for a concrete change you can name in the summary.',
  'If a previous_findings id starts with other- and a catalog id now covers the same issue, use the catalog id.',
  'Rules: never recommend HowTo schema. FAQPage schema is Info only (Google retired FAQ rich results on 7 May 2026). Use INP, never FID. Word count is a coverage floor, not a ranking factor.',
  'Write plainly, for a business owner. Keep each field under 60 words.'
].join('\n');

// JSON schema for structured outputs: every object needs additionalProperties:false,
// and minimum/maximum are not allowed (scores are clamped in Step 7e instead).
const str = { type: 'string' };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const finding = obj({
  id: str,
  severity: { type: 'string', enum: ['Critical', 'High', 'Medium', 'Low'] },
  category: { type: 'string', enum: [...cats, 'performance', 'offpage', 'traffic'] },
  title: str, urls: { type: 'array', items: str },
  evidence: str, fix: str, observation: str, depends_on: str, failure_check: str, leading_indicator: str
});
const schema = obj({
  business_type: str,
  category_scores: obj(Object.fromEntries(cats.map(c => [c, { type: 'integer' }]))),
  findings: { type: 'array', items: finding },
  dropped: { type: 'array', items: obj({ id: str, reason: str }) },
  what_works: { type: 'array', items: str },
  summary: str
});

// Google data is trimmed to what Claude needs; the full copy goes to Postgres in Step 9
const a = d.analytics || {};
const analytics = (a.gsc || a.ga4) ? {
  search_console: a.gsc && { date_range: a.gsc.date_range, totals: a.gsc.totals, top_pages: (a.gsc.pages || []).slice(0, 20), top_queries: a.gsc.top_queries, quick_wins: a.gsc.quick_wins },
  analytics_4: a.ga4 && { date_range: a.ga4.date_range, totals: a.ga4.totals, top_pages: (a.ga4.top_pages || []).slice(0, 20) },
  errors: a.errors
} : null;

const input = {
  client: { domain: d.client.domain, business_type: d.client.business_type },
  run_date: d.run_date, catalog: checks, previous_findings: prev.map(f => ({ id: f.id, title: f.title, category: f.category })),
  previous_scores: (typeof last.categories === 'string' ? JSON.parse(last.categories) : last.categories) || null,
  code_findings: d.code_findings, facts: d.facts, psi: d.psi, analytics, offsite: d.offsite || null,
  robots_txt: d.robots_txt, llms_status: d.llms_status, sitemap_count: d.sitemap_count
};
return [{ json: { body: {
  model: 'claude-sonnet-5-5',
  max_tokens: 32000,                       // covers thinking + the JSON answer
  output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
  system,
  messages: [{ role: 'user', content: 'Audit this site. Facts:\n' + JSON.stringify(input) }]
} } }];
