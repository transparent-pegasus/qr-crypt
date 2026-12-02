# インストール方法A：署名付きZIP

English: [docs/develop/install-route-a/README.md](../../../../develop/install-route-a/README.md)

高保証オフラインインストールの完全な手順。アーカイブ内の `INSTALL.txt` は、オフラインデバイスに届く自己完結型のコピーである。独立検証のためには、認証済みソースコミットにあるこのドキュメントのコピーが正本となる。アーカイブの手順をこのドキュメントと照合し、要件が追加・省略・弱体化・その他変更されている場合は改竄の兆候として扱うこと。`INSTALL.txt` はバージョン管理されたテンプレート [`INSTALL.template.txt`](../../../../develop/install-route-a/INSTALL.template.txt) から [`scripts/generate-install-txt.mjs`](../../../../../scripts/generate-install-txt.mjs) が描画する。したがって §5 は、他のペイロードファイルと同様に、認証済みチェックアウトから当該メンバーをバイト単位で再現する。

## 1. 適用範囲

方法A は高保証用途に適した唯一の方法である。オフラインデバイスがライブアプリのオリジンに一切接触しないようにする。信頼できるコンピュータ上で署名済みの静的 ZIP を検証し、オフラインデバイスに持ち込み、予約済みポート上の `127.0.0.1` から配信する。

この PWA のブラウザプロファイルを持つ端末を含め、オフライン端末にネイティブ中継版を入れてはならない。ネイティブアプリの識別子を分けても、同じ OS ユーザーの full-trust プロセスからそのプロファイルを保護できない。中継は別の端末で行い、カメラに映る範囲を管理すること。残るランタイムや更新のリスクは[ネイティブ中継版のホスト契約](../../spec/native-relay.md)に記録している。

方法B は受信者が実行可能な完全性チェックを提供しない。オリジン、TLS、または CDN を制御する攻撃者は、特定のデバイスに対して改変されたバンドルを配信でき、Service Worker がそれを永続化する。その後オフラインにしても改変は元に戻らない。改竄されたビルドは RNG を弱体化させ、ロードされた公開鍵を差し替え、暗号文に見せかけたデータに平文を埋め込み、ユーザーに通常の `OCF2:` フレームとしてそれを持ち出させることができる。この隠密搬出シナリオは [docs/security/threat-model.md](../../../../security/threat-model.md) の **T21** である。**T19** はリレーの仕組み（`pq-message-v3` \| `sym-message` の OCF2 許可リスト、再生前の組み立て成果物スキーマ検証、オンラインホップでの AEAD の不在、フレーム由来または成果物由来のアプリ永続化の不在）のみを対象としており、インストールの完全性は対象外である。**T21** は検証では閉じない残差、すなわち正規形式で送信者が制御できる暗号文・`transferId`・`iv`・`createdAt` の値に隠されたデータを明記する。

## 2. 独立に認証された入力 — 必須

ZIP、その署名バンドル、`SHA256SUMS`、リリースページ、転送メディア、およびこのドキュメントは、検証が成功するまで信頼できないものとして扱うこと。以下のすべてを、ダウンロードとは独立したチャネルを通じて独立に入手・認証すること：

- 認証済みの Cosign バイナリ（v3.1.3 以上）
- 現行の Sigstore 信頼ルート（`trusted_root.json`）
- 証明書アイデンティティ（ワークフローアイデンティティ）
- OIDC 発行者
- リポジトリ
- ref
- ワークフロートリガー
- 意図されたリリースタグ
- 完全なソースコミット

`GHSA-fx35-mq7g-6g98` は Cosign v3 の v3.1.2 以下に影響するため、この手順の最低版は v3.1.3 である。影響を受ける版では、差し替えられたレガシー形式のバンドルにより、以下の `--certificate-identity` と `--certificate-oidc-issuer` ポリシーが黙って迂回される可能性がある。したがって最低バージョンは独立に認証する検証ポリシーの一部であり、Cosign バイナリ自体を独立に入手・認証する要件は変わらない。

期待されるポリシー値を検証対象のメディアからコピーしてはならない。同一メディア上のチェックサムや信頼ルートは独立したトラストアンカーではない。キーレス署名はアイデンティティとダイジェストを Sigstore の透明性ログに公開する。

## 3. リリースの検証 — 必須

