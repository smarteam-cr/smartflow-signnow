import { Redis as IORedis } from "ioredis";
import { Provider } from "@prisma/client";
import { getEnv } from "../config/env.js";
import { requireSignNowConfig, requireHubSpotConfig } from "../config/integrations.js";
import { prisma } from "../db/client.js";
import { saveConnection } from "../connections/connections-repo.js";
import { signnowPasswordGrant, signnowRefreshGrant } from "../signnow/signnow-auth.js";
import { ensureSignNowAccessToken } from "../signnow/token-manager.js";
import { SignNowClient } from "../signnow/signnow-client.js";
import { HubSpotClient } from "../hubspot/hubspot-client.js";

const DEMO_TENANT_NAME = "demo";

async function main(): Promise<void> {
  const sn = requireSignNowConfig();
  const hs = requireHubSpotConfig();
  const redis = new IORedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });

  try {
    // 1) Tenant demo (find-or-create; tenants no tiene RLS)
    const existing = await prisma.tenant.findFirst({ where: { name: DEMO_TENANT_NAME } });
    const tenant = existing ?? (await prisma.tenant.create({ data: { name: DEMO_TENANT_NAME } }));
    console.log(`• Tenant demo: ${tenant.id}`);

    // 2) SignNow: bootstrap por password grant → guardar tokens cifrados
    const bootstrap = await signnowPasswordGrant(sn);
    await saveConnection(tenant.id, Provider.SIGNNOW, {
      accessToken: bootstrap.accessToken,
      refreshToken: bootstrap.refreshToken,
      expiresAt: bootstrap.expiresAt,
      scopes: bootstrap.scope,
    });
    console.log("✔ SignNow conectado; tokens cifrados y guardados");

    const signnow = new SignNowClient({
      baseUrl: sn.baseUrl,
      getToken: (opts) =>
        ensureSignNowAccessToken({
          tenantId: tenant.id,
          redis,
          refresh: (refreshToken) =>
            signnowRefreshGrant({ baseUrl: sn.baseUrl, basicAuth: sn.basicAuth, refreshToken }),
          forceRefresh: opts?.forceRefresh,
        }),
    });

    const user = await signnow.getUser();
    console.log(`✔ Cuenta SignNow: ${user.email}`);

    const templates = await signnow.listTemplates();
    console.log(`✔ Plantillas SignNow (${templates.length}):`);
    for (const t of templates) console.log(`    - ${t.name} (${t.id})`);

    // 3) HubSpot: guardar token de app privada → leer un Deal real
    await saveConnection(tenant.id, Provider.HUBSPOT, {
      accessToken: hs.token,
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    const hubspot = new HubSpotClient({ baseUrl: hs.baseUrl, token: hs.token });
    const deal = await hubspot.getDeal(hs.dealId, ["dealname", "amount", "closedate"]);
    console.log(`✔ Deal HubSpot ${deal.id}:`);
    console.log(`    nombre: ${deal.properties.dealname ?? "(sin dealname)"}`);
    console.log(`    monto:  ${deal.properties.amount ?? "(sin amount)"}`);
    console.log(`    cierre: ${deal.properties.closedate ?? "(sin closedate)"}`);

    console.log(
      "\n✅ Demo Plan 2 OK: veo mis plantillas reales de SignNow y un deal real de HubSpot."
    );
  } finally {
    await redis.quit();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("❌ verify falló:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
