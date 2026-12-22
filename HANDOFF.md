# Ne:Server の開発引き継ぎ

2026年12月22日 JST ・ [Ne:Hub と3リポジトリの組み合わせ](https://github.com/nyantorusabu/NHub/blob/dev/HANDOFF.md) ・ [Ne:013 の作業内容](https://github.com/nyantorusabu/NLaser/blob/dev/HANDOFF.md)

`dev` の[復元ソース edf9867](https://github.com/nyantorusabu/NServer/commit/edf986763df192f7b07b76b5b87c50c4b5778ed7) は `main` の `6b77027` を起点とする。Dot が保存した `718509d` の Git bundle と、そこから `9594436` までの差分を使用した。元の作業環境にしか残っていないファイルは未照合。サーバーの配備、利用者データ、認可設定には変更を加えていない。

## 現在のログインと保存

Nyaitterへの要求は `profile:read` と `continuous_access` の2つ。Ne:専用の権限と内部APIへの依存を削除した。Nyaitter本体とClientには追加パッチを適用しない。通常のログインだけでは保存・審査の権限は付かない。クラウド設定には安定したアカウント識別子とアプリ単位の保存権限を確認できるプロバイダーが必要。未設定時は `/api/hub/settings` が503を返すため、端末側の設定を維持する。

## 次に見る箇所

| 機能 | 入口と確認点 |
| --- | --- |
| クラウド設定 | [settings-store.mjs](src/settings-store.mjs) と [通信仕様](web/ne-settings-wire.mjs)。新端末で開始前4カウントをオンにし、旧端末で他の設定を更新してもオンのままか確認する。 |
| 認可と保存 | [nyaitter-app-auth.mjs](src/nyaitter-app-auth.mjs) と [provider.md](docs/provider.md)。安定したアカウント識別子、通常のアプリ同意、権限撤回、設定と公開作品の保存領域を確認する。 |
| 譜面取得 | [scratch-relay.mjs](src/scratch-relay.mjs)、[map-discovery.mjs](src/map-discovery.mjs)、[charts.mjs](catalog/format/charts.mjs)。旧譜面やイベントの解釈をゲーム側と揃える。 |
| 投稿と採点 | [catalog.mjs](catalog/catalog.mjs) と [map-score-service.mjs](score-service/map-score-service.mjs)。公開版・譜面・リプレイの対応と、Lane / Note のランキング分離を確認する。 |

### 16項目の旧端末との互換

`GET /api/hub/settings` は通常16項目、`Accept: application/vnd.ne.settings.v2+json` を指定した端末には最大17項目を返す。17番目のキーは `nelaser-initial-four-count`。旧端末の PUT でこのキーが省かれたら、同一所有者の現行値を維持する。明示した `'0'` はオフ、`'1'` はオン。409 の場合は再取得して選び直す。新形式の保存後にサーバーやDBを16項目専用の旧版へ戻すと互換が崩れる。フロントの切り戻しと分ける。

## 検証の再現

Node.js 24.24.0、FFmpeg、OpenSSL と隔離したテスト用データを使った。`NLaser` と `NServer` を隣接ディレクトリに置き、下記の2つの WASM を準備する。サーバーのリポジトリには含めていない。

| 入力 | SHA-256 |
| --- | --- |
| 旧 Lane 用の判定 WASM | `ecc85b71e054d51da5bb3fdcc5e0ed388b5f91a60fad8a1fc8f2c7aea48e7b0f` |
| Note とリレー用の判定 WASM | `c444148ead947ad25ffe60594a62468831465e5b4eff1d8fefc66bbaa026efcc` |

`NServer` のルートで実行する。事前に `LANE_WASM` と `NOTE_WASM` を上記ファイルの絶対パスに設定する。

```sh
export NSERVER_TEST_GAME="$(cd ../NLaser && pwd)"
export NSERVER_TEST_LANE_SERVER="$(mktemp -d)"
git archive 6b7702724d42db6a1e0167e378040ac140d805f2 | tar -xf - -C "$NSERVER_TEST_LANE_SERVER"
export NSERVER_TEST_JUDGE_WASM="${LANE_WASM:?set LANE_WASM}"
export NSERVER_TEST_NOTE_JUDGE_WASM="${NOTE_WASM:?set NOTE_WASM}"
export NSERVER_TEST_RELAY_WASM="$NSERVER_TEST_NOTE_JUDGE_WASM"
npm test
```

今回の再実行は **37件成功、失敗・スキップともに0件**。ローカル HTTP、SQLite、テスト用 NUS、合成アカウントを使った。過剰な権限の拒否、アカウント変更時のセッション無効化、保存権限が不足した場合の応答も確認した。両端で設定スキーマ・通信処理・譜面パーサーのバイト一致も確認した。

次は実際の発行元と保存サービスを接続した環境で、許可後の読み書き、撤回、再ログイン、端末競合、途中失敗時の復旧を確認する。PG、実サービスの登録状態、実機ブラウザー、利用者トラフィックでの性能は今回未確認。[Tasks.md](Tasks.md) に各候補の記録がある。
