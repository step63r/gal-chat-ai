# マイルストーン4 設計案：アカウントとクレジット台帳

作成: 2026-12-19 / 状態: **承認済み（2026-12-19）**

対象は、登録、メール認証（マジックリンク）、セッション、無償配布、クレジットの原子的な減算、予約と確定、冪等キー、refusal 時の返却、同時実行の制限、管理者の扱い。
レート制限（IP 単位）、Turnstile、日次予算のキルスイッチは、マイルストーン6で扱う。

---

## 1. 前提として確認した D1 の仕様（2026-12-19、公式ドキュメント）

| 項目 | 確認結果 | 出典 |
|---|---|---|
| `db.batch()` | 1つの SQLite トランザクションとして実行される。途中の文が失敗すると全体がロールバックされる | d1/worker-api/d1-database |
| 一致する行がない `UPDATE` | エラーにならないので、**batch はロールバックされない** | 同上 |
| Worker からの `BEGIN` / `COMMIT` | 拒否される。複数の文をまとめて確定するには `batch()` を使う | d1/sql-api/sql-statements |
| `run()` の `meta.changes` | 影響した行数が返る | d1/worker-api/return-object |
| 同時書き込み | 1つのデータベースは1スレッドで、クエリを1件ずつ処理する | d1/platform/limits |
| ローカル開発 | `wrangler dev` は既定でローカルの D1（Miniflare）を使い、本番データには触れない | d1/best-practices/local-development |

**設計への影響**：「残高が足りなければ、batch 全体を失敗させる」には、`WHERE balance >= 1` では足りません（一致しなくてもエラーにならないため）。
そこで、**残高の列に `CHECK (balance >= 0)` 制約を付け、条件なしで減算します。** 残高が足りなければ制約違反になり、batch 全体がロールバックされます。

---

## 2. テーブル設計

```sql
-- ユーザ。role の変更は SQL（wrangler d1 execute）でのみ行い、変更用の API は作らない
CREATE TABLE users (
  id            TEXT PRIMARY KEY,            -- ランダム ID（crypto.randomUUID）
  email         TEXT NOT NULL UNIQUE,        -- 小文字化したもの
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at    INTEGER NOT NULL
);

-- 認証手段。Google OAuth を後から足せるよう、users から分ける
CREATE TABLE auth_identities (
  provider      TEXT NOT NULL CHECK (provider IN ('email')),
  subject       TEXT NOT NULL,               -- email の場合はメールアドレス
  user_id       TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);

-- マジックリンクのトークン。平文は保存せず、SHA-256 のハッシュだけを持つ
CREATE TABLE login_tokens (
  token_hash    TEXT PRIMARY KEY,
  email         TEXT NOT NULL,
  expires_at    INTEGER NOT NULL,            -- 発行から15分
  used_at       INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX login_tokens_email_created ON login_tokens(email, created_at);

-- セッション。Cookie の値の SHA-256 だけを持つ（DB が漏れてもセッションを乗っ取れない）
CREATE TABLE sessions (
  id_hash       TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,            -- 発行から30日（延長しない）
  revoked_at    INTEGER
);

-- 残高。台帳から再計算できる「集計値」。マイナスにならないことを制約で保証する
CREATE TABLE credit_balances (
  user_id       TEXT PRIMARY KEY REFERENCES users(id),
  balance       INTEGER NOT NULL CHECK (balance >= 0)
);

-- 台帳（追記専用。UPDATE / DELETE はしない）
CREATE TABLE credit_ledger (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       TEXT NOT NULL REFERENCES users(id),
  delta         INTEGER NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('signup_grant', 'chat_reserve', 'chat_refund', 'purchase', 'admin_adjust')),
  ref           TEXT NOT NULL,               -- 冪等キー（理由ごとに一意）
  created_at    INTEGER NOT NULL,
  UNIQUE (reason, ref)
);

-- チャットのリクエスト。冪等キーと「同時実行1つまで」のロックを兼ねる。本文は保存しない
CREATE TABLE chat_requests (
  id               TEXT PRIMARY KEY,         -- クライアントが生成する UUID（冪等キー）
  user_id          TEXT NOT NULL REFERENCES users(id),
  status           TEXT NOT NULL CHECK (status IN ('reserved', 'completed', 'refunded')),
  charged          INTEGER NOT NULL,         -- 予約で引いたクレジット数（管理者は 0）
  lease_expires_at INTEGER NOT NULL,         -- Worker が途中で落ちたときの回収用
  stop_reason      TEXT,
  input_tokens     INTEGER,
  output_tokens    INTEGER,
  created_at       INTEGER NOT NULL,
  finished_at      INTEGER
);
-- 1ユーザにつき、処理中（reserved）のリクエストは1件まで
CREATE UNIQUE INDEX chat_requests_one_inflight ON chat_requests(user_id) WHERE status = 'reserved';
```

