import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Provider } from "@prisma/client";
import IORedis from "ioredis";
import { prisma } from "../db/client.js";
import { getEnv } from "../config/env.js";
import { saveConnection, getConnection } from "../connections/connections-repo.js";
import { ensureSignNowAccessToken } from "./token-manager.js";
import type { SignNowOAuthResult } from "./signnow-auth.js";

describe("ensureSignNowAccessToken", () => {
  let redis: IORedis;
  let tenantFresh: string;
  let tenantStale: string;
  let tenantForce: string;

  beforeAll(async () => {
    redis = new IORedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
    const f = await prisma.tenant.create({ data: { name: "Tok Fresh" } });
    const s = await prisma.tenant.create({ data: { name: "Tok Stale" } });
    tenantFresh = f.id;
    tenantStale = s.id;

    await saveConnection(tenantFresh, Provider.SIGNNOW, {
      accessToken: "fresh-access",
      refreshToken: "fresh-refresh",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000), // dentro de 1h
      scopes: "*",
    });
    await saveConnection(tenantStale, Provider.SIGNNOW, {
      accessToken: "stale-access",
      refreshToken: "stale-refresh",
      expiresAt: new Date(Date.now() - 1000), // ya vencido
      scopes: "*",
    });
    const fr = await prisma.tenant.create({ data: { name: "Tok Force" } });
    tenantForce = fr.id;
    await saveConnection(tenantForce, Provider.SIGNNOW, {
      accessToken: "force-access",
      refreshToken: "force-refresh",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000), // vigente
      scopes: "*",
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({
      where: { id: { in: [tenantFresh, tenantStale, tenantForce] } },
    });
    await redis.quit();
    await prisma.$disconnect();
  });

  it("devuelve el token vigente sin refrescar", async () => {
    const refresh = vi.fn();
    const token = await ensureSignNowAccessToken({ tenantId: tenantFresh, redis, refresh });
    expect(token).toBe("fresh-access");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refresca cuando el token está vencido y persiste el nuevo", async () => {
    const refresh = vi.fn(
      async (rt: string): Promise<SignNowOAuthResult> => ({
        accessToken: "nuevo-access",
        refreshToken: "nuevo-refresh",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        scope: "*",
      })
    );
    const token = await ensureSignNowAccessToken({ tenantId: tenantStale, redis, refresh });
    expect(token).toBe("nuevo-access");
    expect(refresh).toHaveBeenCalledWith("stale-refresh");

    const stored = await getConnection(tenantStale, Provider.SIGNNOW);
    expect(stored!.accessToken).toBe("nuevo-access");
    expect(stored!.refreshToken).toBe("nuevo-refresh");
  });

  it("con forceRefresh refresca aunque el token siga vigente", async () => {
    const refresh = vi.fn(
      async (): Promise<SignNowOAuthResult> => ({
        accessToken: "forzado-access",
        refreshToken: "forzado-refresh",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        scope: "*",
      })
    );
    const token = await ensureSignNowAccessToken({
      tenantId: tenantForce,
      redis,
      refresh,
      forceRefresh: true,
    });
    expect(token).toBe("forzado-access");
    expect(refresh).toHaveBeenCalledWith("force-refresh");
  });
});
