#!/usr/bin/env python3
"""seo-runner: a small HTTP service that runs the claude-seo scripts for n8n.

POST /pdf      {"html": "...", "filename": "x.pdf", "footer": "..."} -> application/pdf
  (Chromium from claude-seo's own environment prints n8n's report HTML; JavaScript off,
   only https images, fonts and stylesheets may load)
POST /collect  {"domain": "https://example.com/", "key_paths": "/pricing/,/about/", ...}
  -> the same fact sheet the n8n guide's "Extract facts" node produced
     (facts, code_findings, psi, robots_txt, llms_status, sitemap_count),
     built from claude-seo's own scripts instead of hand-written regex.
GET  /health   -> {"ok": true, "claude_seo": "<version>"}

Every network fetch goes through claude-seo's scripts (render_page.py,
sitemap_discovery.py, pagespeed_check.py), so its URL-safety layer applies.
Optional: Search Console + GA4 per client (gsc_property / ga4_property_id in the
request) through gsc_query.py and ga4_report.py, using a service account.
Off-site data (runs alongside the page audits):
  - crux_history.py      real-user Core Web Vitals from the Chrome UX Report (same Google API key)
  - bing_webmaster.py    inbound links and referring domains (needs BING_WEBMASTER_API_KEY)
  - commoncrawl_graph.py domain authority rank from Common Crawl's public web graph (no key)
Only the Python standard library is used here.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urljoin, urlparse

REPO = os.environ.get("CLAUDE_SEO_DIR", "/opt/claude-seo")
LAUNCHER = os.environ.get("CLAUDE_SEO_LAUNCHER", os.path.join(REPO, "scripts", "claude-seo"))
TOKEN = os.environ.get("RUNNER_TOKEN", "")
PORT = int(os.environ.get("PORT", "8088"))
MAX_PAGES = int(os.environ.get("MAX_PAGES", "20"))
PSI_URLS = int(os.environ.get("PSI_URLS", "3"))
PAGE_DELAY = float(os.environ.get("PAGE_DELAY_SECONDS", "1"))
SCRIPT_TIMEOUT = int(os.environ.get("SCRIPT_TIMEOUT_SECONDS", "180"))
MAX_CHILD_SITEMAPS = 25
ANALYTICS_DAYS = int(os.environ.get("ANALYTICS_DAYS", "28"))
LOW_CTR_MIN_IMPRESSIONS = int(os.environ.get("LOW_CTR_MIN_IMPRESSIONS", "500"))
CRUX = os.environ.get("CRUX", "1") == "1"
COMMONCRAWL = os.environ.get("COMMONCRAWL", "1") == "1"
LINKS_MIN_DOMAINS = int(os.environ.get("LINKS_MIN_DOMAINS", "10"))
JOBS = threading.Semaphore(int(os.environ.get("MAX_CONCURRENT_AUDITS", "1")))
PDF_JOBS = threading.Semaphore(1)
SEO_DATA_DIR = os.environ.get("CLAUDE_SEO_DATA_DIR", "/opt/claude-seo-data")
PDF_PYTHON = os.environ.get("PDF_PYTHON", os.path.join(SEO_DATA_DIR, ".venv", "bin", "python"))
# claude-seo's setup installs Chromium here (see its scripts/runtime.py)
PDF_BROWSERS = os.environ.get("PLAYWRIGHT_BROWSERS_PATH", os.path.join(SEO_DATA_DIR, "ms-playwright"))
PDF_MAX_BYTES = 8 * 1024 * 1024

IMPORTANT = re.compile(r"/(pricing|about|contact|services?|platform|features|industries|faqs?|blog)/?$", re.I)
ZERO_COUNTER = re.compile(r"^0(\.0+)?\s*[%+kKmMbB]*\+?$")
LOREM = re.compile(r"lorem ipsum|sed ut perspiciatis", re.I)
# Sitemap URLs that usually should NOT be there (shop utility pages, theme fragments, archives).
# A few are always audited so "noindex page in sitemap" and thin-fragment issues get caught.
PROBE = re.compile(r"/(cart|checkout|my-account|account|login|layouts?|elementor-hf|tag|author|attachment)(/|$)", re.I)
MAX_PROBES = int(os.environ.get("MAX_PROBES", "4"))
# Theme fragments that should never be indexable pages
TEMPLATE_PAGE = re.compile(r"/(layouts?|elementor-hf|elementor_library|template-parts?)(/|$)", re.I)
UTILITY_PAGE = re.compile(r"/(cart|checkout|my-account|account|login|wp-login\.php)(/|$)", re.I)
LEGAL_PAGE = re.compile(r"/(terms|terms-of-service|terms-and-conditions|terms-of-use|tos|eula|user-agreement|legal)(/|$|\.)", re.I)
COMMERCE_PAGE = re.compile(r"/(cart|checkout|pricing|plans|product|shop|subscribe)(/|$)", re.I)
CHATGPT_UTM = re.compile(r"utm_source=(chatgpt\.com|chatgpt|openai)", re.I)
AI_RESIDUE = re.compile(r"as an ai language model|as an ai(,| model)|i hope this helps|certainly[!,] here|"
                        r"here(?:'s| is) (?:a|an|the) (?:revised|rewritten|updated) |\[insert [^\]]{2,40}\]|"
                        r"as of my (?:last )?knowledge (?:update|cutoff)|regenerate response|i can(?:not|'t) browse", re.I)
PRICE_TEXT = re.compile(r"[$€£]\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)")
PRICE_LD = re.compile(r'"(?:price|lowPrice)"\s*:\s*"?(\d+(?:\.\d+)?)'
                      r'|product:price:amount"\s+content="(\d+(?:\.\d+)?)'
                      r'|woocommerce-Price-currencySymbol">[^<]{1,8}</span>\s*(\d{1,6}(?:\.\d{1,2})?)')


# ---------------------------------------------------------------- helpers
def run(script: str, *args: str, stdin: str | None = None, timeout: int = SCRIPT_TIMEOUT):
    """Run a bundled claude-seo script through its launcher; return (json|None, code, stderr)."""
    try:
        p = subprocess.run(
            [LAUNCHER, "run", script, *args],
            input=stdin, capture_output=True, text=True, timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return None, 124, f"{script} timed out after {timeout}s"
    out = p.stdout.strip()
    try:
        data = json.loads(out) if out else None
    except json.JSONDecodeError:
        data = None
    return data, p.returncode, p.stderr[-1500:]


def fetch_raw(url: str) -> dict:
    """Plain fetch (no browser) through render_page.py's safe fetch."""
    data, _, err = run("render_page.py", url, "--mode", "never", "--no-extract", "--json")
    if not data:
        return {"status": None, "body": "", "headers": {}, "error": err or "no output"}
    return {
        "status": data.get("status_code"),
        "body": data.get("raw_content") or data.get("content") or "",
        "headers": data.get("headers") or {},
        "error": data.get("error"),
    }


