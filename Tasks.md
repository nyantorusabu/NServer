# Ne:Server Tasks

## 2026-12-22 JST の dev 復元

専用認可・NUS・検索・リレー・投稿・採点と17項目の設定互換を統合。ローカル37件成功、実サービス接続は未確認。 現在の起点と再現方法は [HANDOFF.md](HANDOFF.md) を参照。以下には統合前の履歴も含む。

- [x] Build isolated standalone integration from exact catalog 7c300947 + NODENOTE 1115562 and score 7216f593 (+ exact same-origin ranked-play route 82a7ee5). One Map hash implementation; metadata version and exact archive/audio/replay stay separate.
- [x] Wire one authoritative index, app-scoped NUS binary dependency, approved audio injection, publisher/distribution and trusted session gates. No mock or old score handler on server boot. Explicit exact-version registration/recovery maintenance only, no public administration bypass.
- [ ] Verify live authorized provider readiness, NUS app binary quota/readback/invalidation, official OAuth start/return, proxy routing/security headers, approved public audio egress isolation, reverse-proxy timeouts, locked database backup/restore, resource/load/retention and real proof with auth before any public rollout.
- [ ] GitHub main/source publication vs deployment: not a release; no Site, DNS, credentials, permissions, production service or assets changed by this candidate.
- [x] No-Worker split transport, separate API and app origin configuration (same-origin default); credentialed CORS on exact paths/methods with content-type only and no wildcard/reflection. Synthetic loopback preflight, scope and no-store tests passed.
- [x] 実NyaitterAuth 12e88124 scope/PKCE/承認時code alias、userinfoのapp ID・凍結/処理中を照合し、Ne:Serverの実アプリOAuth bindingとAPI host cookieを隔離実装。合成HTTP検証のみ。
- [ ] Provision the dedicated Nyaitter app publisher and actually protected credential, binary NUS app and connector on the real services. Validate app consent, trusted operator grants, scope loss and logout in an actual browser only with explicit owner-operated login. No scope expansion, production permission or DNS changes from this tree.

### EA02 | Game settings sync: isolated restored candidate
- Game route: GET/PUT /api/hub/settings, scoped NUS contents only; no scores, files, tokens or preferences from other apps. Fail closed if provider cannot prove stable subject and dedicated storage grant. CAS conflict requires fresh GET; do not auto-overwrite.
- Reconstructed against public 6b77027. Source, local SQLite, fixed game Origin, same-account concurrency, cut-off grant and NUS quota/cleanup/recovery checks are not evidence that the real production registration or app-owned storage bridge is deployed.
- Runtime recovery: stop writers first. Only then run NSERVER_WRITERS_STOPPED=yes npm run maintenance -- recover-settings. Repeat after storage outages until remaining is zero; never select storage objects by user input.
- Blocked/open for production: release with the game and stable scoped OAuth/NUS provider on the same audited revision; test the game, actual sign-in, replacement, logout, race, read-after-restart and restore. Independent EA review remains open.

## EA02/03・専用NUSブローカー接続候補（未公開）
- [x] 設定だけを信頼済みサービス間HTTP mTLSに通す専用providerを、既存OAuthを共有して追加。専用3scope・app・登録済み固定callback・不変subject・通常のTLSのホスト名と明示CAを検査。公開設定、Plugin、スコアやカタログ公開経路とは別。
- [x] 各リクエストの専用portには同じ所有者の操作だけを許し、生のbearerはクッキー、API応答、索引に残さない。期限切れ時の一時オブジェクト回収は再許可後の本人の操作に限定。再起動で遺った書込状態は整合処理を経てgarbageにする。別の人のgrantで片付けない。
- [ ] この候補と同一のNyaitter issuer/brokerと実PGを通すテスト証跡は、結合段階の別成果に添付。Note/順位/公開枝の統合、本番とモバイルはここでは完了扱いにしない。

## Recovered EA integration
- [ ] Account and cloud settings, typed Scratch relay, Map discovery, isolated Lane/Note, and NDNT release bridge share a single local working candidate. Do not close EA until real credentials, dedicated NUS, authorized media, source parity and actual public endpoints all pass review.
- [ ] NDNT locally demonstrates exact playable versions, consent and rights boundary, separate review, owned metadata, withdrawal and no cache bypass. Actual media authorization/availability, designated downloader policy, full NODENOTE format compatibility, and deployment remain separate gates.

## Publication and public result, local release candidate
- [ ] EA04: Editor exports and submits the same native archive through the shared Ne:Hub publication client. Explicit rights, actual signed-in account bound at confirmation/server, non-exportable audio disables submission, and pending is not public. Hub supports exact version, upload for Map/Pack/Plugin, and an independent role-checked review queue. This is not an assertion that the production NUS read/write grants or public review provider are in place.
- [ ] EA06/12: Browser's result center is the only share point and submits an actual input replay. Source is selected by exact released work/version/ordinal and resolved by independent live permission plus chart/audio/archive fingerprints. Two works with identical bytes keep provenance, but don't split a difficulty's board by Pack; an ambiguous local archive does not guess. Missing replay or withdrawn/altered source is rejected.

## EA03/04・Catalogの専用NUS（検証候補、EAは未完）
- [x] 設定ブローカーとTLS/OAuth/容量は共用し、PGで保管種類・役割・exact版を分離。匿名の公開取得はPGの当該版許可を要求。審査のPG側で任命、現在の認可、作者不可を再検査。古い公開祖先は新版復元用にのみ読み、撤回版そのものは出さない。
- [x] 実NyaitterAuth・PG17・TLSを隔離起動し、版差分、権限の変化、再認可、多端末・撤回・SQLiteが古い障害窓での一覧/順位、アカウント凍結、想定作者の不一致を合成作品で確認。既存ゲーム/Hubの独立ブラウザー回帰も保持。
- [x] NDNTでは公開動画を通常取得できるかと同梱音源を公開配布してよいかを分離。動画ごとの担当者事前リストは要求せず、取得が許可された普通の公開動画に限る。取得後は投稿者の確認に加え公開審査を経るまでは非公開。
- [ ] 本番の実在する専用NUS登録、正規証明書、運営任命、取得/公開してよい実作品での通し試験、長期運用の負荷計測・復旧手順。CatalogのAPIを実機で使う確認と、EA全体の独立Astra 6.2 Ultra最終判断はここで行っていない。
- [ ] 作成途中に本人が権限を失った場合、本人としての自動演技はせず、回収マーカーを保持。開いている操作の切り分けとオペレーターでの安全な修復の運用化。大量順位一覧のPG mTLSチェックは負荷検証と必要に応じた一括化を本番移行前に行う。
