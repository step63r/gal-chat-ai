# マイルストーン5 設計案：Stripe（テストモード）によるクレジット購入

作成: 2026-12-19 / 状態: **提案（ユーザの承認待ち）**

対象は、クレジットパックの購入（Stripe Checkout）、Webhook による冪等な付与、返金とチャージバックの扱い。
**テストモード（サンドボックス）のキーだけを使い、実際の決済は行わない。** 本番キーへの切り替えは、ユーザの明示的な許可があるまで行わない。

レート制限（IP 単位）、Turnstile、日次予算のキルスイッチはマイルストーン6、購入画面の作り込みはマイルストーン8、法務の最終確認はマイルストーン9で扱う。

---

## 0. 決めてほしいこと（まとめ）

| # | 論点 | 推奨 | 詳細 |
|---|---|---|---|
| 1 | パックの価格とクレジット数 | **仮の値で実装し、設定ファイルで後から変える**（例：500円で200クレジット） | 3章 |
| 2 | Stripe の公式 SDK（`stripe`）を依存に追加するか | **追加する** | 2章 |
| 3 | 支払い方法 | **カードだけ**（コンビニ払いなどの後払い型は使わない） | 4.1 |
| 4 | 返金・チャージバックで、残高が足りない場合の方針 | **0円を下限に差し引き、差し引けなかった分は記録する。チャージバックのときは、そのユーザの以後の購入を止める** | 6章 |
| 5 | 決済完了の画面からも付与処理を走らせるか | **走らせる**（Stripe から決済の状態を取り直して判定する。クライアントの申告は信用しない） | 5.3 |
| 6 | 購入クレジットの有効期限 | **M5 では設けない。** 資金決済法との関係を、公開前（M9）に専門家に確認して決める | 8章 |

---

## 1. 前提として確認した事実（2026-12-19、公式ドキュメント等）

