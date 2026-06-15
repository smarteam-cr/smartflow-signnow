import type { Redis as IORedis } from "ioredis";
import { randomUUID } from "node:crypto";

export interface LockOptions {
  /** TTL del lock en ms (auto-expira si el proceso muere). Default 15000. */
  ttlMs?: number;
  /** Espera entre intentos de adquisición en ms. Default 100. */
  retryDelayMs?: number;
  /** Tiempo máximo total esperando el lock en ms. Default 15000. (0 = no espera: lanza si no lo adquiere de inmediato.) */
  maxWaitMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Libera solo si el valor del lock sigue siendo el nuestro (evita borrar el de otro).
const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end`;

/**
 * Ejecuta `fn` en exclusión mutua por tenant, usando un lock distribuido en Redis.
 * Serializa el refresh de tokens (de un solo uso) entre workers/procesos.
 * Caveat (MVP single-Redis): si fn() tarda más que ttlMs, el lock puede expirar a
 * mitad de trabajo y otro proceso podría entrar. Aceptable para el refresh (POST HTTP rápido).
 */
export async function withRefreshLock<T>(
  redis: IORedis,
  tenantId: string,
  fn: () => Promise<T>,
  opts: LockOptions = {}
): Promise<T> {
  const ttlMs = opts.ttlMs ?? 15000;
  const retryDelayMs = opts.retryDelayMs ?? 100;
  const maxWaitMs = opts.maxWaitMs ?? 15000;

  const key = `lock:refresh:${tenantId}`;
  const token = randomUUID();

  const deadline = Date.now() + maxWaitMs;
  let acquired = false;
  while (Date.now() < deadline) {
    const ok = await redis.set(key, token, "PX", ttlMs, "NX");
    if (ok === "OK") {
      acquired = true;
      break;
    }
    await sleep(retryDelayMs);
  }
  if (!acquired) {
    throw new Error(`No se pudo adquirir el lock de refresh para el tenant ${tenantId}`);
  }

  try {
    return await fn();
  } finally {
    // Liberación best-effort: si Redis está caído, el TTL expira el lock como fallback.
    // No relanzar aquí — un throw en finally enmascararía el error real de fn().
    await redis.eval(RELEASE_SCRIPT, 1, key, token).catch(() => {});
  }
}
