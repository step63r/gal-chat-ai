import { DEFAULT_CHARACTER, characters, stageAlt } from '../../src/config/characters';
import { DEFAULT_EMOTION, isEmotion } from '../../src/config/expressions';
import { greetings } from '../../src/config/greetings';
import { chatLimits } from '../../src/config/llm';
import { startBackdrop } from '../lib/backdrop';
import { resolveCharacter, saveCharacter } from '../lib/character-choice';
import { type ChatResult, sendChat } from '../lib/chat-client';
import { byId, fetchMe, link, postJson } from '../lib/dom';
import { createExpressionView } from '../lib/expression';
import { type HistoryStore, createHistoryStore } from '../lib/history';
import { type Retention, type StorageLike, accountKeyFor, createRetention, isSameAccount } from '../lib/history-storage';
import { setupMenu } from '../lib/menu';
import { createVoiceButton, stopVoice } from '../lib/voice-player';

// 会話画面。返答もユーザの入力も、必ず textContent で描画する（HTML として解釈させない。付録B 14）。
// 残高やエラーの案内は、キャラのセリフではなくシステムのメッセージとして出す（CLAUDE.md 6章）

const balanceEl = byId('balance');
const messagesEl = byId<HTMLOListElement>('messages');
const messagesToggle = byId<HTMLButtonElement>('messages-toggle');
const form = byId<HTMLFormElement>('chat-form');
const input = byId<HTMLTextAreaElement>('message');
const counter = byId('counter');
const sendButton = byId<HTMLButtonElement>('send');
const logoutButton = byId<HTMLButtonElement>('logout');
const keepInput = byId<HTMLInputElement>('keep-history');
const keepStatus = byId('keep-status');
const historyNote = byId('history-note');
const clearButton = byId<HTMLButtonElement>('clear-history');

// アカウントが分かるまで、どの履歴を読むか決まらないので null
let account: { email: string; retention: Retention; history: HistoryStore } | null = null;
let sending = false;
// 1通目を送ったら消す話題の例と、答えを待っている「会話を残すか」のお知らせ
let topicsItem: HTMLLIElement | null = null;
let keepPrompt: HTMLLIElement | null = null;
// タッチ端末では、入力欄にフォーカスがあるとキーボードが画面を押し上げ、表情の変化が見えなくなる
const touchDevice = matchMedia('(pointer: coarse)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const chosen = resolveCharacter(location.search);
// 選ばれていなければ start() で選ぶ画面に移るので、それまでの仮の値
const characterId = chosen ?? DEFAULT_CHARACTER;
const character = characters[characterId];
const stageFirst = byId<HTMLImageElement>('stage-first');
if (chosen) {
  saveCharacter(chosen);
  // URL に相手を残して、再読み込みしてもタブごとの相手が変わらないようにする
  window.history.replaceState(null, '', `/chat?character=${chosen}`);
  stageFirst.alt = stageAlt(character);
  stageFirst.src = `${character.mediaPath}/${DEFAULT_EMOTION}.webp`;
  byId('character-name').textContent = character.name;
}
const expression = createExpressionView({
  character,
  first: stageFirst,
  second: byId<HTMLImageElement>('stage-second'),
  eyes: byId<HTMLImageElement>('stage-eyes'),
  mouth: byId<HTMLImageElement>('stage-mouth'),
  preload: (src) => {
    new Image().src = src;
  },
});

const syncMotion = () => expression.setMotionEnabled(!reducedMotion.matches && document.visibilityState === 'visible');

// 直近の返答の表情にする（再読み込みのあと、送信に失敗したあと、会話を消したあと）
const showLastEmotion = () => {
  expression.stopSpeaking();
  // 保存した値は書き換えられる可能性があるので、一覧にあるものだけを使う
  const last = account?.history.load().at(-1)?.emotion;
  void expression.show(isEmotion(last) ? last : DEFAULT_EMOTION);
};

// 会話の領域だけをスクロールする（ページ全体は動かさない）
const scrollToBottom = () => {
  messagesEl.scrollTop = messagesEl.scrollHeight;
};

const setMessagesOpen = (open: boolean) => {
  messagesEl.hidden = !open;
  messagesToggle.setAttribute('aria-expanded', String(open));
  messagesToggle.setAttribute('aria-label', open ? '会話を折りたたむ' : '会話を表示する');
  // 隠している間はスクロール位置を保てないので、開いたら最新に合わせる
  if (open) scrollToBottom();
};

const addMessage = (role: 'user' | 'assistant' | 'system', text: string): HTMLLIElement => {
  const li = document.createElement('li');
  li.className = `msg msg-${role}`;
  const label = document.createElement('span');
  label.className = 'visually-hidden';
  label.textContent = role === 'user' ? 'あなた：' : role === 'assistant' ? 'AI：' : 'お知らせ：';
  const body = document.createElement('span');
  body.className = 'msg-body';
  body.textContent = text;
  li.append(label, body);
  messagesEl.append(li);
  scrollToBottom();
  return li;
};

const addSystem = (text: string, extra?: HTMLElement): HTMLLIElement => {
  // 残高切れやエラーの案内を見落とさないように開く
  setMessagesOpen(true);
  const li = addMessage('system', text);
  if (extra) {
    li.append(' ', extra);
    // ボタンを足すと高くなるので、もう一度下まで送る
    scrollToBottom();
  }
  return li;
};

const actionButton = (text: string, onClick: () => void): HTMLButtonElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = text;
  button.addEventListener('click', onClick);
  return button;
};