| 項目 | 確認結果 | 出典 |
|---|---|---|
| Webhook の署名 | `Stripe-Signature` ヘッダの `t=`（タイムスタンプ）と `v1=`（HMAC-SHA256）を使う。署名の対象は「タイムスタンプ + `.` + **加工していない生の本文**」。ライブラリの既定の許容時間は5分 | docs.stripe.com/webhooks |
| 届き方 | **同じイベントが複数回届くことがある。** 届く順序は保証されない。成功とみなすのは 2xx だけ。重い処理の前に、速く 2xx を返すよう推奨されている | 同上 |
| 再送 | 本番は最大3日間、指数バックオフで再送する。サンドボックスは数時間のうちに3回 | 同上 |
| 重複の除去 | 処理済みのイベント ID を記録して、二度目は飛ばすよう推奨されている。受け取るイベントの種類は、必要なものだけに絞る | 同上 |
| 付与のきっかけ | Checkout の付与は `checkout.session.completed` と `checkout.session.async_payment_succeeded` で行う。`payment_status` を見て判定する。付与の処理は「同じセッションで複数回、ときには同時に」呼ばれうるので、冪等にする | docs.stripe.com/checkout/fulfillment |
| 決済完了の画面 | 付与を決済完了の画面（`success_url`）だけに頼ってはいけない（顧客がその画面を開かないことがある）。Webhook は必須で、画面からの付与は「追加の経路」として推奨されている | 同上 |
| `payment_status` | `paid` / `unpaid` / `no_payment_required` | docs.stripe.com/api/checkout/sessions/object |
| セッションの有効期限 | `expires_at` で、作成から30分〜24時間の範囲で指定できる。既定は24時間 | docs.stripe.com/api/checkout/sessions/create |
| `client_reference_id` | 自社のシステムと突き合わせるための文字列（200文字まで） | 同上 |
| 支払い方法の指定 | `allowed_payment_method_types` で、自動で選ばれる支払い方法の候補を絞れる（`payment_method_types` は作成時のパラメータ一覧にない） | 同上 |
| 金額をその場で指定 | `line_items[].price_data`（`currency`、`unit_amount`、`product_data.name`）で、ダッシュボードに商品を登録せずに金額を指定できる | 同上 |
| 冪等キー | `Idempotency-Key` ヘッダ。キーは24時間以上たつと消える。同じキーで違うパラメータを送るとエラーになる | docs.stripe.com/api/idempotent_requests |
| 日本円 | 小数点以下のない通貨（500円なら `500` を指定）。最低決済額は50円 | docs.stripe.com/currencies |
| 返金 | 部分返金ができ、複数回に分けてもよい（合計は元の金額まで）。作成した返金が、あとで `failed` になることがある。`charge.amount_refunded` は返金済みの累計額 | docs.stripe.com/refunds、api/charges/object |
| チャージバック | 顧客は通常、決済から120日以内に申し立てできる。申し立てられた額と手数料は、残高から差し引かれる。申し立て中は、その決済を別に返金できない | docs.stripe.com/disputes/how-disputes-work |
| イベント名 | `charge.refunded`、`refund.failed`、`charge.dispute.created`、`charge.dispute.closed`（状態は `lost` / `warning_closed` / `won`）などが存在する | docs.stripe.com/api/events/types |
| 手数料 | 日本のカード決済は1件あたり3.6%。月額の固定費はない（国内カードと海外カードの区別は、このページでは未確認） | stripe.com/jp/pricing |
| `stripe` パッケージ | 最新は 23.4.0、ライセンスは MIT。`package.json` の exports に `workerd` 条件があり、Workers 用のビルドが選ばれる。`Stripe.createFetchHttpClient`、`Stripe.createSubtleCryptoProvider`、`webhooks.constructEventAsync(payload, header, secret, tolerance?, cryptoProvider?)` が存在する | registry.npmjs.org/stripe/latest、github.com/stripe/stripe-node（src/stripe.core.ts、src/Webhooks.ts） |
| ローカルでの確認 | Stripe CLI で `stripe login` したあと、`stripe listen --forward-to <URL>` で Webhook をローカルに転送できる。起動時に、転送用の署名シークレット（`whsec_...`）が表示される | docs.stripe.com/webhooks（ローカルでテスト） |

**未確認の点**
- Workers 用ビルドが、HTTP クライアントと暗号処理の既定に fetch と SubtleCrypto を使うかどうかは、確認できていません。そのため、実装では `createFetchHttpClient()` と `createSubtleCryptoProvider()` を**明示的に渡します**。引数の正確な型は、インストールしたあとに型定義で確認します。
- チャージバックの手数料の額（日本）は、確認できていません。

---

## 2. Stripe の公式 SDK を使うか（決めてほしいこと #2）

| 案 | 長所 | 短所 |
|---|---|---|
| **A. 公式 SDK `stripe` を追加（推奨）** | 署名の検証（タイミング攻撃への配慮、許容時間）、API の型、再試行が、Stripe の保守するコードで手に入る。お金に関わる部分を自前で書く量が減る | 依存が1つ増える。Workers のバンドルが大きくなる（実装時にサイズを測って報告する） |
| B. 自前で実装（Web Crypto で署名を検証し、`fetch` で REST API を呼ぶ） | 依存が増えない。中身をすべて把握できる | 署名の検証やフォーム形式のエンコードを自分で書いて保守する。API の型がない |

推奨は A です。理由は、決済の署名の検証は、自前で書くと見落としが出やすい部分だからです（Stripe も公式ライブラリの使用を勧めています）。
Stripe API の呼び出しは、LLM と同じく1つのモジュール（`src/billing/stripe.ts`）に集め、テストでは差し替え可能なモックを使います。テストで Stripe の API を呼ぶことはありません。

---

## 3. パックの価格とクレジット数（決めてほしいこと #1）

価格は事業上の判断なので、ここでは**仮の値**を置きます。値は `src/config/billing.ts` に置き、コードを変えずに改定できるようにします。

