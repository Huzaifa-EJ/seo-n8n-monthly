# SEO Monthly (n8n)

Two n8n workflows that run a monthly SEO audit for every active client site and email each client a branded HTML report with a PDF attached.

| File | Workflow | What it does |
|---|---|---|
| `workflows/seo-monthly-main.json` | **SEO Monthly: Main** | Runs on a monthly schedule, reads the active clients from Google Sheets, and calls the Audit workflow for each one |
| `workflows/seo-monthly-audit.json` | **SEO Monthly: Audit** | Audits one client site, scores it, compares it with the previous run, saves it to Postgres, builds the PDF and sends the email |
| `runner/runner.py` | **seo-runner** service | Crawls the site and collects the audit data, and renders the PDF (see below) |

## How it works

### Main

```
Schedule Trigger (monthly, 02:00)
  → Get clients (Google Sheets, "clients" tab, active = true)
  → Loop Over Items
       ├─ each client → Run Audit (Execute Workflow: SEO Monthly: Audit) → Wait 30s → next client
       └─ done       → Send an Email ("run complete" notice)
```

`Run Audit` continues on error, so one failing site does not stop the remaining clients.

### Audit

```
When Executed by Another Workflow ─┐
Manual trigger → Test client ──────┴→ Extract facts      POST seo-runner /collect (crawl, PSI, CrUX, GSC/GA4, backlinks)
                                     → Get last run       Postgres: previous run for this client
                                     → Get checks         Google Sheets: "checks" catalog
                                     → Build claude request
                                     → Ask Claude         Anthropic Messages API, structured JSON output
                                     → Read Claude Reply  parse and clamp category scores
                                     → Score and compare  stable finding IDs, performance score, health score,
                                                          traffic and backlink deltas, new / resolved / open status
                                     → Render report      email HTML and the Postgres row
                                     → Save run           Postgres upsert into seo_runs
                                     → Build PDF          print-ready HTML in your agency theme
                                     → Make PDF           POST seo-runner /pdf
                                     → Send an Email      HTML report and PDF to the client's email_to
```

**Scoring.** Claude scores technical, content, onpage, schema, geo, images and local (0–100). Performance comes from PageSpeed Insights: 70% mobile, 30% desktop. The overall health score is a weighted average: technical 22, content 23, onpage 20, schema 10, performance 10, geo 10, images 5. It is re-normalised when a category is missing.

**Run-over-run tracking.** Finding IDs are kept stable between runs, so each finding is marked `new`, `open`, `worse`, `resolved` or `not re-checked`, and keeps its first-seen date. Two findings are added automatically: `traffic-drop` (search clicks or organic sessions down 20% or more) and `links-referring-domains-drop` (referring domains down 20% or more).

## Requirements

### n8n credentials

The workflow files hold no secrets and no credential IDs, only each credential's name. Create these in the target instance and select them on the nodes after import:

| Credential name | Type | Used by |
|---|---|---|
| SEO Sheet | Google API (service account) | Get clients, Get checks |
| SEO database | Postgres | Get last run, Save run |
| SEO Runner | Header Auth | Extract facts, Make PDF |
| Anthropic | Header Auth (`x-api-key`) | Ask Claude |
| SMTP account | SMTP | Send an Email (both workflows) |

The error-workflow setting was removed from the exports. If you use one, set it under **Workflow settings → Error workflow** after import.

### Google Sheet

One spreadsheet with two tabs:

- **clients**: `client_id`, `domain`, `report_name`, `business_type`, `key_paths`, `email_to`, `active`, `gsc_property`, `ga4_property_id`
- **checks**: the check catalog. The workflow reads at least `check_id`, `category`, `severity`, `fires_when`.

### Postgres

The workflows read from and upsert into a `seo_runs` table. The schema below is inferred from the queries:

```sql
CREATE TABLE seo_runs (
  client_id   text    NOT NULL,
  run_date    date    NOT NULL,
  overall     numeric,
  categories  jsonb,
  findings    jsonb,
  report_html text,
  analytics   jsonb,
  PRIMARY KEY (client_id, run_date)
);
```

### seo-runner service

`runner/runner.py` is a small Python service (standard library only) that wraps the open-source [claude-seo](https://github.com/AgriciDaniel/claude-seo) toolkit (v2.4.2). It runs in Docker on the same network as n8n and is reached at `http://seo-runner:8088`:

- `POST /collect` takes a client row and returns `client`, `run_date`, `facts`, `code_findings`, `psi`, `analytics`, `offsite`, `robots_txt`, `llms_status` and `sitemap_count`. The timeout is 15 minutes.
- `POST /pdf` takes `{ html, filename, footer }` and returns the PDF as a file.
- `GET /health` returns `{"ok": true}`.

Both POST endpoints require `Authorization: Bearer <RUNNER_TOKEN>`.

## Importing

1. Import `seo-monthly-audit.json` first, then `seo-monthly-main.json` (n8n: **Workflows → Import from File**).
2. In **Main**, open the **Run Audit** node and select the Audit workflow. It is set to the placeholder `REPLACE_WITH_AUDIT_WORKFLOW_ID`.
3. Attach the credentials listed above on every node that uses one.
4. In **Get clients** and **Get checks**, replace `YOUR_SHEET_ID` with your Google Sheet's URL.
5. In both **Send an Email** nodes, change the placeholder address `reports@example.com` to your own sender and recipient.
6. To test, run **Audit** manually. The **Test client** node supplies a sample client (`example.com`); edit it to point at a site you own.
7. Activate **Main** when you're ready. Both workflows import inactive.

## Customising

- **Report theme**: edit the `THEME` block at the top of the **Build PDF** code node (name, website, logo, brand and accent colours).
- **Model and effort**: set in **Build claude request** (`model`, `max_tokens`, `output_config.effort`).
- **Category weights**: the `W` object in **Score and compare**.