def header(headers: dict, name: str):
    for k, v in (headers or {}).items():
        if k.lower() == name:
            return str(v)
    return None


def norm(u: str | None) -> str:
    return re.sub(r"[?#].*$", "", str(u or "")).rstrip("/")


def parse_urlset(xml: str) -> list[dict]:
    out = []
    for block in re.findall(r"<url>([\s\S]*?)</url>", xml, re.I):
        loc = re.search(r"<loc>\s*([^<]+?)\s*</loc>", block, re.I)
        mod = re.search(r"<lastmod>\s*([^<]+?)\s*</lastmod>", block, re.I)
        if loc:
            out.append({"loc": loc.group(1), "lastmod": mod.group(1) if mod else ""})
    return out


def child_sitemaps(xml: str) -> list[str]:
    return re.findall(r"<sitemap>[\s\S]*?<loc>\s*([^<]+?)\s*</loc>", xml, re.I)


# ---------------------------------------------------------------- stages
def collect_sitemap(origin: str) -> tuple[dict, list[dict]]:
    disc, _, err = run("sitemap_discovery.py", origin, "--json")
    disc = disc or {"found": [], "error": err}
    urls: list[dict] = []
    seen_files: set[str] = set()
    queue = [(f["url"], f.get("kind")) for f in disc.get("found", [])]
    while queue and len(seen_files) < MAX_CHILD_SITEMAPS:
        file_url, _kind = queue.pop(0)
        if file_url in seen_files:
            continue
        seen_files.add(file_url)
        body = fetch_raw(file_url)["body"]
        if re.search(r"<sitemapindex", body, re.I):
            queue.extend((c, "sitemapindex") for c in child_sitemaps(body))
        else:
            urls.extend(parse_urlset(body))
    dedup = {u["loc"]: u for u in urls}
    return disc, list(dedup.values())


def pick_pages(origin: str, key_paths: str, urls: list[dict], top_traffic: list[str] = ()) -> list[str]:
    pick: list[str] = [origin + "/"]
    for p in [s.strip() for s in str(key_paths or "").split(",") if s.strip()]:
        u = urljoin(origin + "/", p)
        if u not in pick:
            pick.append(u)
    probes = [u["loc"] for u in urls if PROBE.search(urlparse(u["loc"]).path)]
    for u in probes[:MAX_PROBES]:
        if u not in pick:
            pick.append(u)
    host = urlparse(origin).netloc
    for u in top_traffic:
        if len(pick) >= 10:
            break
        if urlparse(u).netloc == host and u not in pick:
            pick.append(u)
    for u in urls:
        if len(pick) >= 14:
            break
        if IMPORTANT.search(u["loc"]) and u["loc"] not in pick:
            pick.append(u["loc"])
    rest = sorted((u for u in urls if u["loc"] not in pick), key=lambda u: u["lastmod"], reverse=True)
    for u in rest:
        if len(pick) >= MAX_PAGES:
            break
        pick.append(u["loc"])
    return pick[:MAX_PAGES]


