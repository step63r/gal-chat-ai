# 公開の手順書（GAL Chat AI）

作成: 2026-12-19 / 元にした設計：[docs/design/m9-launch.md](design/m9-launch.md) 4章

この手順書は、運営者（リポジトリの持ち主）が自分で実行するためのものです。**Claude Code は、ここに書いた本番の操作を実行しません**（本番環境・AWS・Stripe の本番は、運営者の操作に限る。CLAUDE.md 0章）。

- コマンドは PowerShell 7 で、リポジトリの直下で実行します。
- `<...>` は自分の値に置き換えます（例：`<自分のメールアドレス>`）。本番のドメインは `gal-chat.jp`（1.1）。
- 【要確認】は、実行の前に公式のドキュメントや画面で確かめる箇所です。
- 本番の Worker の名前は `gal-chat-ai-production` になります（`--env production` のとき、wrangler が名前に環境名を付けるため）。

---

## 0. 公開の前に済ませること（コードの外）

次が済むまでは、**本番のドメインで公開しない**。

- [x] 勤務先の就業規則・副業規定の確認（m9-launch.md 1.1。副業の申請と上司への説明を実施）
- [x] 法務のページ（`public/terms.html`、`public/privacy.html`、`public/legal.html`）の `【記入】` を埋め、`【要確認】` を専門家などに確認して確定する。文面を変えたら、`src/config/legal.ts` の `termsVersion` と、各ページの「版：」を同じ値に上げる（テストで一致を確かめている）
- [ ] 1.2〜1.9 の残りの論点（インボイス・消費税、消費者契約法など）の確認

---

## 1. Cloudflare の準備

### 1.1 本番のドメイン（`gal-chat.jp`）

公開には、新しく取得する `gal-chat.jp` を使い、DNS は Cloudflare で管理する（2026-12-19 に運営者が決定。取得の手続き中）。アプリは、ドメインの直下（`https://gal-chat.jp`）で公開する前提で書いている。`www` やサブドメインで公開する場合は、この手順書の `gal-chat.jp` を読み替える。

1. **ドメインを Cloudflare に追加する**：発行されたら、Cloudflare のダッシュボードで `gal-chat.jp` を追加し、表示された2つのネームサーバを、取得した事業者（レジストラ）の管理画面で設定する。【要確認：レジストラで DNSSEC が有効なら、ネームサーバを変える前に無効にする必要があるか】
2. **有効になるのを待つ**：ダッシュボードで、ドメインの状態が「有効（Active）」になるまで待つ（ネームサーバの切り替えの反映には時間がかかることがある）。Worker のカスタムドメイン（手順3）と、SES のドメインの確認（2章）は、そのあとに行う。【要確認：カスタムドメインには、同じアカウントで有効になっているゾーンが要るか】
3. `wrangler.jsonc` の `env.production` に、カスタムドメインを足す（`workers_dev` は false のまま）。

   ```jsonc
   "routes": [{ "pattern": "gal-chat.jp", "custom_domain": true }],
   ```

4. `env.production.vars.APP_ORIGIN` を `https://gal-chat.jp` にする（末尾のスラッシュなし）。ログインリンクと、CSRF 対策の Origin の照合に使う値です。

### 1.2 本番の D1

```powershell
# 日本の利用者が中心なので、アジア太平洋を主な置き場所の目安にする（--location は目安で、保証ではない）
npx wrangler d1 create gal-chat-ai-production --location apac
```

- 表示された `database_id` を、`wrangler.jsonc` の `env.production.d1_databases[0].database_id`（今は `REPLACE-ME`）に入れる。
- プライバシーポリシー 4章の「データベースの保存場所」の `【要確認】` は、この結果をもとに書く。

マイグレーションを適用する（未適用のものがすべて適用される）。

```powershell
npx wrangler d1 migrations list DB --remote --env production
npx wrangler d1 migrations apply DB --remote --env production
npx wrangler d1 migrations list DB --remote --env production   # 未適用が0件になったことを確かめる
```

### 1.3 Turnstile（本物のウィジェット）

