import anego from '../../prompts/characters/anego.ja.txt';
import downer from '../../prompts/characters/downer.ja.txt';
import honne from '../../prompts/characters/honne.ja.txt';
import { normalizeLevel } from '../closeness/level';
import { type CharacterId, DEFAULT_CHARACTER } from '../config/characters';
import { personaConfig } from '../config/llm';

const USER_NAME_PLACEHOLDER = '{{user_name}}';
const CLOSENESS_PLACEHOLDER = '{{closeness_level}}';
// 1回の走査でまとめて置き換え、差し込んだ値の中の {{...}} が再び置き換わらないようにする
const PLACEHOLDER_PATTERN = /\{\{(user_name|closeness_level)\}\}/g;
const CANARY_PATTERN = /\[canary: ([A-Za-z0-9-]{16,})\]/;

const templates: Record<CharacterId, string> = { anego, downer, honne };

// 起動時に検証し、プロンプトファイルの編集ミスでカナリアや呼び名が抜けたまま動くのを防ぐ
const validate = (id: string, template: string): string => {
  const canary = CANARY_PATTERN.exec(template)?.[1];
  if (!canary) throw new Error(`system prompt has no canary: ${id}`);
  if (!template.includes(USER_NAME_PLACEHOLDER)) throw new Error(`system prompt has no user_name placeholder: ${id}`);
  if (!template.includes(CLOSENESS_PLACEHOLDER)) throw new Error(`system prompt has no closeness_level placeholder: ${id}`);
  return canary;
};
const canaries = new Set(Object.entries(templates).map(([id, template]) => validate(id, template)));
// 出力の検査は1つの値で行うので、ファイルごとに値が違うと漏洩を見逃す
if (canaries.size !== 1) throw new Error('system prompts have different canaries');

export const systemPromptCanary = [...canaries][0] as string;

// 呼び名はシステムプロンプトに埋め込まれる唯一のユーザ設定値なので、
// 改行・記号・括弧などを通さず、文字・数字・長音・中黒・空白だけを許す（5.3章）
const USER_NAME_ALLOWED = /^[\p{L}\p{N}ー・ ]+$/u;

export const isValidUserName = (name: string): boolean =>
  name.length > 0 &&
  name.length <= personaConfig.userNameMaxLength &&
  USER_NAME_ALLOWED.test(name) &&
  name.trim() === name;

export const renderSystemPrompt = (
  userName: string = personaConfig.defaultUserName,
  closenessLevel?: unknown,
  character: CharacterId = DEFAULT_CHARACTER,
): string => {
  if (!isValidUserName(userName)) throw new Error('invalid user name');
  const level = String(normalizeLevel(closenessLevel));
  return templates[character].replace(PLACEHOLDER_PATTERN, (_, key: string) => (key === 'user_name' ? userName : level));
};