**1往復あたりのコストの目安**（単価は 4.2 章の値。1ドル=150円と仮定）

| 場合 | 入力 | 出力 | 費用 |
|---|---|---|---|
| 平均的な往復（4.2 章の仮定） | 2,000トークン | 150トークン | 約0.05円 |
| 上限いっぱいの往復（履歴8,000文字＋入力1,000文字＋システムプロンプト） | 約1万トークン（多めに見積もった値） | 600トークン | 約0.2円 |

**仮の値の例**：500円で200クレジット（1往復あたり2.5円）。
上限いっぱいの往復が続いても、原価（約0.2円）と Stripe の手数料（3.6%で18円）を引いて、十分な余裕があります。
最初はパックを1種類にして、設定で増やせるようにします。

価格は**税込みの総額で表示**する前提です。消費税とインボイスの扱いは、M9 で確認します（7章の「要確認」）。

---

## 4. 購入の流れ

```
ブラウザ                    Worker                         Stripe
  │ POST /api/billing/checkout │                              │
  │  { packId, requestId }     │                              │
  │──────────────────────────▶│ ① パックをサーバの設定から引く   │
  │                            │ ② checkout_sessions に記録     │
  │                            │──── セッションを作成 ─────────▶│
  │◀──── { url } ──────────────│                              │
  │──────────── Stripe の決済画面へ移動 ─────────────────────▶│
  │                            │◀─── Webhook（署名つき）────────│ ③ 付与
  │◀─── success_url へ戻る ─────────────────────────────────────│
  │ POST /api/billing/confirm  │──── セッションを取得 ─────────▶│ ④ 付与（予備の経路）
```

### 4.1 Checkout セッションの作成（`POST /api/billing/checkout`）

- ログイン必須。M4 の requestGuard（JSON 必須、Origin の照合）をそのまま通します。
- クライアントが送るのは **`packId` と `requestId`（UUID）だけ**です。金額とクレジット数は、サーバの設定から引きます。クライアントが送った金額は使いません。
- Stripe に渡す主なパラメータ：

| パラメータ | 値 | 理由 |
|---|---|---|
| `mode` | `payment` | 単発の購入 |
| `line_items[0].price_data` | `currency: 'jpy'`、`unit_amount`、`product_data.name` | ダッシュボードの商品登録に頼らず、コードの設定が唯一の正にする |
| `client_reference_id` | ユーザ ID | 突き合わせ用 |
| `metadata` | `{ userId, packId }` | 調査用。**付与の判断には使わない**（付与は自分の DB の行を正とする） |
| `customer_email` | ユーザのメールアドレス | 領収書の送り先として入力の手間を省く |
| `allowed_payment_method_types` | `['card']` | 決めてほしいこと #3 |
| `expires_at` | 作成から30分後 | 放置されたセッションを早く片付ける |
| `success_url` | `${APP_ORIGIN}/billing/success?session_id={CHECKOUT_SESSION_ID}` | Host ヘッダではなく設定値から作る（M4 と同じ理由） |
| `cancel_url` | `${APP_ORIGIN}/billing/cancel` | |
| ヘッダ `Idempotency-Key` | `requestId` | 二度押しや再送で、セッションが二重にできないようにする |

**支払い方法（決めてほしいこと #3）**

- **カードだけ（推奨）**：決済が完了した時点で `paid` になるので、付与のタイミングが単純になります。
- コンビニ払いなどを含める案：カードを持たない人も買えます。ただし、支払いが後から確定する（`checkout.session.async_payment_succeeded`）ので、「支払い待ち」の状態と、その期限切れの扱いが増えます。付与の処理はどちらのイベントでも同じにしておき、**後から設定で足せる形**にします。

**同じユーザによるセッションの連打**：直近10分で5件までに制限します（`checkout_sessions` の件数を数える、M4 のログインリンクと同じ方式）。IP 単位の制限は M6 で行います。

### 4.2 Webhook（`POST /api/stripe/webhook`）