1. Cloudflare のダッシュボードの Turnstile で、ウィジェットを作る。ホスト名は `gal-chat.jp` だけにする。
2. 表示されたサイトキー（公開してよい値）を、`wrangler.jsonc` の `env.production.vars.TURNSTILE_SITE_KEY`（今は `REPLACE-ME`）に入れる。
3. シークレットキーは 4章で登録する。

---

## 2. Amazon SES の準備（ログインメールの送信）

AWS の操作は、運営者が AWS のコンソールで行います。

1. **送信元のドメインを確認する**：SES（リージョンは `ap-northeast-1`）の「Identities」で `gal-chat.jp` を作り、表示された DKIM のレコードを Cloudflare の DNS に登録する。【要確認：SPF・DMARC のレコード】
2. **送信元のアドレスを決める**：`wrangler.jsonc` の `env.production.vars.SES_FROM` を、`GAL Chat AI <no-reply@gal-chat.jp>` にする。
3. **送信だけを許した IAM ユーザを作る**：アクセスキーを発行し、次のポリシーだけを付ける。【要確認：SES v2 の SendEmail が求めるリソース（ID の ARN のほかに、設定セットなどが要るか）】

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "ses:SendEmail",
         "Resource": "arn:aws:ses:ap-northeast-1:<AWS アカウント ID>:identity/gal-chat.jp"
       }
     ]
   }
   ```

4. **サンドボックスのうちに試す**：サンドボックスでは、確認済みのアドレスにしか送れない（24時間に200通、1秒に1通）。自分のアドレスを確認済みにしてから、7章で、ログインメールが届くことを確かめる。
5. **本番アクセスを申請する**：SES のコンソールから申請する（AWS は「96時間以内に最初の回答」としている。承認は保証されない）。用途は「ログイン用のリンクの送信（トランザクションメール）だけ」と書く。

ローカルで SES を試すとき（任意）：`.dev.vars` に `MAILER=ses`、`SES_REGION`、`SES_FROM`、`AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY` を入れる。宛先は、サンドボックスで確認済みのアドレスだけにする。

---

## 3. Anthropic の準備

1. コンソールで、本番用のワークスペースと API キーを作る（開発用のキーとは分ける）。
2. そのワークスペースに、**月の利用上限と通知**を設定する（アプリの日次予算 $1 と合わせた、二重の安全装置。CLAUDE.md 5.2）。
3. `claude-haiku-5-5` が、そのワークスペースで使えることを確かめる（レート上限が0になっていないか。M7 で、判定役のモデルの上限が0だったことがある）。

---

## 4. シークレットの登録

**どれも開発用（`.dev.vars`）とは別の値にする。** `wrangler secret put` は、値を対話的にたずねます（コマンドの履歴に値を残さないため、引数には書かない）。

32文字以上のランダムな値の作り方：

```powershell
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

```powershell
npx wrangler secret put ANTHROPIC_API_KEY --env production       # 3章で作った本番用のキー
npx wrangler secret put HISTORY_SIGNING_KEY --env production     # ランダムな値
npx wrangler secret put IP_HASH_KEY --env production             # ランダムな値
npx wrangler secret put TURNSTILE_SECRET_KEY --env production    # 1.3 のシークレットキー
npx wrangler secret put AWS_ACCESS_KEY_ID --env production       # 2章の IAM ユーザ
npx wrangler secret put AWS_SECRET_ACCESS_KEY --env production
npx wrangler secret put STRIPE_SECRET_KEY --env production       # 本番のキー（rk_live_）は 9章で入れる。それまではテストモードのキー（rk_test_）
npx wrangler secret put STRIPE_WEBHOOK_SECRET --env production   # 6章の Webhook の署名シークレット（whsec_）
npx wrangler secret list --env production                        # 名前だけが表示される。8つそろっていることを確かめる
```

- `HISTORY_SIGNING_KEY` を変えると、それまでの会話の履歴は検証に通らなくなる（「この端末に会話を残す」で保存した会話も使えなくなり、画面から消える）。`IP_HASH_KEY` を変えると、IP ごとの回数は数え直しになる。どちらも、漏れたとき以外は変えない。

