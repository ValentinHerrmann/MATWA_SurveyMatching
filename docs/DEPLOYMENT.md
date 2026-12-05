# Deployment on a VPS

How a deploy works:

```
push to main (CI green) ┐
GitHub release vX.Y.Z  ─┴─> GitHub Actions: build image, smoke test, push to ghcr.io
                                         └─ SSH (locked-down key) ─> VPS: /opt/matwa/deploy.sh deploy X.Y.Z
                                                                          ├─ docker compose pull + up -d
                                                                          └─ wait until /api/health reports X.Y.Z
Browser ─> Cloudflare (proxy, TLS) ─> Caddy on the VPS (:443) ─> container on 127.0.0.1:3000
```

Every push to `main` is deployed as soon as the CI workflow has passed on that commit. Such a deploy
gets the version `<package.json version>-main.<CI run number>.<short sha>` (e.g. `1.0.0-main.57.e5bafb8`)
and the workflow creates the tag `v1.0.0-main.57.e5bafb8` for it, so it can be redeployed later.
If several pushes arrive while a deploy runs, only the newest one is deployed next. Publishing a
GitHub release (`v1.1.0`) still deploys a named version.

The VPS never compiles anything. Each deploy is a pinned, smoke-tested image. The SSH key stored in
GitHub can only run `deploy <version>` or `status`: no shell, no port forwarding.

The setup below is done once and takes about 30 minutes. In all commands, replace
`survey.example.org` with your domain and `vps.example.org` with your server.

---

## 1. Cloudflare

1. **DNS:** create an `A` (and/or `AAAA`) record `survey.example.org` → your VPS IP, **proxied**
   (orange cloud).
2. **SSL/TLS → Overview:** set the encryption mode to **Full (strict)**.
3. **SSL/TLS → Origin Server → Create Certificate:**
   - Use the defaults (RSA, 15 years, hostname `survey.example.org`).
   - Save the certificate as `origin.pem` and the private key as `origin-key.pem`. You need them in
     step 4.
4. **Optional but recommended, Turnstile → Add widget:**
   - domain: `survey.example.org`;
   - mode: Managed.
   - Note the **site key** and the **secret key** for step 3.

## 2. VPS: packages and deploy user

On the VPS, as root (Debian/Ubuntu shown):

```bash
apt-get update && apt-get install -y ca-certificates curl
```

Install Docker Engine and the compose plugin (official convenience script; or follow docs.docker.com):

```bash
curl -fsSL https://get.docker.com | sh
```

Install Caddy: follow https://caddyserver.com/docs/install#debian-ubuntu-raspbian.

Create a dedicated deploy user and the app directory:

```bash
useradd -m -s /bin/bash matwa-deploy
```

```bash
usermod -aG docker matwa-deploy
```

```bash
install -d -o matwa-deploy -g matwa-deploy -m 750 /opt/matwa
```

The container runs as uid 1000, so the data directory belongs to that uid:

```bash
install -d -o 1000 -g 1000 -m 750 /opt/matwa/data
```

> Membership in the `docker` group is effectively root on that machine. The forced command in
> step 5 is what limits the GitHub key to deploys.

## 3. VPS: app configuration

```bash
sudo -iu matwa-deploy
```

```bash
cd /opt/matwa && curl -fsSLO https://raw.githubusercontent.com/ValentinHerrmann/MATWA_UI/main/deploy/deploy.sh && chmod 750 deploy.sh
```

```bash
curl -fsSL https://raw.githubusercontent.com/ValentinHerrmann/MATWA_UI/main/.env.example -o .env && chmod 600 .env
```

Edit `/opt/matwa/.env` and set at least:

| Variable | Value |
|---|---|
| `PUBLIC_ORIGIN` | `https://survey.example.org` |
| `CREATION_KEY` | a long random secret, e.g. from `openssl rand -base64 24`. Give it to everyone allowed to create surveys. **Or**, to let anyone create surveys without a key: leave it empty (`CREATION_KEY=`) and set `ALLOW_OPEN_CREATION=true`; then Turnstile is strongly recommended |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | the keys from step 1, or leave both empty |
| `DEMO_SURVEY` | `true` (default) offers the read-only demo survey at `/demo`; `false` removes it |

Leave `APP_VERSION` as it is; `deploy.sh` manages it.

## 4. VPS: Caddy

As root:

```bash
install -m 640 -o root -g caddy origin.pem origin-key.pem /etc/caddy/
```

```bash
curl -fsSL https://raw.githubusercontent.com/ValentinHerrmann/MATWA_UI/main/Caddyfile.example -o /etc/caddy/Caddyfile
```

Edit `/etc/caddy/Caddyfile`:
- replace `survey.example.org` with your domain;
- uncomment the line `tls /etc/caddy/origin.pem /etc/caddy/origin-key.pem`.

Then validate and reload:

