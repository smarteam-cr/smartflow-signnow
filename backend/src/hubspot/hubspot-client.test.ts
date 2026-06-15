import { describe, it, expect, vi } from "vitest";
import { HubSpotClient } from "./hubspot-client.js";

const noSleep = () => Promise.resolve();

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function clientWith(fetchImpl: ReturnType<typeof vi.fn>) {
  return new HubSpotClient({
    baseUrl: "https://api.hubapi.com",
    token: "pat-na1-abc",
    retry: { fetchImpl, sleep: noSleep },
  });
}

describe("HubSpotClient.getDeal", () => {
  it("hace GET con Bearer e incluye las properties pedidas en el query", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResp({ id: "777", properties: { dealname: "Mi Deal", amount: "1000" } })
    );
    const client = clientWith(fetchImpl);
    const deal = await client.getDeal("777", ["dealname", "amount"]);

    expect(deal.id).toBe("777");
    expect(deal.properties.dealname).toBe("Mi Deal");

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toContain("https://api.hubapi.com/crm/v3/objects/deals/777");
    expect(url).toContain("properties=dealname%2Camount");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer pat-na1-abc" });
  });

  it("lanza error claro si el deal no existe (404)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ message: "not found" }, 404));
    const client = clientWith(fetchImpl);
    await expect(client.getDeal("999", ["dealname"])).rejects.toThrow(/404/);
  });

  it("con properties vacío construye una url válida y aplica el fallback {}", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ id: "1" }));
    const client = clientWith(fetchImpl);
    const deal = await client.getDeal("1", []);
    expect(deal.id).toBe("1");
    expect(deal.properties).toEqual({}); // fallback ?? {}
    const [url] = fetchImpl.mock.calls[0];
    expect(url).toContain("properties="); // vacío pero presente
  });
});