// 押し間違いでクレジットを使わせないように、送らずに入力欄に入れるだけにする
const showTopics = (topics: readonly string[]) => {
  const li = document.createElement('li');
  li.className = 'msg-actions';
  li.append(
    ...topics.map((topic) =>
      actionButton(topic, () => {
        input.value = topic;
        updateCounter();
        if (!touchDevice.matches) input.focus();
      }),
    ),
  );
  messagesEl.append(li);
  topicsItem = li;
  scrollToBottom();
};

const addGreeting = (text: string) => {
  const voice = createVoiceButton(text, { onStart: expression.speakFor, onStop: expression.stopSpeaking });
  const li = addMessage('assistant', text);
  if (!voice) return;
  li.append(voice);
  // ボタンを足すと高くなるので、もう一度下まで送る
  scrollToBottom();
};

// あいさつは表示だけで、履歴には保存しない。会話を消したあとは履歴が空なので、「初めて」の文面になる
const renderHistory = () => {
  stopVoice();
  messagesEl.replaceChildren();
  topicsItem = null;
  keepPrompt = null;
  const messages = account?.history.load() ?? [];
  for (const m of messages) addMessage(m.role, m.content);
  const greeting = greetings[characterId];
  if (messages.length === 0) {
    addGreeting(greeting.first);
    showTopics(greeting.topics);
  } else {
    addGreeting(greeting.returning);
  }
  showLastEmotion();
};

const refreshBalance = async () => {
  try {
    const me = await fetchMe();
    if (!me) {
      location.replace('/login');
      return;
    }
    balanceEl.textContent = `残高：${me.balance} クレジット`;
  } catch {
    balanceEl.textContent = '残高：取得できませんでした';
  }
};

const updateCounter = () => {
  counter.textContent = `${input.value.length} / ${chatLimits.maxInputChars}`;
  // 上限が近いときだけ出す。場所は空けたままにして、送信ボタンの位置を動かさない
  counter.classList.toggle('is-quiet', input.value.length <= chatLimits.maxInputChars * 0.8);
};

const setSending = (value: boolean) => {
  sending = value;
  sendButton.disabled = value;
  // 受信中に消すと、返答の保存で一部が戻るため
  clearButton.disabled = value;
  input.readOnly = value;
};

const KEEP_FAILED = 'このブラウザでは、設定を変えられませんでした。';

const closeKeepPrompt = () => {
  keepPrompt?.remove();
  keepPrompt = null;
};

const answerKeepPrompt = (keep: boolean) => {
  if (!account) return;
  const ok = account.retention.setKeep(keep);
  account.retention.markKeepAsked();
  closeKeepPrompt();
  keepStatus.textContent = ok ? '' : KEEP_FAILED;
  if (!ok) addSystem(KEEP_FAILED);
  syncKeepUi();
};

const askKeep = () => {
  if (!account || account.retention.isKeep() || account.retention.wasKeepAsked()) return;
  const actions = document.createElement('div');
  actions.className = 'msg-actions';
  actions.append(
    actionButton('残す', () => answerKeepPrompt(true)),
    actionButton('残さない', () => answerKeepPrompt(false)),
  );
  keepPrompt = addSystem(
    'この端末に会話を残すと、次に開いたときも続きから話せます。共用の端末では、残さないでください。',
    actions,
  );
};