- `chat_requests` は CLAUDE.md 5.4章のログ要件（ユーザ ID、時刻、使用トークン数、状態）も兼ねます。本文は持ちません。
- 返金・チャージバックで残高がマイナスになる場合の扱い（5.1章）は、マイルストーン5で決めます。`CHECK (balance >= 0)` を外す必要が出たら、そのときにマイグレーションで対応します。

---

## 3. クレジットの流れ

### 3.1 予約（LLM を呼ぶ前。1回の batch）

```
batch([
  INSERT INTO chat_requests (id, user_id, status='reserved', charged=1, lease_expires_at=now+90s, ...),
  UPDATE credit_balances SET balance = balance - 1 WHERE user_id = ?,      -- 足りなければ CHECK 違反
  INSERT INTO credit_ledger (user_id, delta=-1, reason='chat_reserve', ref=<request id>)
])
```

次のどれかに当たれば制約違反になり、**全体がロールバックされます**（何も引かれない）。

| 失敗の原因 | 当たる制約 | クライアントへの応答 |
|---|---|---|
| 同じ冪等キーの再送 | `chat_requests` の主キー | `409 duplicate_request` |
| 同じユーザの処理が実行中 | `chat_requests_one_inflight` | `409 busy` |
| 残高不足 | `credit_balances` の CHECK | `402 insufficient_credits` |

どの制約に当たったかは、エラーメッセージの文字列では判定しません。失敗したあとに読み取りクエリで原因を調べます。

- **管理者**は残高を引かず（`charged=0`、台帳にも書かない）、`chat_requests` の行だけ作ります。こうすると、同時実行1つまでの制限と使用量のログは管理者にも効きます。日次予算のキルスイッチ（マイルストーン6）も管理者に適用します。
- 管理者かどうかは、**セッションから引いた DB の `users.role` だけ**で判定します。リクエストのヘッダや本文は見ません。

### 3.2 確定（LLM の応答が終わったあと）

| 結果 | 扱い | 処理 |
|---|---|---|
| 正常終了、`max_tokens` で打ち切り | 消費 | `status='completed'` にする |
| クライアントが途中で切断 | 消費（それまでの出力トークンは課金済みのため） | `completed` |
| **refusal** | **返却**（決定済み） | 下の返却の batch |
| 上流のエラー（混雑・タイムアウト・5xx） | **返却**（決定） | 同上 |
| カナリアで差し止め | **消費**（決定。攻撃のコストを攻撃者に負わせる） | `completed` |

返却の batch（実装時に補強した形）：

```
token = <この試行ごとのランダム値>
batch([
  UPDATE chat_requests SET status='refunded', finalize_token=token, ... WHERE id = ? AND status = 'reserved',
  INSERT INTO credit_ledger (delta=+charged, reason='chat_refund', ref=<request id>)
    SELECT ... FROM chat_requests WHERE id = ? AND finalize_token = token AND charged > 0,
  UPDATE credit_balances SET balance = balance + charged
    WHERE user_id = (SELECT user_id FROM chat_requests WHERE id = ? AND finalize_token = token AND charged > 0)
])
```