def audit_page(url: str, in_sitemap: bool, workdir: str) -> dict:
    rendered, _, err = run("render_page.py", url, "--mode", "auto", "--json")
    if not rendered:
        return {"url": url, "status": None, "error": err, "in_sitemap": in_sitemap}
    html = rendered.get("content") or rendered.get("raw_content") or ""
    path = os.path.join(workdir, f"page-{abs(hash(url))}.html")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(html)
    parsed, _, _ = run("parse_html.py", path, "--url", rendered.get("url") or url, "--json")
    parsed = parsed or {}
    text = rendered.get("extracted_text") or ""
    quality = None
    if len(text.split()) >= 150:
        quality, _, _ = run("content_quality.py", "-", "--json", stdin=text)
    sd = rendered.get("structured_data") or {}
    types, ld_errors = [], []
    for b in sd.get("blocks", []):
        if b.get("valid"):
            types.extend(t if isinstance(t, str) else "/".join(t) for t in b.get("types", []))
        elif b.get("valid") is False:
            ld_errors.append(b.get("error"))
    headers = rendered.get("headers") or {}
    images = parsed.get("images", [])
    og = parsed.get("open_graph", {})
    links = parsed.get("links", {})
    legal_links = sorted({urlparse(l["href"]).path for l in links.get("internal", [])
                          if LEGAL_PAGE.search(urlparse(str(l.get("href", ""))).path)})[:5]
    chatgpt_links = sorted({l["href"] for l in links.get("external", []) if CHATGPT_UTM.search(str(l.get("href", "")))})[:5]
    residue = sorted({m.group(0).strip()[:60] for m in AI_RESIDUE.finditer(text)})[:5]
    marked = {float(next(g for g in m if g)) for m in PRICE_LD.findall(html)}
    prices = sorted(marked or {float(p.replace(",", "")) for p in PRICE_TEXT.findall(text)})[:10]
    phones = sorted({re.sub(r"\D", "", l["href"][4:]) for l in
                     parsed.get("links", {}).get("internal", []) + parsed.get("links", {}).get("external", [])
                     if str(l.get("href", "")).lower().startswith("tel:")})
    return {
        "url": url,
        "final_url": rendered.get("url"),
        "status": rendered.get("status_code"),
        "error": rendered.get("error"),
        "in_sitemap": in_sitemap,
        "render_mode": rendered.get("mode_used"),
        "is_spa": rendered.get("is_spa"),
        "redirects": len(rendered.get("redirect_chain") or []),
        "title": parsed.get("title") or "",
        "description": parsed.get("meta_description"),
        "robots": parsed.get("meta_robots"),
        "og_type": og.get("og:type"),
        "canonical": parsed.get("canonical"),
        "h1": parsed.get("h1", []),
        "h2": parsed.get("h2", [])[:12],
        "suspicious_headings": parsed.get("h1_suspicious", []) + parsed.get("h2_suspicious", []),
        "words": parsed.get("word_count", 0),
        "images": len(images),
        "images_no_alt": sum(1 for i in images if not str(i.get("alt") or "").strip()),
        "jsonld_types": sorted(set(types)),
        "jsonld_errors": ld_errors,
        "phones": [p for p in phones if p],
        "legal_links": legal_links,
        "chatgpt_utm_links": chatgpt_links,
        "ai_residue": residue,
        "prices": prices,
        "publication_date": rendered.get("publication_date"),
        "content_quality": quality and {k: quality.get(k) for k in
                                        ("overall_quality", "filler_score", "ai_pattern_score",
                                         "repetition_score", "flags")},
        "headers": {
            "encoding": header(headers, "content-encoding"),
            "hsts": bool(header(headers, "strict-transport-security")),
            "nosniff": bool(header(headers, "x-content-type-options")),
            "referrer": bool(header(headers, "referrer-policy")),
        },
        "text_sample": text[:2500],
    }


def run_psi(urls: list[str]) -> list[dict]:
    out = []
    for url in urls:
        data, _, err = run("pagespeed_check.py", url, "--strategy", "both", "--psi-only", "--json", timeout=300)
        for strategy in ("mobile", "desktop"):
            r = ((data or {}).get("psi") or {}).get(strategy) or {}
            if not r or r.get("error"):
                out.append({"url": url, "strategy": strategy, "error": r.get("error") or err or "no result"})
                continue
            lab = r.get("lab_metrics", {})
            fm = r.get("field_metrics", {})
            field = lambda name: (fm.get(f"url_{name}") or fm.get(f"origin_{name}") or {}).get("p75")
            out.append({
                "url": url, "strategy": strategy,
                "lab": {
                    "score": r.get("lighthouse_scores", {}).get("performance"),
                    "lcp_ms": (lab.get("largest-contentful-paint") or {}).get("value"),
                    "tbt_ms": (lab.get("total-blocking-time") or {}).get("value"),
                    "cls": (lab.get("cumulative-layout-shift") or {}).get("value"),
                    "ttfb_ms": field("experimental_time_to_first_byte"),
                },
                "field": {
                    "lcp_ms": field("largest_contentful_paint"),
                    "inp_ms": field("interaction_to_next_paint"),
                    "cls": field("cumulative_layout_shift"),
                    "source": "url" if any(k.startswith("url_") for k in fm) else ("origin" if fm else None),
                },
                "top_opportunities": [o["title"] for o in r.get("opportunities", [])[:5]],
            })
    return out


