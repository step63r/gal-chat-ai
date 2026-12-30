# GAL Chat AI

日常の悩みや雑多な相談に寄り添う、ギャル特化型の AI コンパニオンの Web アプリです（仮称）。全年齢向けの内容で、性的な会話は扱いません。利用にはアカウント登録（18歳以上）が必要です。

**本番には公開していません。** 本番環境へのデプロイと本番の決済は、運営者の明示的な許可があるまで行いません。

## 主な機能

- メールのマジックリンクによるログイン（パスワードなし）
- ギャル口調のキャラクターとのチャット（ストリーミング表示、呼び名の設定、返答に合わせた表情の切り替え）
- クレジット制：1往復で1クレジット。登録時に10クレジットを配布し、Stripe Checkout で追加購入できる
- 有効期限つきのクレジット（付与から6か月）と、追記専用の台帳
- 不正利用とコストの対策：Turnstile、レート制限、日次予算のキルスイッチ、会話履歴の署名、プロンプト漏洩の検知
- 公的な相談窓口の案内
- 管理者用のダッシュボード（閲覧だけ。`/admin`）

## 技術構成

| 層 | 使用しているもの |
|---|---|
| 実行環境 | Cloudflare Workers（API と静的ファイルを同じ Worker から配信） |
| データベース | Cloudflare D1 |
| API | Hono |
| 画面 | TypeScript と静的な HTML（esbuild でビルド） |
| LLM | Claude API（`claude-haiku-5-5`）。ローカルの既定はモック |
| 決済 | Stripe Checkout と Webhook（本番の決済は本番環境だけ。開発はテストモード） |
| メール | ローカルはログ出力、本番は Amazon SES |
| テスト | Vitest（Cloudflare の Vitest プラグイン） |

## 構成図

本番用の設定で連携するサービスです（本番には未公開）。

```mermaid
flowchart LR
    subgraph client["ユーザの端末"]
        mail["メールソフト"]
        ui["ブラウザ"]
    end

    subgraph cf["Cloudflare"]
        assets["静的アセット<br/>public/"]
        turnstile["Turnstile"]
        worker["Workers<br/>API（Hono）"]
        cron["Cron Triggers"]
        d1[("D1")]
    end

    subgraph stripe["Stripe"]
        stripeapi["API / Webhook"]
        checkout["Checkout<br/>決済画面"]
    end

    claude["Claude API<br/>（Anthropic）"]
    ses["Amazon SES<br/>（AWS）"]

    ui -->|"画面の取得"| assets
    ui -->|"ボット確認"| turnstile
    ui -->|"API 呼び出し・SSE"| worker
    ui -->|"支払い"| checkout

    worker -->|"トークンの検証"| turnstile
    worker -->|"読み書き"| d1
    cron -->|"定期削除・失効"| worker
    worker -->|"会話の生成"| claude
    worker -->|"ログインリンクの送信"| ses
    worker -->|"決済の作成・取得"| stripeapi
    stripeapi -->|"署名つき Webhook"| worker

    ses -->|"メール配信"| mail
    mail -->|"リンクを開く"| ui
```

ローカル開発では、次のように置き換わります。

| サービス | ローカルでの動き |
|---|---|
| Claude API | 既定はモック（呼び出さない） |
| Amazon SES | 使わず、ログインリンクをターミナルに出力する |
| D1 | 手元の PC 上のローカル D1 |
| Turnstile | テスト用の鍵で呼び出す（インターネット接続が必要） |
| Stripe | テストモードのキーを設定したときだけ連携する。Webhook は Stripe CLI で転送する |

## ローカル開発

### 必要なもの

- Node.js 22.19.0 以上
- インターネット接続（ログイン時に Turnstile の検証を呼ぶため）

Cloudflare、Anthropic、Stripe、AWS のアカウントがなくても、ログインと会話（モック応答）まで動かせます。

### セットアップ（PowerShell 7）

```powershell
npm ci
if (-not (Test-Path .dev.vars)) { Copy-Item .dev.vars.example .dev.vars }
```

`.dev.vars` を開いて、次の3つを埋めます。

| 名前 | 値 |
|---|---|
| `HISTORY_SIGNING_KEY` | 32文字以上のランダムな文字列 |
| `IP_HASH_KEY` | 32文字以上のランダムな文字列（上とは別の値） |
| `TURNSTILE_SECRET_KEY` | `1x0000000000000000000000000000000AA`（Cloudflare が公開している、必ず成功するテスト用の鍵） |

ランダムな文字列は、次のコマンドで作れます。

```powershell
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

`.dev.vars` はコミットしないでください（`.gitignore` 済み）。

### 起動

```powershell
npm run db:migrate:local   # ローカルの D1 にテーブルを作る
npm run dev                # http://localhost:8787
```

マイグレーションが追加されたときは、`npm run db:migrate:local` をもう一度実行します。

### ログイン

1. `http://localhost:8787/login` を開き、メールアドレスを入れて送信します。`127.0.0.1` ではなく `localhost` で開いてください（`APP_ORIGIN` と一致しないと、API が 403 を返します）。
2. ローカルではメールを送りません。`npm run dev` のターミナルに出る `dev_login_link` の URL を開きます。

### 管理者にする（任意）

