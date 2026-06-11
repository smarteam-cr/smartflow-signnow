import { Prisma } from "@prisma/client";
import { prisma } from "./client.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Ejecuta `fn` dentro de una transacción con el contexto de tenant fijado.
 * `set_config(..., true)` lo limita a la transacción, por lo que las políticas
 * RLS basadas en current_tenant_id() filtran por este tenant.
 * Valida que tenantId sea un UUID antes de fijarlo (un valor no-UUID causaría
 * un ERROR de cast en cada query RLS — fail-closed pero ruidoso/DoS).
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (!UUID_RE.test(tenantId)) {
    throw new Error(`withTenant: tenantId no es un UUID válido: ${tenantId}`);
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.current_tenant', ${tenantId}, true)`;
    return fn(tx);
  });
}