def run_analytics(client: dict) -> dict:
    """Search Console + GA4 through claude-seo's gsc_query.py / ga4_report.py.

    Uses the service account in GOOGLE_APPLICATION_CREDENTIALS; each client adds
    that account's email to their own Search Console and GA4 property.
    """
    out: dict = {"gsc": None, "ga4": None, "errors": []}
    gsc = str(client.get("gsc_property") or "").strip()
    ga4 = re.sub(r"^properties/", "", str(client.get("ga4_property_id") or "").strip())
    if gsc:
        pages, _, err = run("gsc_query.py", "query", "--property", gsc, "--days", str(ANALYTICS_DAYS),
                            "--dimensions", "page", "--limit", "500", "--json", timeout=180)
        queries, _, err2 = run("gsc_query.py", "query", "--property", gsc, "--days", str(ANALYTICS_DAYS),
                               "--dimensions", "query", "--limit", "100", "--json", timeout=180)
        pages = pages or {"error": err or "no output from gsc_query.py"}
        queries = queries or {"error": err2 or "no output from gsc_query.py"}
        row = lambda r, key: {key: (r.get("keys") or [""])[0], "clicks": r.get("clicks", 0),
                              "impressions": r.get("impressions", 0), "ctr": r.get("ctr", 0),
                              "position": r.get("position", 0)}
        out["gsc"] = {
            "property": gsc,
            "date_range": pages.get("date_range"),
            # no totals on error, so a failed call never looks like a 100% traffic drop
            "totals": None if pages.get("error") else pages.get("totals"),
            "totals_source": pages.get("totals_source"),
            "pages": [row(r, "url") for r in pages.get("rows", [])][:200],
            "top_queries": [row(r, "query") for r in queries.get("rows", [])][:25],
            "quick_wins": [row(r, "query") for r in queries.get("quick_wins", [])][:10],
            "warnings": pages.get("warnings", []),
        }
        for e in (pages.get("error"), queries.get("error")):
            if e:
                out["errors"].append(f"Search Console ({gsc}): {e}")
    if ga4:
        rep, _, err = run("ga4_report.py", "--property", ga4, "--days", str(ANALYTICS_DAYS),
                          "--report", "organic", "--limit", "50", "--json", timeout=180)
        rep = rep or {"error": err or "no output from ga4_report.py"}
        out["ga4"] = {
            "property": ga4,
            "date_range": rep.get("date_range"),
            "totals": None if rep.get("error") else (rep.get("totals") or None),
            "top_pages": rep.get("top_pages", [])[:50],
        }
        for e in (rep.get("error"), rep.get("pages_error")):
            if e:
                out["errors"].append(f"Google Analytics ({ga4}): {e}")
    out["errors"] = list(dict.fromkeys(out["errors"]))
    return out


def attach_traffic(facts: list[dict], analytics: dict, origin: str) -> None:
    gsc = {norm(p["url"]): p for p in ((analytics.get("gsc") or {}).get("pages") or [])}
    ga = {norm(urljoin(origin + "/", p.get("landing_page") or "")): p
          for p in ((analytics.get("ga4") or {}).get("top_pages") or [])}
    for f in facts:
        keys = {norm(f["url"]), norm(f.get("final_url"))}
        g = next((gsc[k] for k in keys if k in gsc), None)
        a = next((ga[k] for k in keys if k in ga), None)
        f["traffic"] = None if not (g or a) else {
            "gsc_clicks": g and g["clicks"], "gsc_impressions": g and g["impressions"],
            "gsc_ctr": g and g["ctr"], "gsc_position": g and g["position"],
            "ga4_sessions": a and a.get("sessions"), "ga4_engagement_rate": a and a.get("engagement_rate"),
        }


# ---------------------------------------------------------------- checks
def robots_groups(text: str) -> list[dict]:
    groups, cur = [], None
    for line in text.splitlines():
        m = re.match(r"^([a-z-]+)\s*:\s*(.*)$", re.sub(r"#.*", "", line).strip(), re.I)
        if not m:
            continue
        k, v = m.group(1).lower(), m.group(2).strip()
        if k == "user-agent":
            if cur is None or cur["rules"]:
                cur = {"agents": [], "rules": []}
                groups.append(cur)
            cur["agents"].append(v.lower())
        elif cur is not None and k in ("allow", "disallow"):
            cur["rules"].append((k, v))
    return groups


def blocked(groups: list[dict], bot: str) -> bool:
    g = next((g for g in groups if bot.lower() in g["agents"]), None) or \
        next((g for g in groups if "*" in g["agents"]), None)
    return bool(g) and any(k == "disallow" and v == "/" for k, v in g["rules"]) and \
        not any(k == "allow" and v == "/" for k, v in g["rules"])