信頼するコンピュータ上で、3つのリリースアセットを取得する：`qr-crypt-…-static-install.zip` アーカイブ、その `.sigstore.json` バンドル、および `SHA256SUMS`。これらが格納されたディレクトリから、独立に入手したポリシーに基づいてシェル変数を設定し（このドキュメントやダウンロード内のリテラルからではなく）、検証する：

```bash
cosign verify-blob "$QR_CRYPT_ARCHIVE" \
  --bundle "$QR_CRYPT_BUNDLE" \
  --trusted-root /independently/provisioned/trusted_root.json \
  --certificate-identity "$QR_CRYPT_TRUSTED_WORKFLOW_IDENTITY" \
  --certificate-oidc-issuer "$QR_CRYPT_TRUSTED_OIDC_ISSUER" \
  --certificate-github-workflow-repository "$QR_CRYPT_TRUSTED_REPOSITORY" \
  --certificate-github-workflow-ref "$QR_CRYPT_TRUSTED_REF" \
  --certificate-github-workflow-sha "$QR_CRYPT_EXPECTED_SOURCE_SHA" \
  --certificate-github-workflow-trigger "$QR_CRYPT_TRUSTED_TRIGGER"

sha256sum -c SHA256SUMS
```

検証が完了した後にのみ、アーカイブに表示されたソースコミットおよびタグを、独立に認証された意図された値と照合してよい。署名は ZIP を認証する。リムーバブルメディア、ファームウェア、オペレーティングシステム、ブラウザ、またはローカルサーバーの安全性を保証するものではない。

## 4. 展開前のアーカイブコンテナの検証 — 必須

有効な署名はバイト列の公開者を証明するが、敵対的な ZIP の解析や展開を安全にするものではない。この手順が検出対象とする CI 侵害攻撃者は、正しく署名された悪意あるコンテナを公開できる。

展開前に、リリースとは独立に取得・認証されたアーカイブリーダーを使って、セントラルディレクトリおよびローカルエントリヘッダを検査すること。以下のチェックがすべて通過しない限り ZIP を拒否すること：

- すべてのメンバーが、独立に認証されたリリースタグから導出される名前を持つ、ただ1つの期待されるルートディレクトリの配下にあること。絶対パス、ドライブ修飾パス、UNC、空のパスコンポーネント、`.`、`..` パスコンポーネント、およびバックスラッシュその他の代替セパレータを拒否すること。
- メンバー名がセパレータ正規化、Unicode 正規化、および大文字小文字の折りたたみの後に一意かつ曖昧性がないこと。ローカル／セントラルヘッダ間の重複名、大文字小文字のみが異なるエイリアス、末尾のドット／スペースによるエイリアス、およびヘッダ間の不一致を拒否すること。
- すべてのペイロードエントリが通常ファイルまたは期待されるディレクトリであること。シンボリックリンク、ハードリンク、デバイス、FIFO、ソケット、スパース／特殊ファイル、および外部属性やモードが宣言された型と一致しないエントリを拒否すること。
- エントリ数、各宣言サイズおよび展開後ファイルサイズ、ならびに合計展開サイズが、独立に認証された期待ビルドレイアウトからアーカイブを読み取る前に選定した保守的な制限値以内であること。整数オーバーフロー、重複エントリ、暗号化エントリ、サポートされていない圧縮方式、および不審な圧縮率を拒否すること。
- ルートレイアウトが、期待されるアプリケーションツリーに `INSTALL.txt` と `SHA256SUMS.files` を加えたもののみを含むこと。ルートの横や外にメンバーが存在してはならない。

すべてのチェックに合格した後にのみ、リンク不使用・トラバーサル安全な仕組みで展開すること。展開先は新しい空のルートの配下であることを再検証し、展開中も同一の件数・サイズ制限を適用すること。これは秘密情報、クレデンシャル、機密マウント、ネットワークアクセスのない使い捨ての隔離環境で行うこと。展開ルートはソースチェックアウトの外に置くこと。アーカイブが作成したリンクをたどる仕組みで展開してはならない。

## 5. 独立したリビルドと照合 — 必須

独立した照合は、`INSTALL.txt` と `SHA256SUMS.files` を含む**すべての**アーカイブメンバーを対象としなければならない。`sha256sum -c SHA256SUMS.files` の実行だけでは、攻撃者が管理するマニフェストが攻撃者が管理するアーカイブと自己整合的であることを証明するに過ぎず、ソースとの対応関係を確立するものではない。

