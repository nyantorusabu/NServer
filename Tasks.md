# Ne:Server Tasks

## 2026-12-22 JST の dev 復元

通常のNyaitterログイン、検索、リレー、投稿、採点と17項目の設定互換を統合。クラウド設定には別途、保存権限の確認が必要。ローカル37件成功、実サービス接続は未確認。 現在の起点と再現方法は [HANDOFF.md](HANDOFF.md) を参照。以下には統合前の履歴も含む。

- [x] Build isolated standalone integration from exact catalog 7c300947 + NODENOTE 1115562 and score 7216f593 (+ exact same-origin ranked-play route 82a7ee5). One Map hash implementation; metadata version and exact archive/audio/replay stay separate.
- [x] Wire one authoritative index, app-scoped NUS binary dependency, approved audio injection, publisher/distribution and trusted session gates. No mock or old score handler on server boot. Explicit exact-version registration/recovery maintenance only, no public administration bypass.
- [ ] Verify live authorized provider readiness, NUS app binary quota/readback/invalidation, official OAuth start/return, proxy routing/security headers, approved public audio egress isolation, reverse-proxy timeouts, locked database backup/restore, resource/load/retention and real proof with auth before any public rollout.
- [ ] GitHub main/source publication vs deployment: not a release; no Site, DNS, credentials, permissions, production service or assets changed by this candidate.
- [x] No-Worker split transport, separate API and app origin configuration (same-origin default); credentialed CORS on exact paths/methods with content-type only and no wildcard/reflection. Synthetic loopback preflight, scope and no-store tests passed.
- [x] 実NyaitterAuth 12e88124 scope/PKCE/承認時code alias、userinfoのapp ID・凍結/処理中を照合し、Ne:Serverの実アプリOAuth bindingとAPI host cookieを隔離実装。合成HTTP検証のみ。
- [ ] Verify the registered Nyaitter app, secure credential storage and the common storage provider on the real services. Validate app consent, trusted operator grants, scope loss and logout in an actual browser only with explicit owner-operated login. No scope expansion, production permission or DNS changes from this tree.

### EA02 | Game settings sync: isolated restored candidate
- Game route: GET/PUT /api/hub/settings, scoped NUS contents only; no scores, files, tokens or preferences from other apps. Fail closed if provider cannot prove stable subject and app-scoped storage grant. CAS conflict requires fresh GET; do not auto-overwrite.
- Reconstructed against public 6b77027. Source, local SQLite, fixed game Origin, same-account concurrency, cut-off grant and NUS quota/cleanup/recovery checks are not evidence that the real production registration or app-owned storage bridge is deployed.
- Runtime recovery: stop writers first. Only then run NSERVER_WRITERS_STOPPED=yes npm run maintenance -- recover-settings. Repeat after storage outages until remaining is zero; never select storage objects by user input.
- Blocked/open for production: release with the game and stable scoped OAuth/NUS provider on the same audited revision; test the game, actual sign-in, replacement, logout, race, read-after-restart and restore. Independent EA review remains open.

## Recovered EA integration
- [ ] Account and cloud settings, typed Scratch relay, Map discovery, isolated Lane/Note, and NDNT release bridge share a single local working candidate. Do not close EA until real credentials, storage access, authorized media, source parity and actual public endpoints all pass review.
- [ ] NDNT locally demonstrates exact playable versions, consent and rights boundary, separate review, owned metadata, withdrawal and no cache bypass. Actual media authorization/availability, designated downloader policy, full NODENOTE format compatibility, and deployment remain separate gates.

## Publication and public result, local release candidate
- [ ] EA04: Editor exports and submits the same native archive through the shared Ne:Hub publication client. Explicit rights, actual signed-in account bound at confirmation/server, non-exportable audio disables submission, and pending is not public. Hub supports exact version, upload for Map/Pack/Plugin, and an independent role-checked review queue. This is not an assertion that the production NUS read/write grants or public review provider are in place.
- [ ] EA06/12: Browser's result center is the only share point and submits an actual input replay. Source is selected by exact released work/version/ordinal and resolved by independent live permission plus chart/audio/archive fingerprints. Two works with identical bytes keep provenance, but don't split a difficulty's board by Pack; an ambiguous local archive does not guess. Missing replay or withdrawn/altered source is rejected.

- [x] NDNTでは動画を通常の方法で取得できるかと、同梱音源を公開配布してよいかを分ける。投稿者の確認と公開審査を経るまでは非公開とする。
- [ ] 投稿中に利用者が権限を失った場合の復旧を確認する。回収用の記録を保持し、再認可まで本人としての操作を中止する。実機での投稿・審査と長期運用時の負荷は未検証。
