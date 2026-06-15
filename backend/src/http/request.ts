export interface RetryOptions {
  /** Reintentos además del intento inicial. Default 3. */
  retries?: number;
  /** Base del backoff exponencial en ms (delay = baseDelayMs * 2^intento). Default 200. */
  baseDelayMs?: number;
  /** Implementación de fetch (inyectable para tests). Default: global fetch. */
  fetchImpl?: typeof fetch;
  /** Función de espera (inyectable para tests). Default: setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Timeout por intento en ms vía AbortController. Default: sin timeout. */
  timeoutMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs?: number
): Promise<Response> {
  if (!timeoutMs) return fetchImpl(url, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === "function") timer.unref();
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * fetch con backoff exponencial ante 429/5xx y errores de red.
 * No lanza por status HTTP: devuelve la Response (el cliente decide qué hacer).
 * Sí relanza el último error de red si se agotan los reintentos.
 */
export async function requestWithRetry(
  url: string,
  init: RequestInit = {},
  opts: RetryOptions = {}
): Promise<Response> {
  const retries = opts.retries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 200;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const timeoutMs = opts.timeoutMs;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchWithTimeout(fetchImpl, url, init, timeoutMs);
      if (!isRetryableStatus(res.status) || attempt === retries) {
        return res;
      }
    } catch (err) {
      lastError = err;
      if (attempt === retries) break;
    }
    await sleep(baseDelayMs * 2 ** attempt);
  }
  // Solo se llega aquí tras romper el loop por un error de red en el último intento.
  throw lastError ?? new Error("requestWithRetry: se agotaron los reintentos");
}
