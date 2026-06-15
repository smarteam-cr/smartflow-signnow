export interface RetryOptions {
  /** Reintentos además del intento inicial. Default 3. */
  retries?: number;
  /** Base del backoff exponencial en ms (delay = baseDelayMs * 2^intento). Default 200. */
  baseDelayMs?: number;
  /** Implementación de fetch (inyectable para tests). Default: global fetch. */
  fetchImpl?: typeof fetch;
  /** Función de espera (inyectable para tests). Default: setTimeout. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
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

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, init);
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