const httpErrorMessage = (status: number, error?: string): string => {
  if (status === 402) return 'クレジットの残高がなくなりました。続けるには、クレジットを追加してください。';
  if (status === 409) return '前のメッセージを処理しています。少し待ってから送ってください。';
  if (status === 429) {
    return error === 'daily_limit'
      ? '今日はたくさん話したので、会話の上限に達しました。時間をおいてから話しかけてください。'
      : '短い時間に送信が多すぎます。少し時間をおいてください。';
  }
  if (status === 503 && error === 'service_paused') return '現在、会話の受付を一時的に停止しています。時間をおいて試してください。';
  if (status === 400 && error === 'message_too_long') return `メッセージは ${chatLimits.maxInputChars} 文字までです。`;
  if (status === 400 && error === 'empty_message') return 'メッセージが空です。';
  return 'エラーが発生しました。時間をおいて試してください。';
};

const streamErrorMessage = (code: string): string =>
  code === 'busy'
    ? '混み合っていて返答できませんでした。少し時間をおいて送り直してください。クレジットは戻しています。'
    : code === 'timeout'
      ? '返答に時間がかかりすぎたため、中断しました。クレジットは戻しています。'
      : code === 'interrupted'
        ? '通信が途中で切れました。残高を確認してから、送り直してください。'
        : '返答できませんでした。時間をおいて送り直してください。クレジットは戻しています。';

/** 送れなかったときは、入力した文を入力欄に戻して、送り直せるようにする */
const handleFailure = async (message: string, userLi: HTMLLIElement, replyLi: HTMLLIElement, result: ChatResult) => {
  replyLi.remove();
  userLi.remove();
  showLastEmotion();
  input.value = message;
  updateCounter();
  switch (result.kind) {
    case 'blocked':
      // 差し止めの理由（システムプロンプトとの一致など）は、攻撃の手がかりになるので出さない
      addSystem('この返答は表示できませんでした。別の話題で話しかけてみてください。');
      input.value = '';
      updateCounter();
      return;
    case 'stream_error':
      addSystem(streamErrorMessage(result.code));
      return;
    case 'network_error':
      addSystem('通信に失敗しました。接続を確認してから送り直してください。');
      return;
    case 'http_error':
      if (result.status === 401) {
        location.replace('/login');
        return;
      }
      if (result.status === 400 && result.error === 'invalid_history_signature') {
        // 別のアカウントでログインし直したときなど。履歴を送れないので、会話を新しく始める
        // 別のタブで別のアカウントになっていた場合は、この画面の持ち主の履歴を消さない
        if (!account || !(await isSameAccount(fetchMe, account.email))) {
          location.reload();
          return;
        }
        account.history.clear();
        renderHistory();
        addSystem('前の会話を引き継げなかったため、会話を新しく始めました。');
        return;
      }
      if (result.status === 402) {
        addSystem(httpErrorMessage(result.status, result.error), link('/billing/', 'クレジットのページへ'));
        return;
      }
      addSystem(httpErrorMessage(result.status, result.error));
      return;
    case 'done':
      return;
  }
};

const send = async () => {
  const message = input.value.trim();
  const current = account;
  if (!current || sending || message.length === 0) return;
  if (message.length > chatLimits.maxInputChars) {
    addSystem(httpErrorMessage(400, 'message_too_long'));
    return;
  }
  stopVoice();
  setSending(true);
  // 折りたたんだままだと返答が読めないので、送るときは開く
  setMessagesOpen(true);
  topicsItem?.remove();
  topicsItem = null;
  // 送信ボタンを押しても入力欄のフォーカスが残るブラウザがあるので、明示的に外してキーボードを閉じる
  if (touchDevice.matches) input.blur();
  const userLi = addMessage('user', message);
  const replyLi = addMessage('assistant', '…');
  replyLi.classList.add('pending');
  const replyBody = replyLi.querySelector('.msg-body') as HTMLElement;
  input.value = '';
  updateCounter();

  let received = '';
  try {
    const result = await sendChat({
      message,
      character: characterId,
      history: current.history.forRequest(),
      requestId: crypto.randomUUID(),
      onEmotion: (emotion) => void expression.show(emotion),
      onDelta: (text) => {
        received += text;
        expression.speak(text.length);
        replyBody.textContent = received;
        replyLi.classList.remove('pending');
        scrollToBottom();
      },
    });

    if (result.kind !== 'done') {
      await handleFailure(message, userLi, replyLi, result);
      return;
    }
    if (result.text.length === 0) {
      replyLi.remove();
      addSystem('この内容には返答できませんでした。クレジットは戻しています。');
      showLastEmotion();
      return;
    }
    replyBody.textContent = result.text;
    // タグのない返答では、前の表情を引きずらない
    void expression.show(result.emotion ?? DEFAULT_EMOTION);
    replyLi.classList.remove('pending');
    // 別のタブでのログアウトやアカウントの切り替えのあとに、書き戻したり混ぜたりしない
    let savedFirstReply = false;
    if (result.sig && (await isSameAccount(fetchMe, current.email))) {
      const wasEmpty = current.history.load().length === 0;
      current.history.appendTurn(message, result.text, result.sig, result.emotion);
      // 保存領域が使えないブラウザでは何も残らないので、保存できたことを読んで確かめる
      savedFirstReply = wasEmpty && current.history.load().length > 0;
    }
    if (result.stopReason === 'refusal') addSystem('返答が途中で止まりました。クレジットは戻しています。');
    // 会話の途中には割り込まないように、最初の返答のあとだけ聞く
    if (savedFirstReply) askKeep();
  } finally {
    setSending(false);
    void refreshBalance();
    if (!touchDevice.matches) input.focus();
  }
};

