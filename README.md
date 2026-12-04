# MATWA Survey Matching

A self-hosted survey for **student–project allocation**. The workflow:

1. A lecturer creates a survey with projects, capacities and files (PDF and Markdown are shown
   inline).
2. Students rank the projects in a drag-and-drop UI, protected by an access code.
3. The lecturer runs the matching algorithms of [MATWA](https://matwa.optimalmatching.com) directly
   from the browser, compares the results, adjusts them if needed, and publishes the allocation
   together with attached files.

No more hand-converting priorities into MATWA's number format.

- **Lightweight server:** one container with Node and SQLite. The matching itself happens between
  the creator's browser and MATWA; the server does no heavy work.
- **No accounts:** each survey gets a secret **admin link + PIN**, shown once at creation.
- **Protected surveys:**
  - Students need the **access code** to see and fill in a survey.
  - Each name can submit **once**; names are compared case- and whitespace-insensitively.
  - Results are **private**, **public**, or protected by a **separate code**.
- **Protected survey creation:**
  - a creation key (`CREATION_KEY`);
  - optional Cloudflare Turnstile;
  - rate limits and quotas.
- **Languages:** German and English, switchable.
- **Expiry:** each survey sets its own expiry date (max. 1 year). After that, the survey and its
  files are deleted automatically.
- **Safe upgrades:** schema migrations run automatically, behind a verified backup, in a single
  transaction. See [docs/MIGRATIONS.md](docs/MIGRATIONS.md).

## Importing projects

Projects can be edited one by one in the web UI, or imported in bulk. Use **"Import from ZIP / file"**
on the *New survey* page or in the dashboard's *Projects* tab. The file is read **in the browser**.
You can review everything in a preview (titles, places, which files to include) before anything is
created. Projects and attachments then go through the normal API, so all limits and file checks apply.

| Input | Result |
|---|---|
| **Moodle** folder download (ZIP with one subfolder per project) | One project per subfolder. All files in the subfolder, at any depth, become attachments. A `description.md` (or `README.md`) in the subfolder becomes the description. Files at the top level are attached to the whole survey. A single wrapper folder is unwrapped and its name suggests the survey title. |
| **Artemis** export (ZIP with plain files) | One project per file. The title is derived from the file name: the shared prefix and the trailing submission id are removed, so `Abgabe_Lastenheft-nilssamuel-12153513.pdf` becomes `nilssamuel`. |
| `survey.json` | Survey settings and projects. Can be uploaded alone or placed at the root of a ZIP; its `files` entries are paths inside the ZIP, and a folder path attaches every file below it. |
| `options.csv` | Columns `title;description;capacity;files`. `,` also works as the separator, `files` are separated by `\|`, and German headers work too. Can be uploaded alone or placed at the root of a ZIP. |

For ZIPs without a config file, the dialog shows the detected layout (one project per folder or
one project per file) and lets you switch it. CSV files may be UTF-8 or Windows-1252 (Excel's
default in German locales). Templates for both config files can be downloaded in the import dialog. Access and results codes
are never imported; they are always generated.

```json
{
  "version": 1,
  "survey": { "title": "Seminar topics", "minRank": 1, "maxRank": 3, "closesAt": "2027-01-31T23:59",
              "expiryDate": "2027-06-30", "timezone": "Europe/Berlin", "resultsMode": "code" },
  "defaults": { "capacity": 2, "visibility": "both" },
  "options": [
    { "title": "Topic A", "descriptionMd": "Short **Markdown**.", "capacity": 3, "files": ["Topic A/brief.pdf"] },
    { "title": "Topic B", "files": ["Topic B/"] }
  ],
  "surveyFiles": [{ "path": "overview.pdf", "visibility": "survey_page" }]
}
```

## How the matching works

The app encodes all submissions as an SPA (Student-Project Allocation) instance:

- one lecturer whose capacity is the sum of all project capacities;
- every project supervised by that lecturer;
- unranked projects treated as unacceptable.

Students and projects are sent to MATWA **as numbers only**, so names and titles never leave the
server. Student numbers are a seeded random permutation, which acts as a fair lottery wherever an
algorithm has to break ties. The lecturer ranks students in that lottery order. MATWA's *Stable*
algorithms reject a bracketed tie, and the *1-sided* algorithms ignore lecturer preferences anyway.

In the **Matching** tab:

1. **Build instance.** You can also copy or download it, together with a legend of the numbers.
2. **Check instance.** Pick the algorithms to run, e.g. Greedy, Generous, Cost-optimal, Stable. Each
   run is saved as an allocation, and the rank profiles are compared side by side.
3. **Adjust** an allocation by hand if needed. This creates a new allocation; the original is kept.
4. **Publish.** Close the survey first. The results page shows a frozen snapshot; later edits only
   appear after you publish again.

> The MATWA web service (`matws.optimalmatching.com`) is not an officially documented public API,
> and it occasionally returns 502 errors. The app retries automatically. If MATWA is unreachable,
> use **Copy for MATWA** and run the instance on matwa.optimalmatching.com yourself, then paste the
> "Matching" output via **Paste result manually**.

## Deployment (Cloudflare → Caddy → Docker)

Every **push to `main`** is deployed automatically once CI passes on that commit (version
`1.0.0-main.<run>.<sha>`, tagged as `v…`). Publishing a **GitHub release** (`v1.2.0`) deploys a named
version the same way. The release workflow:

1. builds the Docker image;
2. smoke-tests it;
3. pushes it to `ghcr.io/valentinherrmann/matwa_surveymatching`;
4. deploys it to the VPS over SSH.

The SSH key used for the deploy is locked to a single command, so it can do nothing else. On the
VPS, `deploy/deploy.sh` pulls the pinned version, restarts the container, and waits until
`/api/health` reports the new version. Database migrations run automatically at startup, after a
verified backup.

**→ Step-by-step setup (Cloudflare, VPS, Caddy, deploy key, GitHub secrets, first deploy):
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**

The guide also covers day-to-day operations: status, rollback, logs, lost admin credentials, and
backups. Copy `/opt/matwa/data` off the server regularly. A daily snapshot is written to
`data/backups/`, but it lives on the same disk.

To build and run the image locally instead of pulling it:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Before running it, create `.env` from `.env.example` and the `data/` directory owned by uid 1000.

## Security and privacy notes

- **Admin token:** it travels in the URL **fragment** (`#t=…`), so it is never sent in requests or
  logged. The page removes it from the address bar right after reading it.
- **PIN:** hashed with scrypt. Five wrong PINs lock the admin login for 15 minutes.
- **Sessions:** `__Host-` cookies (Secure, HttpOnly, SameSite=Strict), scoped per survey. Changing
  the access code or rotating credentials ends existing sessions.
- **CSRF:** all mutating requests must carry `Origin: PUBLIC_ORIGIN`.
- **Content Security Policy:** strict, with no inline scripts except the hashed bootstrap.
- **Markdown:** sanitized with DOMPurify. Images may come from any `https:` host (CSP `img-src`); each
  viewer's browser then contacts that host (no referrer is sent).
- **Uploaded files:** only real PDFs are displayed inline. Every other file is a sandboxed download,
  and Markdown is fetched as text and sanitized.
- **IP addresses:** stored only as an HMAC (used for quotas).
- **Data sent to MATWA:** only numeric instances; no names or titles.

## Development

Requirements: Node 22 and pnpm 10.

```bash
pnpm install
```

```bash
pnpm dev
```

`pnpm dev` starts the API on :3000 and Vite on :5173 (proxying `/api`). For local development, export these variables first:

```bash
export DATA_DIR=$PWD/data PUBLIC_ORIGIN=http://localhost:5173 CREATION_KEY=dev-creation-key COOKIE_SECURE=false
```

| Command | Purpose |
|---|---|
| `pnpm check` | lint + typecheck + unit/integration tests + build |
| `pnpm test` | all unit and API tests, including the migration suite |
| `pnpm test:e2e` | Playwright end-to-end tests against the production build (run `pnpm build` first) |
| `E2E_MATWS=1 pnpm test:e2e` | additionally runs the matching against the live MATWA service from the browser |
| `pnpm test:matws` | contract test: every MATWA algorithm on generated instances (needs network) |
| `pnpm db:fixture` | generate the migration test fixture for a new schema version |

Layout:

- `packages/shared`: MATWA instance builder and parser, zod schemas, name normalization.
- `server`: Hono API, SQLite, migrations, jobs.
- `web`: SvelteKit SPA.
- `e2e`: Playwright tests.