1. 独立に認証されたソースコミットでクリーンなチェックアウトを用意する。§4 で検証・安全に展開されたルートを使用すること。展開されたアーカイブやコピー・陳腐化したビルドツリーをチェックアウト配下に置いてはならない。Tailwind はプロジェクトツリーをスキャンするため、そのような残余物が生成 CSS を変更し、偽の不一致を引き起こす可能性がある。`QR_CRYPT_EXPECTED_SOURCE_SHA` は §2 で独立に認証した値を保持し、アーカイブから取得してはならない。リモートリポジトリへの到達性は、この値を認証しない。チェックアウト確認やビルドのコマンドを実行する前に、アーカイブの表示と照合する：

```bash
set -euo pipefail
[[ "${QR_CRYPT_EXPECTED_SOURCE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  printf 'QR_CRYPT_EXPECTED_SOURCE_SHA must be a full lowercase commit\n' >&2
  exit 1
}
export QR_CRYPT_SOURCE_SHA="$QR_CRYPT_EXPECTED_SOURCE_SHA"
export QR_CRYPT_CHECKOUT=/absolute/path/to/clean-checkout
export QR_CRYPT_ARCHIVE_ROOT=/absolute/path/outside-checkout/<extracted-root>
test "$(sed -n 's/^Source commit: //p' "$QR_CRYPT_ARCHIVE_ROOT/INSTALL.txt")" = \
  "$QR_CRYPT_SOURCE_SHA"
test "$(git -C "$QR_CRYPT_CHECKOUT" rev-parse HEAD)" = \
  "$QR_CRYPT_SOURCE_SHA"
test -z "$(git -C "$QR_CRYPT_CHECKOUT" status \
  --porcelain --untracked-files=all)"
```

2. `mise.toml` で固定された Node および aube のバージョンと、`native/hqc5-wasm/mise.toml` で固定された Zig のバージョンをインストール・使用する。ビルドの前に、`aube run check:hqc-wasm` が `vendor/hqc-5/` をその `SHA256SUMS` と照合し、HQC の WebAssembly モジュールを一時ディレクトリでリビルドして、`src/crypto/pq/wasm/hqc5.wasm` および `native/hqc5-wasm/hqc5.wasm.sha256` とビット単位で一致しなければ失敗する。その後、認証済みコミットをビルドアイデンティティとしてビルドする：

```bash
(
  cd "$QR_CRYPT_CHECKOUT"
  mise install
  mise exec -- aube ci
  mise -C native/hqc5-wasm install
  mise exec -- aube run check:hqc-wasm
  VITE_BUILD_SHA="$QR_CRYPT_SOURCE_SHA" \
    mise exec -- aube run build:prod
)
```

   このモジュールのリビルドが再現可能であると計測したのは Linux x86-64 だけである（[セキュリティレビュー](../../../../security/security-review.md) §1）。この手順はその環境で実行する。不一致は失敗であり、ローカルで修正してよいものではない。

3. アプリケーションペイロードの全ファイルセットとすべてのペイロードバイトを比較する。アーカイブの全メンバーを網羅すること。除外してよいのは下記 2 つと、オンライン専用のランディングページ `about/` だけである。`about/` はステージング前にリリースワークフローが `dist/` から削除している（外部リンクを含み、エアギャップ端末に置く意味がない）。リビルド側には `about/` が残るため、これをアーカイブと比較すると正規のリリースでも必ず差分が出る：

```bash
export QR_CRYPT_COMPARE_TMP="$(mktemp -d)"
(
  cd "$QR_CRYPT_CHECKOUT/dist"
  find . -type f ! -path './about/*' -printf '%P\n' |
    LC_ALL=C sort
) > "$QR_CRYPT_COMPARE_TMP/rebuilt.files"
(
  cd "$QR_CRYPT_ARCHIVE_ROOT"
  find . -type f \
    ! -path './INSTALL.txt' \
    ! -path './SHA256SUMS.files' \
    -printf '%P\n' |
    LC_ALL=C sort
) > "$QR_CRYPT_COMPARE_TMP/archive-payload.files"
diff -u "$QR_CRYPT_COMPARE_TMP/rebuilt.files" \
  "$QR_CRYPT_COMPARE_TMP/archive-payload.files"
(
  cd "$QR_CRYPT_CHECKOUT/dist"
  while IFS= read -r file; do
    sha256sum -- "$file"
  done < "$QR_CRYPT_COMPARE_TMP/rebuilt.files"
) > "$QR_CRYPT_COMPARE_TMP/rebuilt.sha256"
(
  cd "$QR_CRYPT_ARCHIVE_ROOT"
  while IFS= read -r file; do
    sha256sum -- "$file"
  done < "$QR_CRYPT_COMPARE_TMP/archive-payload.files"
) > "$QR_CRYPT_COMPARE_TMP/archive-payload.sha256"
diff -u "$QR_CRYPT_COMPARE_TMP/rebuilt.sha256" \
  "$QR_CRYPT_COMPARE_TMP/archive-payload.sha256"
```