```bash
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

Optional hardening: allow ports 80/443 only from Cloudflare's IP ranges
(https://www.cloudflare.com/ips/), e.g. with `ufw`, and keep SSH open for yourself and GitHub.

## 5. Deploy key (GitHub → VPS)

On **your computer**, generate a key pair used only for deploys:

```bash
ssh-keygen -t ed25519 -N '' -C github-deploy-matwa -f matwa-deploy
```

On the **VPS**, as `matwa-deploy`, authorize the public key **with a forced command**. Paste the
content of `matwa-deploy.pub` where indicated:

```bash
install -d -m 700 ~/.ssh && echo 'command="/opt/matwa/deploy.sh",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty PASTE_PUBLIC_KEY_HERE' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
```

Back on your computer, test the key (it should print `configured:` and `health: unreachable`; a
shell must **not** open):

```bash
ssh -i matwa-deploy matwa-deploy@vps.example.org status
```

Record the server's host key for GitHub:

```bash
ssh-keyscan -t ed25519 vps.example.org
```

## 6. GitHub settings

In the repository: **Settings → Environments → New environment** `production`.
- Optional: add yourself under **Required reviewers** if every deploy should wait for your approval.
- Add these **environment secrets**:

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | `vps.example.org` (or the IP) |
| `DEPLOY_USER` | `matwa-deploy` |
| `DEPLOY_SSH_KEY` | full content of the private key file `matwa-deploy` (including the BEGIN/END lines) |
| `DEPLOY_KNOWN_HOSTS` | the output line(s) of `ssh-keyscan` above |
| `DEPLOY_PORT` | only if SSH is not on port 22 |

After that, delete the private key file from your computer, or keep it in a password manager.

## 7. First deploy

1. Merge the pull request into `main` (or push to `main`). After the **CI** workflow has passed,
   the **Release** workflow starts by itself.
   - Alternatively publish a release: **Releases → Draft a new release**, tag `v1.0.0`
     ("Create new tag on publish"), target `main`, **Publish release**.
2. Open **Actions → Release**. Job `image` builds, smoke-tests and pushes
   `ghcr.io/valentinherrmann/matwa_surveymatching:<version>`; job `deploy` then runs `deploy.sh` over SSH.
3. **Only the first time:** the new package is private by default. Open the repository → **Packages** →
   `matwa_surveymatching` → **Package settings** → **Change visibility → Public**. Then click
   **Re-run failed jobs** if the deploy job failed on `docker compose pull`.
   - Alternative if you want a private package: on the VPS, as `matwa-deploy`, run
     `docker login ghcr.io` with a GitHub token that has only `read:packages`.
4. Check that it works:
   - `https://survey.example.org/api/health` shows the deployed version (e.g. `"version":"1.0.0-main.1.e5bafb8"`);
   - you can create a survey at `https://survey.example.org/new` (with your `CREATION_KEY`, if you set one).

## Day-to-day operations

| Task | How |
|---|---|
| **Deploy a new version** | Push or merge to `main`; it is deployed once CI passes. Or publish a release (`v1.1.0`, …) for a named version. Database migrations run automatically after a verified backup. |
| **Pause automatic deploys** | Actions → Release → **⋯ → Disable workflow** (re-enable later). Or require a reviewer on the `production` environment (Settings → Environments) to approve each deploy. |
| **Status** | `ssh -i matwa-deploy matwa-deploy@vps.example.org status` |
| **Redeploy or roll back (no migrations in between)** | Actions → Release → **Run workflow** → a version from the `v…` tags, e.g. `1.0.0-main.57.e5bafb8` or `1.0.0` |
| **Roll back across a migration** | Restore the pre-migration backup first; see [MIGRATIONS.md](MIGRATIONS.md#restoring-a-backup-rollback). The old version refuses to start on a newer database, so nothing breaks silently. |
| **Logs** | On the VPS: `cd /opt/matwa && docker compose logs -f app` |
| **Lost admin link/PIN** | Cannot be recovered. Survey data is encrypted with keys that only the admin link holds, so the operator can neither restore access nor read the survey. The survey is deleted on its expiry date. |
| **Delete plaintext backups now** | After upgrading to encryption at rest: `docker compose exec app node dist/cli.js purge-plaintext-backups` (otherwise automatic after `PLAINTEXT_BACKUP_GRACE_DAYS`) |
| **Manual backup** | `docker compose exec app node dist/cli.js backup` (daily snapshots happen automatically) |
| **Off-site backups** | Copy `/opt/matwa/data` (database, uploads, `secret`) off the server regularly, e.g. with restic. Since the upgrade to encryption at rest, these copies hold only ciphertext. Delete copies made before it by hand. |
| **Update deploy.sh** | Download it again from `main` into `/opt/matwa`, as in step 3. |

## Troubleshooting

### `docker push` fails with `denied`

GitHub refused to let the workflow write the package. The build and smoke test passed, and nothing
was deployed. Fix it with option A, B or C, then open the failed run and click **Re-run failed jobs**
(or push to `main` again).

**A. The package already exists but is not linked to this repository** (the usual cause, e.g. after an
earlier push from your computer or from a deleted repository):

1. Open <https://github.com/ValentinHerrmann?tab=packages> and select `matwa_surveymatching`.
2. **Package settings → Manage Actions access → Add repository** → `MATWA_UI`,
   role **Write**.
3. If you don't need the old images, you can instead **Delete this package** (bottom of the same
   page). The workflow then creates it again, linked to the repository.

**B. Workflow permissions are restricted:** repository **Settings → Actions → General → Workflow
permissions**. "Read repository contents and packages permissions" is fine, because the workflow asks
for `packages: write` itself, but check that no organization or enterprise policy blocks it.

**C. Use a personal token instead** of the workflow token:

1. Create a classic token at **GitHub → Settings → Developer settings → Personal access tokens
   (classic)** with only the `write:packages` scope.
2. Add it as the repository secret `GHCR_TOKEN` (**Settings → Secrets and variables → Actions**).
   The workflow uses it automatically when it is set.

## Why not "git pull + build over SSH"?

- **Build load:** building runs Vite and compiles a native SQLite module. That is slow on a small
  VPS and needs about 1 GB of RAM.
- **Reproducible rollbacks:** a rollback only works reliably if the exact image of the old version
  still exists.
- **Tested artifact:** here the image is smoke-tested in CI before it reaches the server, and the
  server only needs Docker plus one script. The GitHub key can do nothing but deploy.
