# While Reason Sleeps

The public site at **https://whilereasonsleeps.com**: tracking the rise of AI, from frontier capability records to verified real-world incidents.

It is a plain static site. There is no build step, no cookies, no tracking, and no requests to other servers: fonts, scripts and data are all served from this repository.

## What's here

| Path | What it is |
| --- | --- |
| `index.html` | The page |
| `assets/` | Styles, the page script, its small runtime, d3 v7, and the fonts (Inter and Source Serif 4, both under the SIL Open Font Licence) |
| `data/` | One JSON file per dataset: `incidents`, `wire`, `voices`, `models`, `capability`, `metrics`, `adoption`, `incident_rates`, `measures` |
| `scripts/check_data.py` | Checks every data file before an update is published |
| `CNAME` | Tells GitHub Pages the site's domain |
| `404.html`, `favicon.svg`, `robots.txt`, `sitemap.xml`, `.nojekyll` | The usual site files |

## Going live on GitHub Pages

1. **Create the repository.** On GitHub, make a new repository called `whilereasonsleeps` and set it to **Public**. Pages on a private repository needs a paid plan.
2. **Add the files.** Put the *contents* of this folder at the top level of the repository, not inside a subfolder.
3. **Turn on Pages.** In the repository, go to **Settings → Pages**. Under *Build and deployment*, choose **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
4. **Claim the domain.** On the same page, type `whilereasonsleeps.com` under *Custom domain* and **Save**. Do this before changing DNS, so no one else can point the domain at their own site. For extra protection, also verify the domain under your GitHub account's **Settings → Pages → Add a domain**, which gives you a TXT record to add.
5. **Point the domain at GitHub.** At the registrar where you bought the domain, open its DNS settings, delete any parking or default records for `@` and `www`, and add:

   | Type | Name | Value |
   | --- | --- | --- |
   | A | `@` | `185.199.108.153` |
   | A | `@` | `185.199.109.153` |
   | A | `@` | `185.199.110.153` |
   | A | `@` | `185.199.111.153` |
   | AAAA | `@` | `2606:50c0:8000::153` |
   | AAAA | `@` | `2606:50c0:8001::153` |
   | AAAA | `@` | `2606:50c0:8002::153` |
   | AAAA | `@` | `2606:50c0:8003::153` |
   | CNAME | `www` | `nicholasduncan81.github.io` |

6. **Turn on HTTPS.** DNS can take up to 24 hours to spread, though it is usually much quicker. Once **Settings → Pages** shows the DNS check as successful, tick **Enforce HTTPS**.

## Keeping the data current

A GitHub Actions workflow (`.github/workflows/update-feeds.yml`) refreshes the three **While you were asleep** panels (Capability, Consequence, Incident) every hour from 7am to 11pm UK time.

Each run:

1. `scripts/update_feeds.py` asks Claude, with live web search, whether anything newer meets each panel's test.
2. A new item replaces the old one only if it passes the script's checks: all fields present, a real status, a date that is not older than the current item, no duplicate of another panel, a link that was in the search results and loads, and lengths within limits. Otherwise the old item stays with its own date.
3. `scripts/check_data.py` checks every data file.
4. The data is committed and GitHub Pages republishes, usually within two minutes. Open pages pick up new data within ten minutes.

"Last checked" moves only when all three checks completed, so a broken run shows as a stale feed on the site.

**One-time setup**

1. Create an API key at https://console.anthropic.com (this is billed separately from a Claude subscription, so set a monthly spend limit there).
2. In the repository: **Settings → Secrets and variables → Actions → New repository secret**. Name `ANTHROPIC_API_KEY`, value the key.
3. **Settings → Actions → General → Workflow permissions**: choose **Read and write permissions**, then Save.
4. **Actions** tab → **Update feeds** → **Run workflow** to test it by hand.

To change how often it runs, edit the `cron` line in the workflow file. Each run makes three searches, so cost scales with how often it runs.

Not covered by this workflow: `wire.json`, `incidents.json`, `voices.json`, `models.json` and the capability tiles. Those stay as they are until a separate update is added.

## Previewing on your own computer

Opening `index.html` straight from disk shows an empty page, because browsers block a page from reading files off your disk. Instead, in this folder run:

```
python3 -m http.server 8000
```

and open http://localhost:8000.