4. 認証済みチェックアウトから `INSTALL.txt` を再生成し、バイト単位で比較する。生成器はソースコミットを独立に認証した値から受け取り、リリースバージョンを `package.json` から、Cosign のバージョンをリリースワークフローから、いずれもそのチェックアウト内で読む。したがって検査対象のアーカイブ側の値が比較に還流することはない：

```bash
(
  cd "$QR_CRYPT_CHECKOUT"
  QR_CRYPT_SOURCE_SHA="$QR_CRYPT_SOURCE_SHA" \
    mise exec -- node scripts/generate-install-txt.mjs
) > "$QR_CRYPT_COMPARE_TMP/rebuilt-INSTALL.txt"
diff -u "$QR_CRYPT_COMPARE_TMP/rebuilt-INSTALL.txt" \
  "$QR_CRYPT_ARCHIVE_ROOT/INSTALL.txt"
```

   いかなる差分も改竄の兆候である：中止してリリースを拒否すること。アーカイブのコピーをローカルで「修復」してはならない。その上で、再生成されたファイルをこのドキュメントと一度突き合わせて読む。バイト一致は「アーカイブが認証済みソースの記述どおりである」ことを既に証明しているので、この読み合わせが確認するのはアーカイブではなくソース自体である — すなわち §4 の展開前検証の契約、ステップ 5 のマニフェスト再構築、および §7 の監査済み・事前インストール済み・独立に取得されたサーバーを、いまも要求しているか。アーカイブ側のコピーはこれらの要件をそれ自体に記載しているため、`INSTALL.txt` しか持たない検証者も同じ手順を実行できる（`tests/unit/generate-install-txt.test.ts` がこれを固定する）。このドキュメントはより詳しい根拠を保持し、アーカイブ側はそれを簡略化してよいが、アーカイブに存在しない要件をこちらだけが持ってはならない。

5. アーカイブのマニフェストを信頼したり単にチェックするのではなく、`SHA256SUMS.files` をローカルで再生成する。独立にリビルドしたペイロードとステップ 4 で再生成した `INSTALL.txt` から期待ルートを組み立て、ソート済みマニフェストをローカルに生成し、マニフェストのバイトを比較し、最後に完全なルートを比較する。これによりペイロード、`INSTALL.txt`、および `SHA256SUMS.files` が網羅される：

```bash
export QR_CRYPT_REBUILT_ROOT="$QR_CRYPT_COMPARE_TMP/rebuilt-root"
mkdir -p "$QR_CRYPT_REBUILT_ROOT"
cp -a "$QR_CRYPT_CHECKOUT/dist/." "$QR_CRYPT_REBUILT_ROOT/"
rm -rf -- "$QR_CRYPT_REBUILT_ROOT/about"
cp -- "$QR_CRYPT_COMPARE_TMP/rebuilt-INSTALL.txt" \
  "$QR_CRYPT_REBUILT_ROOT/INSTALL.txt"
(
  cd "$QR_CRYPT_REBUILT_ROOT"
  find . -type f ! -path './SHA256SUMS.files' -printf '%P\0' |
    LC_ALL=C sort -z |
    xargs -0 -r sha256sum
) > "$QR_CRYPT_REBUILT_ROOT/SHA256SUMS.files"
test -s "$QR_CRYPT_REBUILT_ROOT/SHA256SUMS.files"
if grep -Evq \
  '^[0-9a-f]{64}  [A-Za-z0-9._/-]+$' \
  "$QR_CRYPT_REBUILT_ROOT/SHA256SUMS.files"; then
  printf 'locally generated invalid SHA256SUMS.files entry\n' >&2
  exit 1
fi
diff -u "$QR_CRYPT_REBUILT_ROOT/SHA256SUMS.files" \
  "$QR_CRYPT_ARCHIVE_ROOT/SHA256SUMS.files"
diff -qr "$QR_CRYPT_REBUILT_ROOT" "$QR_CRYPT_ARCHIVE_ROOT"
rm -rf -- "$QR_CRYPT_COMPARE_TMP"
```