D1 では、一致しない `UPDATE` はエラーにならず、batch もロールバックされません。そのため、1文目が空振りしても（すでに確定・返却済みでも）後ろの文が走ってしまう、という競合が起こりえます。
そこで、1文目で書き込んだ `finalize_token` が一致するときだけ、2文目と3文目が行に当たるようにしています。確定（`completeChat`）も同じく `status='reserved'` を条件にして `finalize_token` を書くので、確定と返却が同時に走っても、状態を変えられるのはどちらか一方だけです。
台帳の `UNIQUE (reason, ref)` は、二重返却を防ぐ予備の防御として残しています。

### 3.3 Worker が途中で落ちた場合

予約には `lease_expires_at`（90秒。LLM のタイムアウト30秒×リトライ分の余裕）を持たせます。
同じユーザの次の予約の前に、期限切れの `reserved` を「返却」として片付けます。落ちたのはこちらの都合なので、ユーザには返します。

### 3.4 台帳と残高の整合

`SELECT SUM(delta) FROM credit_ledger WHERE user_id = ?` が `credit_balances.balance` と常に一致することを、テストで不変条件として確認します。

---

## 4. 登録とログイン（マジックリンク）

### 4.1 流れ

1. **`POST /api/auth/login-link` `{ email }`**
   - 形式と長さ（254文字まで）を検証し、小文字にそろえる
   - 使い捨てメールのドメインなら拒否する（5章）
   - 同じメールアドレスへの発行は**15分に3回まで**に制限する（メール爆撃の防止。IP 単位の制限はマイルストーン6）
   - トークン（ランダム32バイト）を作り、ハッシュを保存してメールを送る
   - **応答は、登録済みかどうかに関係なく常に同じ**にする（「このアドレスは登録済みか」を探られないようにするため）
2. **メールのリンク**：`https://<origin>/auth/verify#token=...`
   - トークンを URL の `#` 以降に置き、サーバのアクセスログや Referer に残らないようにする
   - リンクを開いた先は静的ページで、「ログインする」ボタンを押すとトークンを POST する。**開いただけではトークンを消費しない**。メールのセキュリティ製品がリンクを先読みしても、ログインが失敗しないようにするため
3. **`POST /api/auth/verify` `{ token }`**
   - 単一の SQL でトークンを消費する：`UPDATE login_tokens SET used_at=? WHERE token_hash=? AND used_at IS NULL AND expires_at>? RETURNING email`
   - 初回なら1回の batch で、ユーザ作成・認証手段の登録・残高の行の作成・**無償配布**をまとめて行う
   - セッションを作り、Cookie を設定する
4. **`POST /api/auth/logout`**：セッションを失効させる
5. **`GET /api/me`**：メールアドレス、残高を返す。role は返さない（画面に出す必要がないため）

### 4.2 セッションと Cookie

- `__Host-sid`、`HttpOnly`、`Secure`、`SameSite=Lax`、`Path=/`、30日（ログインのたびに新しいセッションを発行する）
- **CSRF 対策**：状態を変える API は、`Origin` ヘッダが自サイトのときだけ受け付ける（Hono 標準の `csrf` ミドルウェア）。加えて `Content-Type: application/json` を必須にする。

### 4.3 無償配布

- メール認証が済んで、ユーザを作るときに**10クレジット**（設定値）を配る。
- 冪等キーは「正規化したメールアドレスのハッシュ」にする。退会と再登録を繰り返しても、2回目は配らない。
  - 正規化：小文字化し、`+` 以降を除き、Gmail（`gmail.com` / `googlemail.com`）ではドットも除く。正規化は配布の判定にだけ使い、ログインには使わない。

---

## 5. 使い捨てメールの拒否

公開されているドメイン一覧（例：GitHub の `disposable-email-domains`）を、データファイルとしてリポジトリに取り込みます。

- 取り込みは承認済み。ライセンスと更新頻度は、取り込む前に確認して報告する。
- 一覧は完全ではないので、Turnstile と IP 単位の登録制限（マイルストーン6）と組み合わせて使う前提です。

