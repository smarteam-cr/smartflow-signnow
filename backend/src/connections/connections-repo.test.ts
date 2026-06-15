import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Provider } from "@prisma/client";
import { prisma } from "../db/client.js";
import { withTenant } from "../db/tenant-context.js";
import { saveConnection, getConnection } from "./connections-repo.js";

describe("connections-repo", () => {
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    const a = await prisma.tenant.create({ data: { name: "Conn Tenant A" } });
    const b = await prisma.tenant.create({ data: { name: "Conn Tenant B" } });
    tenantA = a.id;
    tenantB = b.id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await prisma.$disconnect();
  });

  it("roundtrip: guarda y recupera el token descifrado", async () => {
    await saveConnection(tenantA, Provider.SIGNNOW, {
      accessToken: "access-A",
      refreshToken: "refresh-A",
      expiresAt: new Date("2030-01-01T00:00:00Z"),
      scopes: "*",
    });
    const conn = await getConnection(tenantA, Provider.SIGNNOW);
    expect(conn).not.toBeNull();
    expect(conn!.accessToken).toBe("access-A");
    expect(conn!.refreshToken).toBe("refresh-A");
    expect(conn!.scopes).toBe("*");
  });

  it("lo persistido en la columna está cifrado (≠ plaintext)", async () => {
    await saveConnection(tenantA, Provider.SIGNNOW, {
      accessToken: "plaintext-secreto",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    const raw = await withTenant(tenantA, (tx) =>
      tx.connection.findUnique({
        where: { tenantId_provider: { tenantId: tenantA, provider: Provider.SIGNNOW } },
      })
    );
    expect(raw!.accessTokenEnc).not.toBe("plaintext-secreto");
    expect(raw!.accessTokenEnc).toBeTruthy();
  });

  it("upsert: vuelve a guardar el mismo (tenant, provider) sin duplicar", async () => {
    await saveConnection(tenantA, Provider.HUBSPOT, {
      accessToken: "v1",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    await saveConnection(tenantA, Provider.HUBSPOT, {
      accessToken: "v2",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    const conn = await getConnection(tenantA, Provider.HUBSPOT);
    expect(conn!.accessToken).toBe("v2");
  });

  it("aislamiento: cada tenant ve solo su propio token (RLS)", async () => {
    await saveConnection(tenantA, Provider.SIGNNOW, {
      accessToken: "token-A",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    await saveConnection(tenantB, Provider.SIGNNOW, {
      accessToken: "token-B",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    const connA = await getConnection(tenantA, Provider.SIGNNOW);
    const connB = await getConnection(tenantB, Provider.SIGNNOW);
    expect(connA!.accessToken).toBe("token-A");
    expect(connB!.accessToken).toBe("token-B");
  });
});