最後の `diff` は差異なしを報告しなければならない。これは許可されたすべてのメンバーを網羅する。§4 の展開前パス、型、重複名、および展開サイズチェックの代替ではない。

パッケージ作成時にブラウザ試験前のZIPダイジェストを記録する。リリースのブラウザゲートは
再ビルドせず展開済みアーカイブを配信し、全スイートの前後でSHA-256と全メンバーのバイト列を
検査する。署名・公開処理では両方の記録済みダイジェストが互いに一致し、実際のZIPとも
一致しなければ拒否する。別コピーのJavaScriptを壊すとブラウザ起動が失敗し、
正常なチェックアウトのビルドは起動する必要がある。これはチェックサム拒否とは別の検証。
これらはソース、ツールチェーン、ハードウェア、実際のサーバーを認証せず、上記の独立検証を
一つも省略させない。リリース担当のローカル証拠と未了の統合検証は
[deployment.md](../../../../develop/deployment.md)に記録する。

CI ゲートが証明**しない**こと：CI 内ダブルビルドは同一環境での決定論性のみを示すものであり、環境非依存の再現性を示すものではない。Cosign 署名は、当該ワークフローが当該アーティファクトを公開したこと（ワークフローおよびソースコミットの来歴）を証明する。いずれもソースからバイナリへの対応関係を確立するものではない。それを確立するのはこの手順だけであり、しかも実行した当事者に対してのみである：アーカイブの全メンバー — ペイロード、`INSTALL.txt`、マニフェスト — が認証済みソースコミットからリビルドまたは再生成され、ここでバイト比較される。

## 6. 推奨プラクティス、INSTALL.txt の範囲外

以下は**推奨**であり必須ではない。`INSTALL.txt` はこれを要求していない。必須として扱うことはアーカイブのコピーと矛盾する。

- 検証およびリビルド・照合の結果を、別途管理された第二の環境（異なるマシン、異なる管理者、独立に入手した Cosign および信頼ルート）で確認する。
- 検証済み ZIP ハッシュ、認証済みソースコミット、およびリビルドに使用したツールチェーンバージョン（`mise.toml` と `native/hqc5-wasm/mise.toml` のピンおよび Cosign バージョン）のインストール記録を保管する。

## 7. オフラインデバイスへのデプロイ

1. 検証済みアーカイブをオフラインデバイスに移動する。USB メモリや SD カードなど、何で運ぶにしても、それ自体も信頼できなければならない。ストレージを変更できるものは何でもアプリを変更できる。認証済みZIPや正常なファイルシステムは、媒体のコントローラやファームウェアを認証しない。信頼と管理の根拠を記録し、この脅威モデルを満たせない転送は拒否すること。
2. §4 で生成された、コンテナ検証済み・トラバーサル安全な展開結果のみを使用すること。ZIP は単一のディレクトリを作成する。そのディレクトリがドキュメントルートとなる。
3. `127.0.0.1` のみにバインドされた、**オフラインデバイスに事前インストール済みで、独立した信頼できるプロセスを通じて取得され、監査された静的サーバー**で配信する。「信頼できる」と呼ばれる経路でインストールしただけのサーバーは同等ではない。バンドルされた `_headers` および `_redirects` のセマンティクスを適用しなければならない：セキュリティヘッダ、正しい MIME タイプ、`/index.html` への SPA フォールバック、および到達性センチネルに対する `no-store`。Meta CSP フォールバックおよび `frame-ancestors` がヘッダ専用であること：[threat-model.md](../../../../security/threat-model.md) §2。衝突しやすいデフォルト（8000 や 8080 など）ではない、一般的でない固定の高ポートを1つ選び、そのポートを QR Crypt 用に予約すること。

   ほとんどの静的サーバーは `_headers` を全く解釈しない。アプリは、サーバーがまだ到達可能なうちに reachability センチネル応答のヘッダーを検査して判定を永続化し、判定が不合格または不在ならアプリケーションのマウントを**拒否する**。したがってヘッダーを落とすサーバーは、黙って劣化するのではなく fail-closed する。ただしこれは設定ミスの検出であって独立した保証ではない。検査対象はセンチネル応答だけなので、センチネルにはヘッダーを適用するが `/index.html` には適用しないサーバーは通過してしまう。期待ポリシーは同じチェックアウトから導出され、独立したセキュリティ下限ではない。手順4の実応答の独立検査を実施すること。サーバーが `_headers` を全く適用しない場合、CSP 以外の6つのセキュリティヘッダは単に存在しない。生き残るのは meta CSP フォールバックと `<meta name="referrer">` フォールバックだけである。失われるものの正確な一覧は [threat-model.md](../../../../security/threat-model.md) §2 を参照。ソースツリーの `scripts/serve-dist.mjs` が本リポジトリにおける必要な規則のリファレンス実装であり、Cloudflareのヘッダー言語全体を実装するものではない。ファイルの解析には `scripts/csp-from-headers.mjs` がエクスポートする共有パーサーを使うため、両方を読むこと。自分のサーバー設定を導出するために読むこと。検証対象の成果物を増やすだけなので、オフラインデバイスへ持ち込んではならない。これは署名済みリリースの一部ではなく Node のツールである。
