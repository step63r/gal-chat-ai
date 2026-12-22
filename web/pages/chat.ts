import { DEFAULT_EMOTION, isEmotion } from '../../src/config/expressions';
import { chatLimits } from '../../src/config/llm';
import { startBackdrop } from '../lib/backdrop';
import { type ChatResult, sendChat } from '../lib/chat-client';
import { byId, fetchMe, link, postJson } from '../lib/dom';
import { createExpressionView } from '../lib/expression';
import { createHistoryStore } from '../lib/history';
import { setupMenu } from '../lib/menu';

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

const history = createHistoryStore(sessionStorage);
let sending = false;
// タッチ端末では、入力欄にフォーカスがあるとキーボードが画面を押し上げ、表情の変化が見えなくなる
const touchDevice = matchMedia('(pointer: coarse)');
const expression = createExpressionView(byId<HTMLImageElement>('stage-first'), byId<HTMLImageElement>('stage-second'));

// 直近の返答の表情にする（再読み込みのあと、送信に失敗したあと、会話を消したあと）
const showLastEmotion = () => {
  // 保存した値は書き換えられる可能性があるので、一覧にあるものだけを使う
  const last = history.load().at(-1)?.emotion;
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

const addSystem = (text: string, extra?: HTMLElement) => {
  // 残高切れやエラーの案内を見落とさないように開く
  setMessagesOpen(true);
  const li = addMessage('system', text);
  if (extra) li.append(' ', extra);
};

const renderHistory = () => {
  messagesEl.replaceChildren();
  for (const m of history.load()) addMessage(m.role, m.content);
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
};

const setSending = (value: boolean) => {
  sending = value;
  sendButton.disabled = value;
  input.readOnly = value;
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
const handleFailure = (message: string, userLi: HTMLLIElement, replyLi: HTMLLIElement, result: ChatResult) => {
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
        history.clear();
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
  if (sending || message.length === 0) return;
  if (message.length > chatLimits.maxInputChars) {
    addSystem(httpErrorMessage(400, 'message_too_long'));
    return;
  }
  setSending(true);
  // 折りたたんだままだと返答が読めないので、送るときは開く
  setMessagesOpen(true);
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
      history: history.forRequest(),
      requestId: crypto.randomUUID(),
      onEmotion: (emotion) => void expression.show(emotion),
      onDelta: (text) => {
        received += text;
        replyBody.textContent = received;
        replyLi.classList.remove('pending');
        scrollToBottom();
      },
    });

    if (result.kind !== 'done') {
      handleFailure(message, userLi, replyLi, result);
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
    if (result.sig) history.appendTurn(message, result.text, result.sig, result.emotion);
    if (result.stopReason === 'refusal') addSystem('返答が途中で止まりました。クレジットは戻しています。');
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

logoutButton.addEventListener('click', async () => {
  logoutButton.disabled = true;
  history.clear();
  try {
    await postJson('/api/auth/logout', {});
  } finally {
    location.replace('/login');
  }
});

startBackdrop(byId('backdrop'));
setupMenu();
renderHistory();
updateCounter();
void refreshBalance();
