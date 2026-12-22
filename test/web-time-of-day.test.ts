import { afterEach, describe, expect, it, vi } from 'vitest';
import { type TimeOfDay, timeOfDay, watchTimeOfDay } from '../web/lib/time-of-day';

// ローカル時刻で作るので、実行環境のタイムゾーンに結果が左右されない
const at = (hour: number, minute: number, second = 0, day = 22) => new Date(2026, 11, day, hour, minute, second);

describe('昼夜の判定', () => {
  it.each<[string, Date, TimeOfDay]>([
    ['5:59', at(5, 59), 'night'],
    ['5:59:59', at(5, 59, 59), 'night'],
    ['6:00', at(6, 0), 'day'],
    ['12:00', at(12, 0), 'day'],
    ['17:59', at(17, 59), 'day'],
    ['17:59:59', at(17, 59, 59), 'day'],
    ['18:00', at(18, 0), 'night'],
    ['23:59', at(23, 59), 'night'],
    ['翌日の 0:00', at(0, 0, 0, 23), 'night'],
  ])('%s は %s', (_label, date, expected) => {
    expect(timeOfDay(date)).toBe(expected);
  });
});

describe('1分おきのチェック', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const watchFrom = (start: Date) => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
    const seen: TimeOfDay[] = [];
    const check = watchTimeOfDay((value) => seen.push(value));
    return { seen, check };
  };

  it('起動時にすぐ反映し、開いたまま 18:00 を過ぎたら夜にする', () => {
    const { seen } = watchFrom(at(17, 59, 30));
    expect(seen).toEqual(['day']);
    vi.advanceTimersByTime(59_999);
    expect(seen).toEqual(['day']);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['day', 'night']);
  });

  it('日付をまたいで開いたままでも、6:00 に昼にする', () => {
    const { seen } = watchFrom(at(23, 59));
    vi.advanceTimersByTime(60_000);
    expect(seen.at(-1)).toBe('night');
    vi.advanceTimersByTime(6 * 60 * 60_000 - 60_000);
    expect(seen.at(-1)).toBe('night');
    vi.advanceTimersByTime(60_000);
    expect(seen.at(-1)).toBe('day');
  });

  it('返した関数で、待たずに確かめ直せる（タブに戻ったとき用）', () => {
    const { seen, check } = watchFrom(at(12, 0));
    vi.setSystemTime(at(20, 0));
    check();
    expect(seen).toEqual(['day', 'night']);
  });
});