def code_findings(origin, facts, robots, llms, sitemap_disc, metadata, psi, analytics=None, offsite=None,
                  sitemap_urls=None) -> list[dict]:
    F: dict[str, dict] = {}

    def add(fid, url=None, note=None):
        f = F.setdefault(fid, {"id": fid, "urls": [], "notes": []})
        if url and url not in f["urls"]:
            f["urls"].append(url)
        if note:
            f["notes"].append(note)

    for f in facts:
        u = f["url"]
        if f.get("status") != 200:
            add("tech-status-not-200", u, f"{u}: status {f.get('status')} {f.get('error') or ''}".strip())
            continue
        if re.search(r"noindex", f.get("robots") or "", re.I):
            if f["in_sitemap"]:
                add("tech-noindex-in-sitemap", u)
            continue
        if not f["canonical"]:
            add("tech-canonical-missing", u)
        elif norm(urljoin(u, f["canonical"])) != norm(f.get("final_url") or u):
            add("tech-canonical-elsewhere", u, f"{u} -> {f['canonical']}")
        if not f["title"]:
            add("onpage-title-missing", u)
        if not f["description"]:
            add("onpage-meta-missing", u)
        if not f["h1"]:
            add("onpage-h1-missing", u)
        if len(f["h1"]) > 1:
            add("onpage-h1-multiple", u, f"{u}: {len(f['h1'])} H1s")
        if f["words"] < 300:
            add("content-thin", u, f"{u}: {f['words']} words outside nav/header/footer")
        if LOREM.search(f["text_sample"]):
            add("content-placeholder", u, f"{u}: lorem ipsum")
        zeros = [h for h in f["suspicious_headings"] if ZERO_COUNTER.match(h.strip())]
        if zeros:
            add("content-placeholder", u, f"{u}: counters showing {', '.join(zeros[:4])}")
        if f["images_no_alt"]:
            add("img-alt-missing", u, f"{u}: {f['images_no_alt']} of {f['images']} images")
        if f["jsonld_errors"]:
            add("schema-invalid", u, f"{u}: {f['jsonld_errors'][0]}")
        if f["render_mode"] == "raw" and not re.match(r"^(gzip|br|deflate|zstd)", f["headers"]["encoding"] or "", re.I):
            add("tech-no-compression", u)
        h = f["headers"]
        missing = [n for n, ok in (("HSTS", h["hsts"]), ("X-Content-Type-Options", h["nosniff"]),
                                   ("Referrer-Policy", h["referrer"])) if not ok]
        if missing:
            add("tech-security-headers", u, f"{u}: missing {', '.join(missing)}")

    for key, fid in (("title", "onpage-title-duplicate"), ("description", "onpage-meta-duplicate")):
        groups: dict[str, list[str]] = {}
        for f in facts:
            if f.get("status") == 200 and f.get(key):
                groups.setdefault(f[key], []).append(f["url"])
        for us in groups.values():
            if len(us) > 1:
                for x in us:
                    add(fid, x)

    if metadata and metadata.get("site_risk") in ("high", "medium"):
        for p in metadata.get("pages", []):
            if p.get("templated"):
                add("onpage-meta-templated", p.get("url"))
        add("onpage-meta-templated", None, f"site_risk {metadata['site_risk']}, ratio {metadata.get('templated_ratio')}")

    home = next((f for f in facts if norm(f["url"]) == origin), None)
    if home and home.get("status") == 200:
        if not any(re.search(r"Organization|LocalBusiness", t) for t in home["jsonld_types"]):
            add("schema-org-missing", home["url"])
        if "WebSite" not in home["jsonld_types"]:
            add("schema-website-missing", home["url"])
    for f in facts:
        if f.get("status") == 200 and f.get("og_type") == "article" and norm(f["url"]) != origin \
                and not any(re.search(r"Article|BlogPosting", t) for t in f["jsonld_types"]):
            add("schema-article-missing", f["url"])

    phones = sorted({p for f in facts for p in f.get("phones", [])})
    if len(phones) > 1:
        add("local-nap-inconsistent", origin + "/", f"phone numbers found: {', '.join(phones)}")

    if not sitemap_disc.get("found"):
        add("tech-sitemap-missing", origin + "/robots.txt", "; ".join(sitemap_disc.get("warnings", [])) or None)

    groups = robots_groups(robots["body"] if robots["status"] == 200 else "")
    for bot in ("Googlebot", "Bingbot"):
        if blocked(groups, bot):
            add("tech-robots-blocks-search", origin + "/robots.txt", bot)
    for bot in ("OAI-SearchBot", "PerplexityBot", "Claude-SearchBot"):
        if blocked(groups, bot):
            add("geo-ai-bots-blocked", origin + "/robots.txt", bot)
    if llms["status"] != 200:
        add("geo-llms-txt-missing", origin + "/llms.txt")
    else:
        listed = re.findall(r"https?://[^\s)\]>\"']+", llms.get("body") or "")
        early = [u for u in listed[:5] if UTILITY_PAGE.search(urlparse(u).path)]
        if early:
            add("geo-llms-txt-order", origin + "/llms.txt", f"first links in llms.txt include {', '.join(early)}")

    # Bots with their own robots.txt group ignore the * group, so its Disallow rules must be repeated there
    star = next((g for g in groups if "*" in g["agents"]), None)
    star_dis = {v for k, v in (star or {}).get("rules", []) if k == "disallow" and v and v != "/"}
    for g in groups:
        if g is star or "*" in g["agents"]:
            continue
        own = {v for k, v in g["rules"] if k == "disallow"}
        if "/" in own:
            continue
        missing = sorted(star_dis - own)
        if missing:
            add("tech-robots-group-drops-rules", origin + "/robots.txt",
                f"{', '.join(g['agents'][:3])}: no Disallow for {', '.join(missing[:4])}")

    # Site-wide content checks that need every page
    loc = [u["loc"] for u in (sitemap_urls or [])]
    commerce = any(COMMERCE_PAGE.search(urlparse(u).path) for u in loc + [f["url"] for f in facts])
    has_terms = any(f.get("legal_links") for f in facts) or any(LEGAL_PAGE.search(urlparse(u).path) for u in loc)
    if commerce and not has_terms and facts:
        add("content-terms-missing", origin + "/", "no terms / terms-of-service page linked from any checked page or in the sitemap")
    for f in facts:
        u = f["url"]
        if f.get("status") != 200:
            continue
        path = urlparse(u).path
        if TEMPLATE_PAGE.search(path) and f.get("in_sitemap") and "noindex" not in str(f.get("robots") or "").lower():
            add("tech-template-pages-indexed", u)
        for link in f.get("chatgpt_utm_links") or []:
            add("content-chatgpt-utm-links", u, f"{u} -> {link}")
        if f.get("ai_residue"):
            add("content-ai-residue", u, f"{u}: \"{f['ai_residue'][0]}\"")
        product = "/product/" in path or "Product" in " ".join(f.get("jsonld_types") or []) or f.get("og_type") == "product"
        paid = [p for p in f.get("prices") or [] if p > 0]
        if product and paid and min(paid) <= 1:
            add("content-test-products", u, f"{u}: price {min(paid):g}")
        elif product and re.search(r"\btest\b", f.get("title") or "", re.I):
            add("content-test-products", u, f"{u}: title \"{f['title']}\"")

    for p in psi:
        if "lab" not in p:
            continue
        lcp = p["field"]["lcp_ms"] if p["field"]["lcp_ms"] is not None else p["lab"]["lcp_ms"]
        cls = p["field"]["cls"] if p["field"]["cls"] is not None else p["lab"]["cls"]
        if lcp is not None and lcp > 4000:
            add("perf-lcp-poor", p["url"], f"{p['url']} {p['strategy']}: LCP {lcp / 1000:.1f} s")
        if p["field"]["inp_ms"] is not None and p["field"]["inp_ms"] > 500:
            add("perf-inp-poor", p["url"], f"{p['url']} {p['strategy']}: INP {p['field']['inp_ms']} ms")
        if cls is not None and cls > 0.25:
            add("perf-cls-poor", p["url"], f"{p['url']} {p['strategy']}: CLS {cls:.2f}")
        if p["lab"]["ttfb_ms"] is not None and p["lab"]["ttfb_ms"] > 800:
            add("perf-ttfb-slow", p["url"], f"{p['url']} {p['strategy']}: TTFB {round(p['lab']['ttfb_ms'])} ms")
    gsc = (analytics or {}).get("gsc") or {}
    low = sorted((p for p in gsc.get("pages", []) if p["impressions"] >= LOW_CTR_MIN_IMPRESSIONS
                  and p["ctr"] < 1.0 and p["position"] <= 10), key=lambda p: -p["impressions"])
    for p in low[:10]:
        add("gsc-low-ctr", p["url"], f"{p['url']}: {p['impressions']} impressions, CTR {p['ctr']}%, "
                                     f"position {p['position']}")
    for q in gsc.get("quick_wins", [])[:5]:
        add("gsc-quick-wins", None, f"\"{q['query']}\": position {q['position']}, "
                                    f"{q['impressions']} impressions, {q['clicks']} clicks")

    offsite = offsite or {}
    crux = offsite.get("crux") or {}
    home = origin + "/"
    poor_ids = {"largest_contentful_paint": "perf-lcp-poor", "interaction_to_next_paint": "perf-inp-poor",
                "cumulative_layout_shift": "perf-cls-poor"}
    for name, m in (crux.get("metrics") or {}).items():
        if name not in poor_ids or m.get("p75") is None:
            continue
        shown = f"{m['p75']}{' ms' if m.get('unit') == 'ms' else ''}"
        if m.get("poor_threshold") is not None and m["p75"] > m["poor_threshold"]:
            add(poor_ids[name], home, f"real users ({crux.get('form_factor')}, CrUX to {crux.get('period_end')}): "
                                      f"{m['label']} p75 {shown}")
        if m.get("trend") == "degrading" and (m.get("change_pct") or 0) >= 10:
            add("perf-cwv-degrading", home, f"real-user {m['label']} p75 worsened {m['change_pct']}% over "
                                            f"{crux.get('weeks')} weeks (now {shown})")
    bing = (offsite.get("backlinks") or {}).get("bing") or {}
    if bing.get("status") in ("success", "partial") and bing.get("referring_domains", 0) < LINKS_MIN_DOMAINS:
        add("links-few-referring-domains", home, f"Bing shows {bing['referring_domains']} referring domains "
                                                 f"({bing.get('links_sampled')} links sampled)")
    cc = (offsite.get("backlinks") or {}).get("commoncrawl") or {}
    if "in_rankings" in cc and not cc.get("in_rankings"):
        add("links-low-authority", home, f"Common Crawl {cc.get('release')}: {cc.get('note')}")
    return list(F.values())