---

## 5. デプロイ

1. `wrangler.jsonc` に `REPLACE-ME` が残っていないことを確かめる。

   ```powershell
   Select-String -Path wrangler.jsonc -Pattern 'REPLACE-ME'   # 何も表示されなければよい
   ```

2. テストと型チェックを通す。

   ```powershell
   npm test
   npm run typecheck
   ```

3. 組み立てだけを試し、バインディングと変数を確かめる（デプロイはされない）。

   ```powershell
   npx wrangler deploy --dry-run --env production
   ```

   `LLM_PROVIDER` が `anthropic`、`MAILER` が `ses`、`APP_ORIGIN` が本番のドメインであること。

4. 未適用のマイグレーションがあれば、**デプロイの前に**適用する（コードが先だと、足りない列を使うところでエラーになる。例：0008 が未適用だとログインできない）。

   ```powershell
   npx wrangler d1 migrations list DB --remote --env production
   npx wrangler d1 migrations apply DB --remote --env production
   ```

5. デプロイする。

   ```powershell
   npx wrangler deploy --env production
   ```

戻すとき：

```powershell
npx wrangler deployments list --env production    # 戻したい版の ID を確かめる
npx wrangler rollback <版の ID> --env production
```

D1 のマイグレーションは、コードを戻しても戻らない。マイグレーションを含む版を戻すときは、先に影響を確かめる。

---

## 6. Stripe（テストモードのまま）

アプリは、`STRIPE_MODE`（`wrangler.jsonc` の vars）と一致するキーとイベントだけを扱う。`env.production` は `live` なので、テストモードで通しの確認（7.2）をする間は、**`env.production.vars.STRIPE_MODE` を一時的に `test` にしてデプロイする**（`live` のままテストモードのキーを入れると、購入は 503 になる）。

1. Stripe のダッシュボード（サンドボックス）で、Webhook の送り先を `https://gal-chat.jp/api/stripe/webhook` で作る。受け取るイベントは、M5 で決めたもの（`checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.expired`、`charge.refunded`、`charge.dispute.created`。`src/billing/webhook-route.ts` が処理するもの）。
2. 表示された署名シークレットを、4章の `STRIPE_WEBHOOK_SECRET` に登録する。

---

## 7. 管理者と、公開前の通しの確認

### 7.1 管理者のアカウント

本番のドメインで自分のアドレスでログインしてから、role を `admin` にする（管理者の判定は DB の role だけで行う）。

```powershell
npx wrangler d1 execute DB --remote --env production --command "UPDATE users SET role = 'admin' WHERE email = '<自分のメールアドレス>'"
npx wrangler d1 execute DB --remote --env production --command "SELECT email, role FROM users WHERE role = 'admin'"
```

管理者は、ログインした状態で `https://gal-chat.jp/admin` を開くと、管理画面を見られる（docs/design/m20-admin.md。メニューには載せていないので、ブックマークする）。

自分のテスト用の一般アカウントは、管理画面の集計から除くように印を付ける（権限や課金には影響しない）。

```powershell
npx wrangler d1 execute DB --remote --env production --command "UPDATE users SET is_test = 1 WHERE email = '<テスト用のアドレス>'"
```

この機能を反映するときは、**先にマイグレーションを適用してからデプロイする**（逆の順だと、適用するまで管理画面が 500 になる）。

```powershell
npx wrangler d1 migrations apply DB --remote --env production
npx wrangler deploy --env production
```

### 7.2 通しの確認

別のターミナルでログを見ながら行う。

```powershell
npx wrangler tail gal-chat-ai-production
```

