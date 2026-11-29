# Spotter Operations Guide

## Runtime model

Spotter runs one Node.js process. Express serves the compiled PWA and `/api/*`,
while SQLite stores canonical data at `/data/spotter.sqlite` and uploaded
exercise images live at `/data/media`. The image runs as the non-root `node`
user and exposes
port `3000`.

The initial application has no built-in authentication. Run it on a trusted
network or place an authenticating TLS reverse proxy in front of it.

### Expired proxy sessions

When Cloudflare Access expires, Spotter saves queued workout changes locally
before sending the browser through login. Its login navigation bypasses the
cached PWA shell so it reaches the proxy. After signing in, the same browser
resumes syncing pending changes automatically. Active and finished offline
workouts and pending cancellations remain on the device until acknowledged;
an interrupted acknowledgement is safe to retry without duplication.

If authentication still fails after returning, Spotter shows **Sign in** and
continues saving workouts on the device instead of repeatedly redirecting.
Reconnect before using that action. Ordinary connectivity failures do not
trigger login. Keep browser site data throughout recovery: the server does not
yet have unsynchronized changes. A failed local save blocks automatic login
navigation; retry saving the change before leaving the app. Catalogue and
template drafts are online-only and are not restored after login navigation.

The recovery behavior requires the updated application and service worker;
accept the PWA update while online. Proxy configurations must preserve the
`X-Requested-With` request header and return `401` for expired API sessions.
See [Cloudflare's AJAX session guidance](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/#ajax).

## Start with Docker Compose

```bash
docker compose up --build -d
curl --fail http://localhost:3000/api/health
```

The Compose file bind-mounts `./data` next to `compose.yaml` at `/data` in the
container. The directory contains the SQLite database and uploaded media, so
it remains on the host when the container is replaced. Ensure the directory is
writable by the container's UID/GID `1000`.

## Reset development data

Development data can be cleared by stopping the container and removing the
host `./data` directory before starting a fresh container:

```bash
docker compose down
rm -rf ./data
docker compose up --build -d
```

This permanently deletes the server database and uploaded media. It does not
clear IndexedDB or other site data stored in a browser profile.

## Environment variables

| Variable        | Default                | Purpose                                  |
| --------------- | ---------------------- | ---------------------------------------- |
| `PORT`          | `3000`                 | HTTP listen port inside the container    |
| `DATABASE_PATH` | `/data/spotter.sqlite` | Canonical SQLite file                    |
| `MEDIA_PATH`    | `/data/media`          | Uploaded GIF/PNG/JPEG exercise images    |
| `APP_VERSION`   | `1.5.1`                | Version exposed by `/api/version`        |
| `GIT_COMMIT`    | `unknown`              | Build revision exposed by `/api/version` |
| `WEB_DIST_PATH` | bundled client         | Optional compiled-client override        |

## Backup

SQLite uses WAL mode. Do not copy only `spotter.sqlite` while the application is
actively writing. For a simple consistent backup, stop the container, archive
the host `./data` directory, then restart it:

```bash
docker compose stop spotter
mkdir -p backups
tar czf "./backups/spotter-$(date +%Y%m%d-%H%M%S).tgz" -C ./data .
docker compose start spotter
```

## Restore

Stop Spotter, restore all files from one backup into `./data`, make them
writable by UID/GID `1000`, and start the container. Check `/api/health` and
the workout history before discarding the previous copy.

## Upgrade

Upgrading from `1.2.0` to `1.5.1` adds no database or browser-store migration.
Keep `/data` and browser site data; exercise records, templates, workout history,
and pending synchronization are unchanged. Reopen the PWA online for the new UI.

The `1.2.0` release automatically removes secondary muscle assignments
on startup. SQLite migration two keeps primary links and drops the muscle-role
column; the updated PWA removes secondary links from its IndexedDB cache.
Existing workouts, templates, and pending synchronization are preserved. Back
up `/data` before upgrading: removed secondary links require a backup to
recover. Keep browser site data and reopen the PWA to apply its cache upgrade.
The API retains `role: 'primary'` on the wire for 1.x clients and ignores older
clients' secondary assignments. Do not run `1.1.0` against the migrated database;
restore a pre-upgrade backup to roll back. A server backup does not include
unsynchronized device-local workouts.

The one-time pre-user schema reset replaces the migration history used by
`0.1.0` and `0.2.0`. Those database files cannot be opened by this baseline.
Stop the old server and remove `spotter.sqlite`, `spotter.sqlite-wal`, and
`spotter.sqlite-shm` before first startup on the new baseline. Remove media
files linked only to the old database, and clear the browser's site data
(including IndexedDB and service-worker caches) so old offline operations do
not repopulate the empty server. This reset discards all old workout,
catalogue, template, and settings data.

For later releases built on the new baseline:

1. Create a consistent backup.
2. Pull or build the intended image tag.
3. Replace the container while retaining the same host `./data` directory.
4. Wait for `/api/health`; ordered migrations run before the server listens.
5. Verify `/api/version`, catalogue data, and workout history.

Upgrading from `1.0.0` to `1.1.0` uses this normal path. Keep the mounted
`/data` directory and browser site data; this release does not reset either
database.

Do not downgrade across a database migration unless release notes explicitly
state that the older image understands the newer schema.

## Known limitations

If local workout storage cannot open, use **Retry opening local data**. If a
workout write fails, keep the app open and use **Retry saving workout**; failed
finishes can be retried from Today. Login and application updates wait for local
saves, and leaving with pending or failed changes can trigger a browser prompt.
Do not clear site data to resolve these messages. Theme/unit storage is optional
and falls back to the current in-memory preference if browser storage is denied.

API requests time out after 30 seconds. Workout synchronization retains its
operation IDs and retries transient failures; invalid acknowledgements retain
all pending changes. Permanent invalid workout constraints are reported for
attention rather than retried as server outages. Confirmed history values are
cached for offline viewing, including history first loaded from another device.
Simultaneous editing of the same workout in multiple tabs remains unsupported;
starting a second active workout in another tab is prevented.

- One active workout is supported per device.
- Simultaneous editing of the same workout on multiple devices is unsupported.
- Completed workout history can be edited online for set counts and values;
  interval cardio uses prep, work, rest, rounds, and total work time instead of
  sets. Exercise entries and order remain fixed. Pending workout changes must
  sync before editing, and completed-history edits are unavailable offline.
- There is no built-in account, authentication, export, or retention policy.
- Catalogue and template changes require connectivity.
- Finished template days are tracked on the device for the current ISO week
  and reset at local Monday midnight. Cancelling a workout queues a delete
  operation so a synchronized in-progress snapshot is removed after reconnect.