# ---------------------------------------------------------------- off-site data
def run_crux(origin: str) -> dict | None:
    """Real-user Core Web Vitals for the whole origin, phones first."""
    if not CRUX:
        return None
    data, form = None, "PHONE"
    for form in ("PHONE", None):
        args = ["crux_history.py", origin, "--origin", "--json"] + (["--form-factor", form] if form else [])
        data, _, err = run(*args, timeout=90)
        if data and not data.get("error"):
            break
    if not data:
        return {"error": (err or "no output").strip()[-300:]}
    if data.get("error"):
        return {"error": data["error"]}
    periods = data.get("collection_periods") or []
    out = {"form_factor": form or "ALL", "weeks": len(periods),
           "period_end": periods[-1]["last"] if periods else None, "metrics": {}}
    for name, m in (data.get("metrics") or {}).items():
        t = (data.get("trends") or {}).get(name) or {}
        good = [g for g in (m.get("good_percentages") or []) if g is not None]
        out["metrics"][name] = {
            "label": m.get("label"), "unit": m.get("unit"), "p75": m.get("latest_p75"),
            "good_pct": good[-1] if good else None,
            "good_threshold": m.get("good_threshold"), "poor_threshold": m.get("poor_threshold"),
            "trend": t.get("direction"), "change_pct": t.get("change_pct"),
        }
    return out