- [x] `https://gal-chat.jp/login` で、チェック2つと Turnstile を通してログインリンクを送り、SES からメールが届く
- [x] リンクでログインでき、残高が10（無償配布）になる。購入画面に有効期限の一覧が出る
- [x] 会話ができ、返答がキャラの口調で返る。残高が1減る
- [x] 購入画面から、Stripe のテストカードで購入できる（実際の請求はない）。付与と有効期限の一覧を確かめる
- [x] メニューから、相談窓口・利用規約・プライバシーポリシー・特定商取引法の表記に行ける
- [x] キルスイッチで会話が止まり、戻せる

  ```powershell
  npx wrangler d1 execute DB --remote --env production --command "INSERT INTO system_flags (key, value) VALUES ('chat_paused', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  # 会話が止まることを確かめてから、戻す
  npx wrangler d1 execute DB --remote --env production --command "UPDATE system_flags SET value = '0' WHERE key = 'chat_paused'"
  ```

- [x] 本番のキーでレッドチームを流すかどうかを決める（判定役に Opus 5.5 を使うので、1回約 $0.8 かかる。流すなら、本番用のワークスペースの上限の範囲で行う）

---

## 8. 運用

| 場面 | すること |
|---|---|
| 費用が想定より多い | キルスイッチ（7.2）で会話を止め、`daily_usage` を確かめる。Anthropic のコンソールの使用量と照らし合わせる |
| 不正な利用が疑われる | `npx wrangler d1 execute DB --remote --env production --command "UPDATE users SET status = 'suspended' WHERE email = '<アドレス>'"`（ログイン中のセッションも、次のリクエストから無効になる） |
| 返金 | Stripe のダッシュボードから行う（Webhook で、残高から自動で差し引かれる）。利用者が自分で返金する機能はない |
| 管理者の調整でクレジットを足す | 台帳・残高・ロットを1つの batch で書く（下の SQL）。期限は、付与の日から6か月（`src/credits/expiry.ts` の `expiresAtFor`）にそろえる |
| シークレットが漏れた | 発行元で失効させてから、新しい値を `wrangler secret put` で入れ直す。コミットや履歴から消すだけでは足りない |

管理者の調整（例：10クレジットを足す。`<ref>` は重複しない文字列、`<失効の時刻>` はミリ秒）：

```powershell
npx wrangler d1 execute DB --remote --env production --command "UPDATE credit_balances SET balance = balance + 10 WHERE user_id = '<ユーザ ID>'; INSERT INTO credit_ledger (user_id, delta, reason, ref, created_at) VALUES ('<ユーザ ID>', 10, 'admin_adjust', '<ref>', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)); INSERT INTO credit_lots (id, user_id, source, granted, remaining, expires_at, created_at) VALUES ('admin:<ref>', '<ユーザ ID>', 'admin_adjust', 10, 10, <失効の時刻>, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));"
```

【要確認】`wrangler d1 execute --command` で複数の文を送ったとき、1つのトランザクションとして扱われるか。扱われない場合は、途中で失敗すると残高・台帳・ロットが食い違うので、実行後に次の SQL で一致を確かめる。

```powershell
npx wrangler d1 execute DB --remote --env production --command "SELECT b.user_id, b.balance, (SELECT SUM(delta) FROM credit_ledger l WHERE l.user_id = b.user_id) AS ledger, (SELECT SUM(remaining) FROM credit_lots t WHERE t.user_id = b.user_id) AS lots FROM credit_balances b WHERE b.user_id = '<ユーザ ID>'"
```

### 8.1 流入元の集計

ふだんの確認は、管理画面（`/admin`、7.1）で行う。以下の SQL は、管理画面にない切り口で調べるときに使う。

X や広告に載せる URL には、流入元の目印を付ける（docs/design/m17-attribution.md）。

| 場所 | URL の例 |
|---|---|
| X のプロフィール | `https://gal-chat.jp/?utm_source=x&utm_campaign=profile` |
| X の固定ポスト | `https://gal-chat.jp/?utm_source=x&utm_campaign=pinned` |
| Zenn の記事 | `https://gal-chat.jp/?utm_source=zenn&utm_campaign=dev-story` |
| Google 広告 | `https://gal-chat.jp/?utm_source=google_ads&utm_campaign=search-test` |

- `utm_source` は `x`、`google_ads`、`zenn`、`qiita`、`pixiv`、`tiktok`、`youtube` のどれか（足すときは `src/config/attribution.ts`）。ほかの値は `other` になる
- `utm_campaign` は英小文字・数字・`_`・`-` の32文字まで。メールアドレスなどの個人情報を入れない

