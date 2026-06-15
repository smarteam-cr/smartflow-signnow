import { describe, it, expect, beforeAll, afterAll } from "vitest";
import IORedis from "ioredis";
import { getEnv } from "../config/env.js";
import { withRefreshLock } from "./refresh-lock.js";

describe("withRefreshLock", () => {
  let redis: IORedis;

  beforeAll(() => {
    redis = new IORedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
  });

  afterAll(async () => {
    await redis.quit();
  });

  it("serializa dos secciones críticas concurrentes sobre el mismo tenant", async () => {
    const tenant = "lock-tenant-1";
    const events: string[] = [];

    async function critical(label: string) {
      return withRefreshLock(redis, tenant, async () => {
        events.push(`${label}-start`);
        await new Promise((r) => setTimeout(r, 50));
        events.push(`${label}-end`);
      });
    }

    await Promise.all([critical("A"), critical("B")]);

    // No deben intercalarse: cada start va seguido de su propio end.
    expect(events).toHaveLength(4);
    expect(events[0].endsWith("-start")).toBe(true);
    expect(events[1]).toBe(events[0].replace("-start", "-end"));
    expect(events[2].endsWith("-start")).toBe(true);
    expect(events[3]).toBe(events[2].replace("-start", "-end"));
  });

  it("devuelve el valor de la función y libera el lock", async () => {
    const tenant = "lock-tenant-2";
    const result = await withRefreshLock(redis, tenant, async () => 42);
    expect(result).toBe(42);
    // El lock quedó libre: una segunda adquisición funciona.
    const again = await withRefreshLock(redis, tenant, async () => "ok");
    expect(again).toBe("ok");
  });

  it("libera el lock aunque la función lance", async () => {
    const tenant = "lock-tenant-3";
    await expect(
      withRefreshLock(redis, tenant, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    const after = await withRefreshLock(redis, tenant, async () => "libre");
    expect(after).toBe("libre");
  });

  it("lanza si no puede adquirir el lock antes del deadline", async () => {
    const tenant = "lock-tenant-4";
    // Un holder mantiene el lock 500ms.
    const holder = withRefreshLock(
      redis,
      tenant,
      () => new Promise<void>((r) => setTimeout(r, 500))
    );
    // Un contendiente con presupuesto de espera corto debe rendirse y lanzar.
    await expect(
      withRefreshLock(redis, tenant, async () => "no-deberia", {
        maxWaitMs: 150,
        retryDelayMs: 50,
      })
    ).rejects.toThrow(/lock de refresh/);
    await holder; // dejar que el holder termine y libere limpio
  });
});