def _host(url: str) -> str:
    h = (urlparse(url).hostname or "").lower().rstrip(".")
    return h[4:] if h.startswith("www.") else h


def run_bing(origin: str) -> dict:
    """Inbound links from Bing Webmaster Tools for a site verified in that account."""
    if not os.environ.get("BING_WEBMASTER_API_KEY"):
        return {"status": "not_configured"}
    links, _, err = run("bing_webmaster.py", "links", origin + "/", "--json", timeout=300)
    if not links or links.get("status") not in ("success", "partial"):
        return {"status": "error", "error": ((links or {}).get("error") or err or "no output").strip()[-300:]}
    counts, _, _ = run("bing_webmaster.py", "counts", origin + "/", "--json", timeout=300)
    own = _host(origin)
    items = [l for l in (links.get("data") or {}).get("links", []) if _host(l.get("source_url", "")) != own]
    domains, anchors, targets = {}, {}, {}
    for l in items:
        d = _host(l["source_url"])
        domains[d] = domains.get(d, 0) + 1
        a = (l.get("anchor_text") or "").strip()[:80] or "(no text / image link)"
        anchors[a] = anchors.get(a, 0) + 1
        targets[l.get("target_url")] = targets.get(l.get("target_url"), 0) + 1
    top = lambda d, n: [{"name": k, "links": v} for k, v in sorted(d.items(), key=lambda kv: -kv[1])[:n]]
    cdata = (counts or {}).get("data") or {}
    return {
        "status": links["status"],
        "referring_domains": len(domains),
        "links_sampled": len(items),
        "inbound_links_total": cdata.get("sampled_inbound_link_count"),
        "pages_with_links": cdata.get("pages_with_links_sample"),
        "complete": bool((links.get("data") or {}).get("complete")) and bool(cdata.get("complete")),
        "top_referring_domains": top(domains, 10),
        "top_anchors": top(anchors, 10),
        "top_linked_pages": top(targets, 5),
    }


def run_commoncrawl(origin: str) -> dict | None:
    """Domain authority rank from Common Crawl's quarterly web graph (cached 90 days)."""
    if not COMMONCRAWL:
        return None
    data, _, err = run("commoncrawl_graph.py", _host(origin), "--json", "--timeout", "60", timeout=900)
    if not data or data.get("status") != "success":
        return {"error": ((data or {}).get("error") or err or "no output").strip()[-300:]}
    d = data.get("data") or {}
    return {k: d.get(k) for k in ("in_crawl", "in_rankings", "pagerank_rank", "harmonic_centrality_rank",
                                  "n_hosts", "note")} | {"release": (data.get("metadata") or {}).get("release")}


# ---------------------------------------------------------------- orchestration
def collect(client: dict) -> dict:
    domain = str(client.get("domain") or "").strip()
    parsed = urlparse(domain if "://" in domain else "https://" + domain)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("domain must be a public http(s) URL")
    origin = f"{parsed.scheme}://{parsed.netloc}"
    started = time.monotonic()

    robots = fetch_raw(origin + "/robots.txt")
    llms = fetch_raw(origin + "/llms.txt")
    sitemap_disc, sitemap_urls = collect_sitemap(origin)
    analytics = run_analytics(client)
    top_traffic = [p["url"] for p in sorted(((analytics.get("gsc") or {}).get("pages") or []),
                                            key=lambda p: -p["clicks"])][:6]
    pages = pick_pages(origin, client.get("key_paths", ""), sitemap_urls, top_traffic)
    in_sitemap = {u["loc"] for u in sitemap_urls}

    # PageSpeed: home page, key pages, then the pages with the most search clicks, then other audited pages
    psi_targets = []
    for u in ([origin + "/"] + [urljoin(origin + "/", p.strip()) for p in str(client.get("key_paths", "")).split(",")
                                if p.strip()] + top_traffic + [u for u in pages if not PROBE.search(urlparse(u).path)]):
        if u not in psi_targets:
            psi_targets.append(u)
    with ThreadPoolExecutor(max_workers=4) as pool, tempfile.TemporaryDirectory() as workdir:
        psi_future = pool.submit(run_psi, psi_targets[:PSI_URLS])
        crux_future = pool.submit(run_crux, origin)
        bing_future = pool.submit(run_bing, origin)
        cc_future = pool.submit(run_commoncrawl, origin)
        facts = []
        for i, url in enumerate(pages):
            if i:
                time.sleep(PAGE_DELAY)
            facts.append(audit_page(url, url in in_sitemap, workdir))
        pairs_path = os.path.join(workdir, "pairs.json")
        with open(pairs_path, "w", encoding="utf-8") as fh:
            json.dump([{"url": f["url"], "title": f.get("title") or "", "description": f.get("description") or ""}
                       for f in facts if f.get("status") == 200], fh)
        metadata, _, _ = run("metadata_template.py", "--pairs-file", pairs_path, "--json")
        psi = psi_future.result()
        offsite = {"crux": crux_future.result(),
                   "backlinks": {"bing": bing_future.result(), "commoncrawl": cc_future.result()}}
    attach_traffic(facts, analytics, origin)

    return {
        "client": client,
        "run_date": datetime.now(timezone.utc).date().isoformat(),
        "claude_seo_version": claude_seo_version(),
        "sitemap_count": len(sitemap_urls),
        "sitemap": {"found": sitemap_disc.get("found", []), "warnings": sitemap_disc.get("warnings", [])},
        "robots_txt": robots["body"][:3000],
        "llms_status": llms["status"],
        "metadata_template": metadata and {k: metadata.get(k) for k in
                                           ("site_risk", "templated_ratio", "site_flags", "shared_cta_phrases")},
        "psi": psi,
        "facts": facts,
        "analytics": analytics,
        "offsite": offsite,
        "code_findings": code_findings(origin, facts, robots, llms, sitemap_disc, metadata, psi, analytics, offsite,
                                       sitemap_urls),
        "duration_seconds": round(time.monotonic() - started),
    }