---

## 6. 会話履歴の署名との関係

マイルストーン3の HMAC 署名に **ユーザ ID を含めます**（形式は `v2`）。あるユーザの署名つき履歴を、別のユーザが流用できないようにするためです。

- 署名の対象は `JSON.stringify(['v2', userId, user発言, assistant発言])`（発言は正規化したもの）。JSON 配列にするのは、区切りをずらした組（`"ab"+"c"` と `"a"+"bc"`）を別物として扱うためです。
- `v1` の署名は受け付けません。M3 の時点ではまだ公開していないため、移行期間は設けていません。

---

## 7. メール送信サービス

| 案 | 長所 | 短所 |
|---|---|---|
| **Cloudflare Email Service（推奨候補）** | 追加の契約先が増えない。API キーが不要（バインディング）。DKIM・SPF のレコードを自動で設定してくれる。`wrangler dev` では実際に送らずログに出す | **ベータ**。任意の宛先に送るには **Workers Paid プランが必要**。月3,000通まで込みで、超過は1,000通あたり $0.35。送信ドメインを Cloudflare アカウントに登録する必要がある |
| Resend | 無料枠がある（月3,000通・1日100通）。実績が多い | 契約先と API キーが1つ増える。ドメインの検証が必要 |

**決定：マイルストーン4では送信サービスを決めず、送信部分をインタフェースにして「開発用（リンクをログに出すだけ）」の実装で進める。** 実際の選定は公開前（マイルストーン9）に行う。ユーザの意向では Amazon SES が有力（選定時に、Workers からの送信方法・料金・サンドボックス解除の手続きを確認する）。
理由は2つです。ローカル開発では実際に送る必要がないこと。そして、Cloudflare Email Service がベータで、公開時点の提供状況を見てから決めたほうが確実なこと。
トレードオフ：実際にメールが届くかの確認は、選定まで後回しになります。

---

## 8. テスト（優先度の高いもの）

1. **並行処理**：残高1のユーザが同時に5件送っても、成功は1件だけで、残高がマイナスにならない
2. **冪等性**：同じ冪等キーの再送では二重に引かれない。返却を2回走らせても、返却は1回だけ
3. **不変条件**：どの操作のあとでも、台帳の合計と残高が一致する
4. **管理者**：ヘッダや本文で role を申告しても昇格しない。管理者は残高が減らないが、同時実行の制限は受ける
5. **トークン**：単一使用（同時に2回 verify しても、成功は1回だけ）、期限切れ、他人のトークン
6. **セッション**：失効後と期限切れ後は使えない。Cookie の属性
7. **CSRF**：`Origin` が違う POST を拒否する
8. **リースの回収**：期限切れの予約は返却され、次の予約ができる
9. **無償配布**：同じメールアドレス（`+` 付きや Gmail のドット違いを含む）では2回配らない

---

## 9. 実装の分け方と規模

依存パッケージの追加は不要です（Web Crypto、Hono の標準ミドルウェア、D1 バインディングで足りる）。

| 単位 | 内容 | 見込み（テスト込み） |
|---|---|---|
| 4a | D1 のスキーマ、マイグレーション、クレジット台帳（予約・確定・返却・リースの回収） | 約500行 |
| 4b | マジックリンク、セッション、CSRF、無償配布、使い捨てメールの拒否、開発用メーラ | 約600行 |
| 4c | チャットへの組み込み（認証必須化、予約と確定、署名 v2、`DEV_UNAUTHENTICATED_CHAT` の廃止）と、最小限のログイン画面 | 約400行 |

合計は1,000行を超える見込みなので、グローバルルールに従い、**承認後に Plan モードで 4a〜4c の実装計画を立ててから**着手します。

D1 はローカルだけで使います。Cloudflare 上にデータベースを作る操作（`wrangler d1 create`）は、公開準備まで行いません。`wrangler.jsonc` の `database_id` に仮の値を入れてローカルで動くかどうかは、実装時に確認します（**未確認**）。
