const token = document.querySelector<HTMLMetaElement>('meta[name="studio-token"]')?.content ?? "";

export class ApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { "content-type": "application/json", "x-studio-token": token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(j?.message ?? `Something went wrong (${res.status})`, j?.error ?? "error");
  return j as T;
}

export const get = <T = any>(p: string) => call<T>("GET", p);
export const post = <T = any>(p: string, b: unknown = {}) => call<T>("POST", p, b);
export const put = <T = any>(p: string, b: unknown) => call<T>("PUT", p, b);
