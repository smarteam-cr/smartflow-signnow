-- Cierra una fuga entre tenants: la política original de webhook_events permitía
-- `tenant_id IS NULL`, lo que dejaba a CUALQUIER tenant insertar y leer filas con
-- tenant_id NULL (pool compartido). Se reemplaza por aislamiento ESTRICTO.
--
-- La ingesta de webhooks ANTES de resolver el tenant se manejará en el módulo de
-- webhooks (fase posterior) con un camino privilegiado (rol con BYPASSRLS o función
-- SECURITY DEFINER que resuelve document_id -> tenant), NO con un escape NULL aquí.
DROP POLICY IF EXISTS tenant_isolation ON webhook_events;
CREATE POLICY tenant_isolation ON webhook_events
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());