流入元ごとの、登録・初回の会話・購入の人数と、購入の金額（管理者を除く。返金は差し引いていない）：

```powershell
npx wrangler d1 execute DB --remote --env production --command "SELECT COALESCE(u.signup_source, '(不明)') AS source, COALESCE(u.signup_campaign, '-') AS campaign, COUNT(*) AS signups, SUM(EXISTS (SELECT 1 FROM chat_requests r WHERE r.user_id = u.id AND r.status = 'completed')) AS chatted, SUM(EXISTS (SELECT 1 FROM checkout_sessions s WHERE s.user_id = u.id AND s.status = 'paid')) AS buyers, SUM((SELECT COALESCE(SUM(s.amount), 0) FROM checkout_sessions s WHERE s.user_id = u.id AND s.status = 'paid')) AS revenue_yen FROM users u WHERE u.role <> 'admin' GROUP BY 1, 2 ORDER BY signups DESC"
```

「(不明)」には、目印のないリンクからの登録と、この機能より前の登録が含まれる。

どこで離れたか（直近14日。docs/design/m19-demo.md）：

```powershell
npx wrangler d1 execute DB --remote --env production --command "SELECT day, source, SUM(CASE step WHEN 'lp_view' THEN count ELSE 0 END) AS lp_view, SUM(CASE step WHEN 'demo_start' THEN count ELSE 0 END) AS demo_start, SUM(CASE step WHEN 'demo_finish' THEN count ELSE 0 END) AS demo_finish, SUM(CASE step WHEN 'demo_voice' THEN count ELSE 0 END) AS demo_voice, SUM(CASE step WHEN 'login_view' THEN count ELSE 0 END) AS login_view, SUM(CASE step WHEN 'link_requested' THEN count ELSE 0 END) AS link_requested, SUM(CASE step WHEN 'link_opened' THEN count ELSE 0 END) AS link_opened FROM funnel_daily WHERE day >= date('now', '+9 hours', '-13 days') GROUP BY day, source ORDER BY day DESC, source"
```

- 件数は `POST /api/funnel` で誰でも水増しできる。傾向を見るためだけに使う
- 画面の step は、1つのタブで1回だけ数える。ログイン中の人と運営者の閲覧も含まれる
- 見る順番：`demo_start ÷ lp_view` → `login_view ÷ demo_finish` → `link_requested ÷ login_view` → `link_opened ÷ link_requested`。ログイン画面は体験を経ずに開けるので、`login_view` が `demo_finish` より多くなることがある

---

## 9. Stripe の本番（最後。運営者の明示的な許可のあと）

**次がすべて済むまで行わない**（CLAUDE.md 0章）。

- [x] 0章（副業規定、法務のページの確定）
- [x] Stripe の審査：クレジットの販売を含めて申請し、通過（m9-launch.md 1.8）
- [x] 7.2 の通しの確認が、テストモードで済んでいる

本番の決済は、`STRIPE_MODE` が `live` の環境だけで動く（`env.production.vars` に設定済み。コードの変更は要らない）。次の順に、続けて行う（デプロイからキーの差し替えまでの間は、購入が 503 になる）。

1. Stripe の本番のダッシュボードで、制限付きキー（Checkout Sessions の権限だけ）を作る。
2. 本番のダッシュボードで、Webhook の送り先を 6章と同じ URL・同じイベントで作る。
3. 5章の手順でデプロイする。
4. `STRIPE_SECRET_KEY` と `STRIPE_WEBHOOK_SECRET` を、本番の値に入れ替える。

   ```powershell
   npx wrangler secret put STRIPE_SECRET_KEY --env production       # rk_live_
   npx wrangler secret put STRIPE_WEBHOOK_SECRET --env production   # 本番の Webhook の whsec_
   ```

5. 購入画面に「テストモード」の文言が出ないことを確かめる。

最初の本番の購入は、自分のカードで少額で確かめ、ダッシュボードから返金して、差し引きまで確かめる。