- Stripe から呼ばれるので、**セッションも requestGuard も通さず、署名だけで認証します。** そのため、requestGuard の対象からこのパスを外します。
- 処理の順番：
  1. 本文を**生のテキストのまま**読む（JSON として解釈し直すと、署名が合わなくなる）。本文の上限は 256KB にする
  2. `constructEventAsync` で署名を検証する。失敗したら 400 を返し、何も記録しない
  3. `event.livemode` が `true` なら拒否する（テスト環境に本番のイベントが紛れ込んだ場合の安全装置）
  4. `stripe_events` に、イベント ID を `INSERT OR IGNORE` で記録する（監査用。重複の防止は 5 章の付与処理そのものでも行う）
  5. 種類ごとに処理する（下の表）。対象外の種類は 200 を返して無視する
  6. DB のエラーなどで失敗したら 500 を返す。Stripe が再送してくれるので、後でもう一度処理される

| イベント | 処理 |
|---|---|
| `checkout.session.completed` | `payment_status === 'paid'` なら付与する（5章） |
| `checkout.session.async_payment_succeeded` | 同上（カードだけなら通常は届かないが、後払い型を足したときのために同じ処理にしておく） |
| `checkout.session.expired` | `checkout_sessions` の状態を `expired` にする（記録の整理だけ） |
| `charge.refunded` | 返金に応じてクレジットを差し引く（6章） |
| `charge.dispute.created` | チャージバックの扱い（6章） |
| `charge.dispute.closed` | 記録だけ（勝った場合の戻しは、管理者が手動で判断する） |

Stripe のダッシュボード（またはCLI）で、Webhook の送信先が受け取るイベントを、この表の種類だけに絞ります。

### 4.3 決済完了・キャンセルの画面

- `/billing/success`：「反映を確認中」と表示し、`POST /api/billing/confirm` を呼んでから `/api/me` の残高を表示します。**画面を開いたことは、付与の根拠にしません。**
- `/billing/cancel`：「購入をキャンセルしました」とだけ表示します。引き止めや、購入をうながす文言は入れません（6章のコンテンツ方針）。

---

## 5. 付与の処理（冪等・並行処理に強くする）

### 5.1 正とするデータ

付与するクレジット数と、期待する金額は、**セッションを作ったときに自分の DB に記録した値**を正とします。
Webhook で受け取ったセッションについて、次の条件をすべて満たすときだけ付与します。

- `id` が `checkout_sessions` にある
- `client_reference_id` が、記録したユーザ ID と一致する
- `amount_total` と `currency` が、記録した金額と通貨に一致する
- `payment_status === 'paid'`

一致しない場合は付与せず、警告のログを残し、200 を返します（再送されても結果は変わらないため）。

### 5.2 付与の batch

M4 の確定・返却と同じく、`finalize_token` 方式にします。

```
token = <この試行ごとのランダム値>
batch([
  UPDATE checkout_sessions SET status='paid', finalize_token=token, payment_intent=?, paid_at=?
   WHERE id=? AND status='open',
  INSERT INTO credit_ledger (user_id, delta=credits, reason='purchase', ref=<session id>)
    SELECT ... FROM checkout_sessions WHERE id=? AND finalize_token=token,
  UPDATE credit_balances SET balance = balance + (SELECT credits ...)
   WHERE user_id = (SELECT user_id FROM checkout_sessions WHERE id=? AND finalize_token=token)
])
```

- 同じセッションについて、Webhook が2回届いても、Webhook と決済完了の画面が同時に走っても、付与されるのは1回だけです。1文目で状態を変えられるのは1つの試行だけで、2文目と3文目はその試行の token のときにしか行に当たりません。
- 台帳の `UNIQUE (reason, ref)` は、予備の防御として効きます。
- `expired` になったセッションに、遅れて `completed` が届いた場合も付与します。お金は受け取っているので、取りこぼさない側に倒します。そのため 1文目の条件は `status IN ('open', 'expired')` にします。

