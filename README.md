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

Requirements: a VPS with Docker and Docker Compose, and Caddy installed on the host. The domain is
proxied by Cloudflare.

1. Clone the repository and create the configuration:

   ```bash
   git clone https://github.com/ValentinHerrmann/MATWA_SurveyMatching.git && cd MATWA_SurveyMatching
   ```

   ```bash
   cp .env.example .env
   ```

   Edit `.env`:
   - **at least:** `PUBLIC_ORIGIN` and `CREATION_KEY` (`openssl rand -base64 24`);
   - **recommended:** `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET`.

2. Create the data directory. The container runs as uid 1000.

   ```bash
   mkdir -p data && sudo chown 1000:1000 data
   ```

3. Build and start:

   ```bash
   docker compose up -d --build
   ```

   The app listens on `127.0.0.1:3000` only. Check it with
   `curl -s localhost:3000/api/health`.

4. Configure Caddy: copy `Caddyfile.example` to `/etc/caddy/Caddyfile`, adjust the domain, and
   `systemctl reload caddy`. Caddy trusts `CF-Connecting-IP` only from Cloudflare's IP ranges and
   passes the client IP to the app as `X-Client-IP`. The rate limits depend on this.
   - Optionally, firewall ports 80/443 to Cloudflare's IP ranges.
   - In Cloudflare, set SSL/TLS to **Full (strict)**.

5. Create a survey at `https://<your-domain>/new` using the creation key.

### Upgrading

```bash
git pull
```

Set `APP_VERSION` in `.env` to the new version, then:

```bash
docker compose up -d --build
```

On startup, the server backs up the database to `data/backups/pre-vX-to-vY-*.db`, verifies the
backup, and applies pending migrations in a single transaction. If anything fails, nothing is
changed and the container exits; check `docker compose logs app`. For the rollback procedure, see
[docs/MIGRATIONS.md](docs/MIGRATIONS.md#restoring-a-backup-rollback).

### Backups

- `data/` contains everything:
  - `app.db`: the SQLite database (WAL mode);
  - `files/`: uploads;
  - `secret`: the key used to hash IP addresses;
  - `backups/`.
- A consistent daily snapshot is written to `data/backups/daily-YYYY-MM-DD.db`. Setting
  `DAILY_BACKUP_KEEP` controls how many are kept.
- An on-demand snapshot:

  ```bash
  docker compose exec app node dist/cli.js backup
  ```

- **Copy `data/` off the server regularly**, e.g. with restic or rsync. Backups stored on the same
  disk do not protect against losing that disk.

### Operator commands

```bash
docker compose exec app node dist/cli.js migrate --status
```

```bash
docker compose exec app node dist/cli.js migrate --dry-run
```

Use this when a lecturer lost the admin link or PIN; it prints new credentials:

```bash
docker compose exec app node dist/cli.js reset-admin <slug>
```

The `<slug>` is the part after `/s/` or `/a/` in a survey's URLs.

## Security and privacy notes

- **Admin token:** it travels in the URL **fragment** (`#t=…`), so it is never sent in requests or
  logged. The page removes it from the address bar right after reading it.
- **PIN:** hashed with scrypt. Five wrong PINs lock the admin login for 15 minutes.
- **Sessions:** `__Host-` cookies (Secure, HttpOnly, SameSite=Strict), scoped per survey. Changing
  the access code or rotating credentials ends existing sessions.
- **CSRF:** all mutating requests must carry `Origin: PUBLIC_ORIGIN`.
- **Content Security Policy:** strict, with no inline scripts except the hashed bootstrap.
- **Markdown:** sanitized with DOMPurify.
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
