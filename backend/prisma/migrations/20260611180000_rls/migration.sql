-- Función helper: el tenant actual de la sesión/transacción
CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_tenant', true), '')::uuid
$$;

-- connections
ALTER TABLE connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON connections
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- template_configs
ALTER TABLE template_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON template_configs
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- field_mappings
ALTER TABLE field_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON field_mappings
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- template_roles
ALTER TABLE template_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON template_roles
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- signing_jobs
ALTER TABLE signing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE signing_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON signing_jobs
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- job_signers
ALTER TABLE job_signers ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_signers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_signers
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- signed_documents
ALTER TABLE signed_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE signed_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON signed_documents
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- audit_log
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- webhook_events: tenant_id es NULLABLE (puede llegar antes de resolver el tenant)
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_events
  USING (tenant_id = current_tenant_id() OR tenant_id IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() OR tenant_id IS NULL);