### 5.3 決済完了の画面からの付与（決めてほしいこと #5）

`POST /api/billing/confirm { sessionId }`（ログイン必須）では、次を行います。

1. `checkout_sessions` から、**ログイン中のユーザのセッションであること**を確認する
2. サーバから Stripe API でセッションを取得し直す（クライアントが送ったものは使わない）
3. 5.2 と同じ付与の処理を呼ぶ

- **推奨：入れる。** 理由は、Webhook が遅れたり失敗したりしても、ユーザが戻った時点で反映されるからです。サンドボックスでは再送が数時間で3回までなので、ローカルの確認でも助かります。Stripe も追加の経路として推奨しています。
- トレードオフ：Stripe API の呼び出しが1回増え、付与の経路が2つになります。ただし、どちらも同じ冪等な関数を通ります。

---

## 6. 返金とチャージバック（決めてほしいこと #4）

### 6.1 前提

- 返金は、**運営者が Stripe のダッシュボードから行う**ものとします。ユーザが自分で返金できる機能は作りません（資金決済法の払戻しとの関係は、8章の「要確認」）。
- M4 の残高には `CHECK (balance >= 0)` があり、予約の原子性はこの制約に頼っています。

### 6.2 選択肢

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| **A. 0円を下限に差し引く（推奨）** | 差し引くべきクレジットのうち、残高にある分だけ差し引く。差し引けなかった分は `checkout_sessions.unrecovered_credits` に記録する | M4 の不変条件（残高は0以上、CHECK 制約で予約を守る）を崩さない。実装が小さい | 使い切ったあとに返金・チャージバックされると、その分は取り戻せない（金額は小さく、Stripe 側では返金済み） |
| B. マイナス残高を認める | 不足分をマイナスとして持ち、次の購入で相殺する | 取りこぼしがない | CHECK 制約を外すことになり、予約の原子性を別の方法で作り直す必要がある。マイナス残高の画面表示や説明も要る |
| C. 何もしない | 返金・チャージバックでクレジットを動かさない | 最も単純 | 「買って使って返金」が素通りになる |

### 6.3 推奨案の詳しい動き

- **返金（`charge.refunded`）**
  - 「差し引くべき累計」を、`floor(パックのクレジット数 × 返金済み累計額 / 決済額)` で計算します（`charge.amount_refunded` は累計なので、部分返金が何回あっても、イベントが重複・前後しても、同じ答えになる）。
  - 「すでに差し引いた累計」（`revoked_credits`）との差分だけを処理します。残高にある分を差し引き（台帳は `purchase_revoke`）、足りない分は `unrecovered_credits` に足します。
  - この処理も finalize_token 方式の1つの batch で行います。
  - 返金のイベントが付与より先に届いた場合（届く順序は保証されない）は、付与を行わずに「返金済み」として記録し、あとから届いた `completed` では付与しません。
- **チャージバック（`charge.dispute.created`）**
  - パックの全量について、返金と同じく差し引きます。
  - あわせて、そのユーザの**以後の購入を止めます**（`users.purchase_blocked_at` を設定し、Checkout の作成を 403 にする）。会話やログインは止めません。
  - チャージバックに勝った場合（`charge.dispute.closed` で `won`）は、自動では戻しません。件数は少ない見込みなので、管理者が台帳に `admin_adjust` で記録して戻します。
- **返金の失敗（`refund.failed`）**：自動では戻しません。ログに残し、管理者が判断します（まれなケースのため）。

---

## 7. テーブルの追加（`migrations/0002_billing.sql`）

