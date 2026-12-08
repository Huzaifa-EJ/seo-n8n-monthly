// n8n Code node: "Read Claude Reply" (workflow: SEO Monthly: Audit)
// Paste into the node's JavaScript field. Mode: runOnceForAllItems.

const r = $input.first().json;
if (r.stop_reason === 'max_tokens') throw new Error('Claude ran out of room: raise max_tokens in Build Claude request');
if (r.stop_reason === 'refusal') throw new Error('Claude declined this request: ' + JSON.stringify(r.content).slice(0, 300));
const text = (r.content || []).find(c => c.type === 'text')?.text;
if (!text) throw new Error('Claude returned no answer: ' + JSON.stringify(r).slice(0, 500));
const out = JSON.parse(text);
for (const k of Object.keys(out.category_scores)) out.category_scores[k] = Math.max(0, Math.min(100, Math.round(out.category_scores[k])));
return [{ json: { ...out, usage: r.usage } }];