def claude_seo_version() -> str:
    try:
        with open(os.path.join(REPO, "CHANGELOG.md"), encoding="utf-8") as fh:
            for line in fh:
                m = re.match(r"^## \[(\d+\.\d+\.\d+)\]", line)
                if m:
                    return m.group(1)
    except OSError:
        pass
    return "unknown"


# ---------------------------------------------------------------- PDF
PDF_SCRIPT = r"""
import json, sys
from playwright.sync_api import sync_playwright
src, dst, footer, exe = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] or None
html = open(src, encoding="utf-8").read()
OK = {"image", "font", "stylesheet"}
def gate(route):
    req = route.request
    if req.resource_type in OK and req.url.startswith("https://"):
        route.continue_()
    else:
        route.abort()
foot = ('<div style="font:7.5px Arial,sans-serif;color:#98A2B3;width:100%;padding:0 14mm;'
        'display:flex;justify-content:space-between"><span>' + footer + '</span>'
        '<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>')
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=exe)
    page = browser.new_context(java_script_enabled=False).new_page()
    page.route("**/*", gate)
    try:
        page.set_content(html, wait_until="networkidle", timeout=45000)
    except Exception:
        pass  # a slow logo or font must not block the report
    page.pdf(path=dst, prefer_css_page_size=True, print_background=True, display_header_footer=True,
             header_template="<span></span>", footer_template=foot)
    browser.close()
"""


def html_escape(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def make_pdf(html: str, footer: str = "") -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = os.path.join(tmp, "report.html"), os.path.join(tmp, "report.pdf")
        with open(src, "w", encoding="utf-8") as fh:
            fh.write(html)
        proc = subprocess.run([PDF_PYTHON, "-c", PDF_SCRIPT, src, dst, html_escape(footer[:200]),
                               os.environ.get("PDF_CHROMIUM", "")],
                              capture_output=True, text=True, timeout=120,
                              env={**os.environ, "PLAYWRIGHT_BROWSERS_PATH": PDF_BROWSERS})
        if proc.returncode != 0 or not os.path.exists(dst):
            raise RuntimeError((proc.stderr or proc.stdout or "pdf failed").strip()[-800:])
        with open(dst, "rb") as fh:
            return fh.read()


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict):
        data = json.dumps(body, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _authorized(self) -> bool:
        got = self.headers.get("Authorization", "")
        return bool(TOKEN) and hmac.compare_digest(got.encode(), f"Bearer {TOKEN}".encode())

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": True, "claude_seo": claude_seo_version()})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path not in ("/collect", "/pdf"):
            return self._send(404, {"error": "not found"})
        if not self._authorized():
            return self._send(401, {"error": "missing or wrong bearer token"})
        if self.path == "/pdf":
            return self._pdf()
        try:
            length = int(self.headers.get("Content-Length", "0"))
            client = json.loads(self.rfile.read(min(length, 65536)) or b"{}")
        except (ValueError, json.JSONDecodeError):
            return self._send(400, {"error": "body must be JSON"})
        if not JOBS.acquire(timeout=1800):
            return self._send(503, {"error": "busy, try again later"})
        try:
            self._send(200, collect(client))
        except ValueError as exc:
            self._send(400, {"error": str(exc)})
        except Exception as exc:  # report, don't crash the server
            self._send(500, {"error": f"{type(exc).__name__}: {exc}"})
        finally:
            JOBS.release()

    def _pdf(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > PDF_MAX_BYTES:
                return self._send(413, {"error": "html too large"})
            body = json.loads(self.rfile.read(length) or b"{}")
            html = body["html"]
        except (ValueError, KeyError, TypeError, json.JSONDecodeError):
            return self._send(400, {"error": 'body must be JSON with an "html" string'})
        name = re.sub(r"[^A-Za-z0-9._-]", "", str(body.get("filename") or "report.pdf"))[:80] or "report.pdf"
        if not PDF_JOBS.acquire(timeout=300):
            return self._send(503, {"error": "busy, try again later"})
        try:
            data = make_pdf(str(html), str(body.get("footer") or ""))
        except Exception as exc:
            return self._send(500, {"error": f"{type(exc).__name__}: {exc}"})
        finally:
            PDF_JOBS.release()
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Disposition", f'attachment; filename="{name}"')
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    if not TOKEN:
        raise SystemExit("Set RUNNER_TOKEN before starting seo-runner.")
    print(f"seo-runner listening on :{PORT} (claude-seo {claude_seo_version()})", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
