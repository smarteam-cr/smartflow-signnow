-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DELETED');

-- AlterTable: tenants — add updated_at, convert status TEXT → TenantStatus enum
ALTER TABLE "tenants" ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "tenants"
  ALTER COLUMN "status" DROP DEFAULT,
  ALTER COLUMN "status" TYPE "TenantStatus" USING (
    CASE "status"
      WHEN 'suspended' THEN 'SUSPENDED'::"TenantStatus"
      WHEN 'deleted'   THEN 'DELETED'::"TenantStatus"
      ELSE                  'ACTIVE'::"TenantStatus"
    END
  ),
  ALTER COLUMN "status" SET DEFAULT 'ACTIVE'::"TenantStatus";

-- AlterTable: signed_documents — add updated_at
ALTER TABLE "signed_documents" ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex: template_configs unique (tenant_id, signnow_template_id)
CREATE UNIQUE INDEX "template_configs_tenant_id_signnow_template_id_key" ON "template_configs"("tenant_id", "signnow_template_id");

-- CreateIndex: field_mappings(template_config_id)
CREATE INDEX "field_mappings_template_config_id_idx" ON "field_mappings"("template_config_id");

-- CreateIndex: template_roles unique (template_config_id, role)
CREATE UNIQUE INDEX "template_roles_template_config_id_role_key" ON "template_roles"("template_config_id", "role");

-- CreateIndex: signing_jobs(tenant_id, status)
CREATE INDEX "signing_jobs_tenant_id_status_idx" ON "signing_jobs"("tenant_id", "status");

-- CreateIndex: signing_jobs(tenant_id, hubspot_object_id)
CREATE INDEX "signing_jobs_tenant_id_hubspot_object_id_idx" ON "signing_jobs"("tenant_id", "hubspot_object_id");

-- CreateIndex: signing_jobs(template_config_id)
CREATE INDEX "signing_jobs_template_config_id_idx" ON "signing_jobs"("template_config_id");

-- CreateIndex: job_signers(job_id)
CREATE INDEX "job_signers_job_id_idx" ON "job_signers"("job_id");

-- CreateIndex: webhook_events(tenant_id, processed_at)
CREATE INDEX "webhook_events_tenant_id_processed_at_idx" ON "webhook_events"("tenant_id", "processed_at");

-- CreateIndex: audit_log(tenant_id, created_at)
CREATE INDEX "audit_log_tenant_id_created_at_idx" ON "audit_log"("tenant_id", "created_at");

-- CreateIndex: audit_log(job_id)
CREATE INDEX "audit_log_job_id_idx" ON "audit_log"("job_id");