```sql
-- Checkout セッション。付与するクレジット数と金額は、作成時のサーバの設定値を正とする
CREATE TABLE checkout_sessions (
  id                  TEXT PRIMARY KEY,          -- Stripe の Checkout セッション ID
  user_id             TEXT NOT NULL REFERENCES users(id),
  request_id          TEXT NOT NULL UNIQUE,      -- 作成時の冪等キー
  pack_id             TEXT NOT NULL,
  credits             INTEGER NOT NULL CHECK (credits > 0),
  amount              INTEGER NOT NULL CHECK (amount > 0),
  currency            TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('open', 'paid', 'expired', 'refunded_before_paid')),
  payment_intent      TEXT,
  finalize_token      TEXT,
  revoked_credits     INTEGER NOT NULL DEFAULT 0,
  unrecovered_credits INTEGER NOT NULL DEFAULT 0,
  created_at          INTEGER NOT NULL,
  paid_at             INTEGER
);
CREATE INDEX checkout_sessions_user_created ON checkout_sessions(user_id, created_at);
CREATE INDEX checkout_sessions_payment_intent ON checkout_sessions(payment_intent);

-- 受け取った Webhook イベント（監査と重複の確認用）。本文は保存しない
CREATE TABLE stripe_events (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  received_at   INTEGER NOT NULL
);

ALTER TABLE users ADD COLUMN purchase_blocked_at INTEGER;
```

**台帳の `reason` に `purchase_revoke` を足す必要があります。** SQLite では CHECK 制約を `ALTER` で変えられないため、`credit_ledger` を作り直す（新しいテーブルを作り、行を写し、名前を入れ替える）マイグレーションになります。
ローカルとテストの DB にしかデータがない今のうちに行います。台帳は追記専用なので、写すときに件数と合計が一致することをテストで確認します。

`ref` は、返金なら `<session id>:<差し引き後の累計>` にします。同じ累計への差し引きは1回しか記録されません。

---

## 8. 実装前に確認する法務・規約（判断はユーザ。法的な助言ではありません）

| 項目 | 分かったこと | 未確認・要確認 |
|---|---|---|
| **資金決済法（前払式支払手段）** | 日本資金決済業協会によると、対価を払って買うポイントは原則として前払式支払手段にあたる。**発行の日から6か月以内に限って使えるものは、法の適用外**（法第4条第1号、施行令第4条第1項）。自家型は、基準日（3月末・9月末）の未使用残高が1,000万円を超えると届出が必要で、未使用残高の2分の1以上の発行保証金を供託する（保全契約・信託契約で代えられる）。無償で配ったポイントは、前払式支払手段にあたらない。出典：s-kessai.jp の概要ページと Q&A | 法令の条文そのもの（e-Gov）は取得できず、未確認。届出が不要な規模でも課される義務（表示など）があるか。**有効期限を6か月にするか、期限なしで残高を監視するか**（決めてほしいこと #6） |
| 払戻し | 事業を廃止するときなどに払戻しの義務が生じる（法第20条第1項） | 運営者の判断による返金（6章）が許されるかは未確認 |
| 特定商取引法に基づく表記、利用規約、プライバシーポリシー | — | M9 で作成 |
| 消費税・インボイス、総額表示 | — | M9 で確認 |
| 未成年の購入 | — | 対象年齢を決めるときに確認 |
| Stripe の利用規約 | 全年齢向けの現段階では、特に問題は見つかっていない | R-18 の展開時は別途確認（CLAUDE.md 7章） |

**有効期限について（決めてほしいこと #6）の推奨**
- M5 では有効期限を設けません。
- 理由：期限を設けるには、購入ごとの残高（どの購入分から使うか、いつ失効するか）の管理が必要になり、M4 の残高の仕組みを大きく変えるからです。
- 個人規模の運営では、未使用残高が1,000万円に届く可能性は低いと思われます（推測）。
- ただし、**期限なしで公開してよいかは、公開前に専門家に確認してください。** 期限が必要になった場合に備えて、購入ごとのクレジット数は `checkout_sessions` に残しておきます。未使用残高（購入分）を集計する SQL も用意します。

---

## 9. セキュリティ上の追加の対策

