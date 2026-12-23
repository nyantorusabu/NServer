# Ne:Server public relay

The Pages client uses https://ne-api.nyaitter.jp for public relay reads. The isolated service runs only the Scratch relay and Scratch discovery. It provides no account, ranking, publication or private storage endpoints. For this deployment, an all-source query returns Scratch results. Explicit Hub-only requests return 503 while Hub is unconfigured.

Install Node 24 as /opt/ne-relay/node and the repository's src, catalog and web directories under /opt/ne-relay/app. Install the release project as /opt/ne-relay/original.json only after comparison with ORIGINAL_SHA256 in src/scratch-relay.mjs. Keep the application files root-owned and read-only to the service. The directory /var/lib/ne-relay is managed by systemd for the public search index. Never point the relay at the private catalog database.

Use the two supplied systemd units. The dedicated Cloudflare connector reads the tunnel credential from /etc/ne-relay/tunnel-token via LoadCredential. Keep that file root-only and outside Git. Its only hostname maps to http://127.0.0.1:7041 with an HTTP 404 catch-all. The SSH connector is independent.

Run node --test test/legacy-relay-origin.test.mjs before deployment. Verify the title audio and /api/relay/maps/recent?source=all&limit=1 locally and publicly with Origin https://013.nyaitter.jp. Check that account and write routes stay inaccessible. To pause public traffic, stop ne-relay-tunnel.service. Do not modify the SSH tunnel or delete the index during rollback.

## chartDigest rollout

`/api/relay/maps` difficulties carry `chartDigest` (16 lowercase hex) once the stored Scratch index has been re-analyzed with this change. The index reuses a previous analysis only when its `digestVersion` matches `CHART_DIGEST_VERSION` in `src/scratch-relay.mjs`, so after deployment the next hourly refreshes re-analyze the studio (at most 64 projects per refresh; the studio is about 120 projects, so roughly two refreshes) without deleting the index or dropping the old rows — rows without a digest simply stay unmerged in the client until re-analyzed. Verify live with `curl 'https://ne-api.nyaitter.jp/api/relay/maps?q=...'` and confirm every parsed-map difficulty carries a 16-hex `chartDigest`; the Pages client then merges duplicate rows. Hub (`ne`) rows gain the field when their discovery metadata is next backfilled; the relay deployment serves Scratch only, so no Hub action is needed for this rollout.