4. インストールを受け入れる前に、独立に導入したチェッカーで、実際のサーバーのGET応答を検査する。対象は `/`、`/index.html`、SPAナビゲーション、スクリプト、スタイル、WASM、`/sw.js`。意図したセキュリティポリシー、MIMEとキャッシュ規則、センチネル本文と `no-store`、メソッド制限、パス封じ込めを確認する。アプリが保存するセンチネル判定は、これら他の応答やブラウザでの強制を検証できない。リポジトリの参照サーバーでのリリースブラウザテストは別の証拠であり、この検査の代わりにならない。その後、正確な `http://127.0.0.1:PORT` オリジンを開き、アプリがオフライン使用の準備完了を報告するまで待つ。
5. サーバーを停止し、転送メディアを取り外し、ネットワークを物理的に切断し、秘密情報の入力・復元の**前に** QR Crypt がオフラインと報告していることを確認する。インストールサーバー自体のセンチネルは意図的にアプリからそのオリジンを到達可能として扱わせるため、サーバー動作中に秘密情報を入力してはならない。

   順序が重要であり、アプリはそれを強制するようになった。サーバーを停止した後、ネットワークを切断する前に再読み込みすると、ブラウザが接続を報告している一方でアプリは自身のオリジンに到達できないため、**「ネットワーク接続を検出しました」** でロックし、開かない。これは不具合ではなく意図した指示である。VPN やコンテナブリッジのような仮想インターフェース（これらもブラウザに接続ありと報告させる）を含めてネットワークを切断し、再読み込みすること。何も削除されず、保存済みの鍵は無傷である。

   同じ順序はワイプ後にも適用される。`wipe-on-online` リセットが成功すると、アプリケーションデータベースとともに保存済みのデプロイ判定が取り除かれるため、インストールサーバーへ到達できないワイプ済みデバイスは、開く代わりに **「インストールが未検証です」** でロックする。これは不具合ではなく fail-closed 状態であり、それ以上何も削除しない。アプリが再検証できるよう、同じ `http://127.0.0.1:PORT` から再びオリジンを配信し、その後この手順どおりにサーバーを停止してネットワークを切断すること。

`file://` で `index.html` を開くことはサポートされていない。LAN アドレスでのプレーン HTTP もサポートされていない。

## 8. オリジンが境界である理由

その正確なホストとポートがセキュリティおよびストレージの境界となる。ブラウザのオリジンはスキーム、ホスト、およびポートのみで決定される。このローカル HTTP デプロイメントには TLS もホスト認証もない。`localhost` と `127.0.0.1` は異なるオリジンであるため、常に `127.0.0.1` を使用すること。

後から同じ host:port で別のページが配信された場合、そのページは保存された鍵と Vault 鍵に対して同一オリジンアクセスを持つ。extractable でない鍵であっても `crypto.subtle` を通じて復号に使用できる。インストール後にポートを変更すると、QR Crypt は保存データにアクセスできない別のオリジンとなる。選択した host:port で他のものを配信してはならず、そのポートを固定に保つこと。
