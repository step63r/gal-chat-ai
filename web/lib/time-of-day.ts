// 端末のローカル時刻による昼夜の判定。DOM を使わない形にして、テストできるようにする

export type TimeOfDay = 'day' | 'night';

const DAY_START_HOUR = 6;
const NIGHT_START_HOUR = 18;
const CHECK_INTERVAL_MS = 60_000;

export const timeOfDay = (date: Date): TimeOfDay => {
  const hour = date.getHours();
  return hour >= DAY_START_HOUR && hour < NIGHT_START_HOUR ? 'day' : 'night';
};

/** すぐに1回反映し、以後は1分おきに確かめる。戻り値は、待たずに確かめ直す関数 */
export const watchTimeOfDay = (apply: (value: TimeOfDay) => void, now: () => Date = () => new Date()) => {
  const check = () => apply(timeOfDay(now()));
  check();
  setInterval(check, CHECK_INTERVAL_MS);
  return check;
};
