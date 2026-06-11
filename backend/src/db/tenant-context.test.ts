import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "./client.js";
import { withTenant } from "./tenant-context.js";

describe("RLS / withTenant", () => {
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    // tenants has NO RLS: insert directly
    const a = await prisma.tenant.create({ data: { name: "Tenant A" } });
    const b = await prisma.tenant.create({ data: { name: "Tenant B" } });
    tenantA = a.id;
    tenantB = b.id;

    await withTenant(tenantA, (tx) =>
      tx.templateConfig.create({ data: { tenantId: tenantA, signnowTemplateId: "tplA" } })
    );
    await withTenant(tenantB, (tx) =>
      tx.templateConfig.create({ data: { tenantId: tenantB, signnowTemplateId: "tplB" } })
    );
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await prisma.$disconnect();
  });

  it("bajo el contexto de A solo se ven las filas de A", async () => {
    const rows = await withTenant(tenantA, (tx) => tx.templateConfig.findMany());
    expect(rows).toHaveLength(1);
    expect(rows[0].signnowTemplateId).toBe("tplA");
  });

  it("el contexto de B no ve las filas de A", async () => {
    const rows = await withTenant(tenantB, (tx) => tx.templateConfig.findMany());
    expect(rows.every((r) => r.tenantId === tenantB)).toBe(true);
    expect(rows.find((r) => r.signnowTemplateId === "tplA")).toBeUndefined();
  });

  it("escribir con tenant_id de otro tenant es bloqueado por WITH CHECK", async () => {
    await expect(
      withTenant(tenantA, (tx) =>
        tx.templateConfig.create({ data: { tenantId: tenantB, signnowTemplateId: "hack" } })
      )
    ).rejects.toThrow();
  });

  it("withTenant rechaza un tenantId que no es UUID (evita error de cast/DoS)", async () => {
    await expect(withTenant("not-a-uuid", async () => null)).rejects.toThrow();
  });
});
