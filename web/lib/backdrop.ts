import { watchTimeOfDay } from './time-of-day';

// 会話画面の背景の昼夜の切り替え。見た目（クロスフェードなど）は public/css/app.css が持つ

export const startBackdrop = (backdrop: HTMLElement) => {
  const check = watchTimeOfDay((value) => {
    backdrop.classList.toggle('is-night', value === 'night');
    if (backdrop.classList.contains('is-ready')) return;
    // 最初の表示はフェードさせない。昼夜の状態を反映させてから、トランジションを有効にする
    void backdrop.offsetWidth;
    backdrop.classList.add('is-ready');
  });
  // 裏に回ったタブではタイマーが遅らされるので、戻ったときにも確かめる
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
};