messagesToggle.addEventListener('click', () => setMessagesOpen(Boolean(messagesEl.hidden)));

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  void send();
});

input.addEventListener('input', updateCounter);
input.addEventListener('keydown', (ev) => {
  // Enter だけでは送らない（日本語入力の確定の Enter で誤って送らないため）
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && !ev.isComposing) {
    ev.preventDefault();
    void send();
  }
});

// 保存が禁止されたブラウザでは、localStorage を参照するだけで例外になる
const storageOf = (get: () => Storage): StorageLike => {
  try {
    return get();
  } catch {
    const unavailable = () => {
      throw new Error('storage unavailable');
    };
    return { getItem: () => null, setItem: unavailable, removeItem: () => {} };
  }
};

const syncKeepUi = () => {
  if (!account) return;
  const keep = account.retention.isKeep();
  keepInput.checked = keep;
  historyNote.textContent = keep
    ? '会話は、この端末に残ります。ログアウトするか「会話を消す」で消えます。'
    : '会話は、このタブを閉じるかログアウトすると消えます。';
};

keepInput.addEventListener('change', () => {
  const ok = account?.retention.setKeep(keepInput.checked) ?? false;
  keepStatus.textContent = ok ? '' : KEEP_FAILED;
  // メニューで選んだあとに、同じことを聞かない
  account?.retention.markKeepAsked();
  closeKeepPrompt();
  syncKeepUi();
});

// 別のタブで切り替えた内容を、開くたびに反映する
byId('menu-button').addEventListener('click', syncKeepUi);

clearButton.addEventListener('click', () => {
  if (!account || !confirm(`${character.name}との会話を消します。元に戻せません。よろしいですか？`)) return;
  account.retention.clearCurrent();
  renderHistory();
});

logoutButton.addEventListener('click', async () => {
  if (account?.retention.isKeep() && !confirm('ログアウトすると、この端末に残した会話も消えます。ログアウトしますか？')) {
    return;
  }
  logoutButton.disabled = true;
  account?.retention.clearAll();
  try {
    await postJson('/api/auth/logout', {});
  } finally {
    location.replace('/login');
  }
});

const start = async () => {
  setSending(true);
  logoutButton.disabled = true;
  keepInput.disabled = true;
  try {
    const me = await fetchMe();
    if (!me) {
      location.replace('/login');
      return;
    }
    if (!chosen) {
      location.replace('/characters');
      return;
    }
    balanceEl.textContent = `残高：${me.balance} クレジット`;
    const session = storageOf(() => sessionStorage);
    // アカウントで分ける前のキー。持ち主が分からないので引き継がない
    try {
      session.removeItem('chat:v1');
    } catch {
      // 消せなくても、読まないので害はない
    }
    const local = storageOf(() => localStorage);
    const retention = createRetention({ session, local }, await accountKeyFor(me.email), characterId);
    retention.removeLegacy();
    account = { email: me.email, retention, history: createHistoryStore(retention.storage, retention.historyKey) };
  } catch {
    addSystem('読み込みに失敗しました。再読み込みしてください。');
    return;
  }
  syncKeepUi();
  renderHistory();
  setSending(false);
  logoutButton.disabled = false;
  keepInput.disabled = false;
};

reducedMotion.addEventListener('change', syncMotion);
document.addEventListener('visibilitychange', syncMotion);
syncMotion();
startBackdrop(byId('backdrop'));
setupMenu();
updateCounter();
// タッチ端末には Ctrl キーがないので、送信のキー操作は案内しない
if (touchDevice.matches) input.placeholder = 'AI に話しかける';
void start();
