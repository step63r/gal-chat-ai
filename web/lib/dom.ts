// 画面の共通の小道具。文字列は必ず textContent で入れ、HTML として解釈させない（付録B 14）

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element: ${id}`);
  return el as T;
};

export const link = (href: string, text: string): HTMLAnchorElement => {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  return a;
};

export const postJson = (url: string, body: unknown): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

export interface Me {
  email: string;
  balance: number;
  userName?: string | null;
}

/** ログインしていなければ null */
export const fetchMe = async (): Promise<Me | null> => {
  const res = await fetch('/api/me');
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`me: ${res.status}`);
  return (await res.json()) as Me;
};