- **本番キーの拒否**：`STRIPE_SECRET_KEY` が `sk_test_` または `rk_test_` で始まらなければ、起動時ではなく呼び出し時に 503 にしてログに残します。本番キーを許可する設定は、ユーザが許可するまで作りません。
- **制限付きキーの推奨**：Stripe のダッシュボードで、Checkout セッションの作成・取得だけを許した「制限付きキー」（`rk_test_`）を作り、それを使うことを勧めます。漏れたときの被害を小さくするためです。
- シークレットは `.dev.vars`（ローカル）と `wrangler secret`（デプロイ先）に置きます。`.dev.vars.example` にはキー名だけを書きます（キー名はすでにあります）。
- Webhook の署名の許容時間は、ライブラリの既定（5分）にし、0にはしません。
- ログには、イベント ID、種類、セッション ID、ユーザ ID、結果を残します。カード情報は Stripe の画面で入力するので、こちらには届きません。
- 残高が切れたときの 402 の案内、購入画面、キャンセル画面には、購入を迫る・罪悪感を煽る文言を入れません（CLAUDE.md 6章）。

---

## 10. テスト

Stripe の API はモックに差し替え、ネットワークには出ません。Webhook の署名は、テスト側で公式の方式（タイムスタンプ + `.` + 本文の HMAC-SHA256）で作ります。

1. **署名**：正しい署名は通る。本文を1文字変える・別のシークレット・5分より古いタイムスタンプ・ヘッダなしは 400 で、何も記録しない
2. **冪等性**：同じイベントを2回送っても、付与は1回。別のイベント ID で同じセッションの `completed` を送っても1回。Webhook と confirm を同時に走らせても1回
3. **正とするデータ**：金額・通貨・ユーザ ID が記録と違えば付与しない。`unpaid` なら付与しない。`livemode: true` は拒否する
4. **クライアントからの申告**：`/api/billing/checkout` で金額やクレジット数を送っても無視される。他人のセッション ID で confirm しても付与されない
5. **返金**：部分返金を2回（イベントの重複・順序の入れ替えを含む）しても、差し引きは計算どおり。残高が足りなければ0で止まり、不足分が記録される。付与より先に返金が届いた場合は付与しない
6. **チャージバック**：差し引きと購入停止。停止後の checkout は 403
7. **不変条件**：どの操作のあとも、台帳の合計と残高が一致する
8. **本番キー**：`sk_live_` の設定では 503 になり、Stripe を呼ばない

**手動の確認**（ローカル、テストモード）
- Stripe CLI の `stripe listen --forward-to localhost:8787/api/stripe/webhook` で Webhook を転送する
- 決済画面で、Stripe 公式ドキュメントに載っているテスト用カード番号を使って購入する → 残高が増える
- ダッシュボードから返金する → 残高が減る

---

## 11. 実装の段階（見込みは合計で約1,200行、テスト込み）

1,000行を超える見込みなので、この設計が承認されたら Plan モードで実装計画を立てます。

| 段階 | 内容 | 見込み |
|---|---|---|
| 5a | マイグレーション（台帳の作り直しを含む）、付与・差し引きの処理と、そのテスト | 約450行 |
| 5b | Stripe モジュール（SDK の組み込み、本番キーの拒否）、Webhook のエンドポイントと署名の検証、テスト | 約400行 |
| 5c | Checkout の作成、confirm、決済完了とキャンセルの画面、Stripe CLI での通しの確認 | 約350行 |

---

## 12. ユーザにお願いすること（実装の途中で、必要になった時点で依頼します）

1. Stripe のアカウントを作り、**テストモード（サンドボックス）**で、制限付きキー（`rk_test_...`）またはシークレットキー（`sk_test_...`）を発行して、`.dev.vars` の `STRIPE_SECRET_KEY` に設定する
2. Stripe CLI をインストールし、`stripe login` する
3. `stripe listen` が表示する `whsec_...` を、`.dev.vars` の `STRIPE_WEBHOOK_SECRET` に設定する

値はこちらでは読みません（キー名と、`sk_test_` などの接頭辞が正しいかだけを確認します）。
