import { requestWithRetry, type RetryOptions } from "../http/request.js";

export interface HubSpotDeal {
  id: string;
  properties: Record<string, string>;
}

export interface HubSpotClientOptions {
  baseUrl: string;
  /** Token de app privada (Bearer fijo). */
  token: string;
  retry?: RetryOptions;
}

export class HubSpotClient {
  constructor(private readonly opts: HubSpotClientOptions) {}

  /**
   * Lee un deal y sus propiedades. `properties` vacío → HubSpot devuelve los
   * campos por defecto del objeto.
   */
  async getDeal(dealId: string, properties: string[]): Promise<HubSpotDeal> {
    const query = new URLSearchParams({ properties: properties.join(",") }).toString();
    const url = `${this.opts.baseUrl}/crm/v3/objects/deals/${dealId}?${query}`;

    const res = await requestWithRetry(
      url,
      { method: "GET", headers: { Authorization: `Bearer ${this.opts.token}` } },
      this.opts.retry
    );

    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(`HubSpot GET deal ${dealId} falló (${res.status}): ${text}`);
    }

    const data = (await res.json()) as { id: string; properties?: Record<string, string> };
    return { id: data.id, properties: data.properties ?? {} };
  }
}