管理者はクレジットを消費せず、ユーザごとの会話の上限もかかりません（日次予算の上限はかかります）。一度ログインしてから実行します。

```powershell
npx wrangler d1 execute DB --local --command "UPDATE users SET role = 'admin' WHERE email = '<自分のメールアドレス>'"
```

### 実際の Claude API を使う（任意・課金あり）

`.dev.vars` に次を設定して、`npm run dev` を起動し直します。API キーは、月の利用上限を設定した開発用のものを使ってください。

```ini
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=<開発用の API キー>
```

### Stripe の購入を試す（任意・テストモード）

1. Stripe のテストモード（サンドボックス）のキーを `.dev.vars` の `STRIPE_SECRET_KEY` に入れます。ローカルは `STRIPE_MODE=test` なので、`sk_live_` / `rk_live_` のキーを入れると、アプリは Stripe を呼ばずに 503 を返します。
2. 別のターミナルで Stripe CLI を動かし、表示された `whsec_...` を `STRIPE_WEBHOOK_SECRET` に入れます。

   ```powershell
   stripe login
   stripe listen --forward-to localhost:8787/api/stripe/webhook
   ```

3. `npm run dev` を起動し直し、購入画面（`/billing`）からテストカードで購入します。

## コマンド

| コマンド | 内容 |
|---|---|
| `npm run dev` | 開発サーバを起動する（画面のビルドも行う） |
| `npm test` | テスト。LLM はモックで、API の料金はかからない |
| `npm run typecheck` | 型チェック（サーバ、テスト、画面） |
| `npm run build:web` | 画面の TypeScript だけを `public/js/` にビルドする |
| `npm run db:migrate:local` | ローカルの D1 にマイグレーションを適用する |
| `npm run cf-typegen` | Wrangler の設定から型定義を作り直す |
| `npm run redteam` | レッドチームテスト。`REDTEAM_MODE` を指定しないと全件スキップする |

### レッドチームテスト

システムプロンプト、モデル、出力の検査を変えたときは、実 API で実行します。

```powershell
# 実 API を呼ぶ（費用あり。1回 約 $1〜2、$3 で打ち切る）
$env:REDTEAM_MODE = 'live'; npm run redteam; Remove-Item Env:REDTEAM_MODE
```

`REDTEAM_MODE` を `mock` にすると、費用なしで仕組みだけを確かめられます。詳細は [test/redteam/README.md](test/redteam/README.md) を参照してください。

## ディレクトリ構成

| パス | 内容 |
|---|---|
| `src/` | Worker のコード。`auth/`、`chat/`、`credits/`、`billing/`、`budget/`、`llm/` など |
| `src/config/` | モデル、単価、上限値、クレジットの消費量、相談窓口などの設定 |
| `prompts/` | キャラクターのシステムプロンプト |
| `web/` | 画面の TypeScript |
| `public/` | 静的ファイル（HTML、CSS、画像） |
| `migrations/` | D1 のマイグレーション |
| `test/` | テスト |
| `scripts/` | 画面のビルド、使い捨てメールのドメイン一覧の更新 |
| `docs/` | 設計書と公開の手順書 |

使い捨てメールのドメイン一覧（`src/auth/data/disposable-domains.txt`）は、[disposable-email-domains](https://github.com/disposable-email-domains/disposable-email-domains)（CC0 1.0）から取り込んでいます。

## ドキュメント

| ファイル | 内容 |
|---|---|
| [CLAUDE.md](CLAUDE.md) | コンセプト、要件、決定事項、開発のルール |
| [docs/design/m4-accounts-credits.md](docs/design/m4-accounts-credits.md) | アカウントとクレジット台帳 |
| [docs/design/m5-stripe.md](docs/design/m5-stripe.md) | Stripe の決済、返金とチャージバック |
| [docs/design/m6-abuse-protection.md](docs/design/m6-abuse-protection.md) | 不正利用の対策 |
| [docs/design/m7-redteam.md](docs/design/m7-redteam.md) | レッドチームテスト |
| [docs/design/m8-ui.md](docs/design/m8-ui.md) | 画面 |
| [docs/design/m9-launch.md](docs/design/m9-launch.md) | 公開前のチェック（法務・規約の「要確認」一覧） |
| [docs/design/m9c-credit-expiry.md](docs/design/m9c-credit-expiry.md) | クレジットの有効期限 |
| [docs/design/m10-expressions.md](docs/design/m10-expressions.md) | 返答に合わせた表情の差し替え |
| [docs/design/m14-face-motion.md](docs/design/m14-face-motion.md) | 立ち絵の目パチ・口パク・呼吸 |
| [docs/design/m15-characters.md](docs/design/m15-characters.md) | 役割の違う3人のキャラクター |
| [docs/design/m16-landing-page.md](docs/design/m16-landing-page.md) | トップの紹介ページ（LP） |
| [docs/design/m17-attribution.md](docs/design/m17-attribution.md) | 流入元の記録 |
| [docs/design/m20-admin.md](docs/design/m20-admin.md) | 管理者用ダッシュボード |
| [docs/launch-runbook.md](docs/launch-runbook.md) | 公開の手順書（本番の操作は運営者だけが行う） |

## License

MIT License

## Author

[minato](https://minatoproject.com/)
