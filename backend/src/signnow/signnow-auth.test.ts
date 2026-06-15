import { describe, it, expect, vi } from "vitest";
import { signnowPasswordGrant, signnowRefreshGrant } from "./signnow-auth.js";

const noSleep = () => Promise.resolve();

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const tokenBody = {
  access_token: "acc-123",
  refresh_token: "ref-456",
  expires_in: 2592000,
  scope: "*",
};

describe("signnowPasswordGrant", () => {
  it("hace POST a /oauth2/token con Basic y grant_type=password", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp(tokenBody));
    const result = await signnowPasswordGrant(
      {
        baseUrl: "https://api-eval.signnow.com",
        basicAuth: "BASIC123",
        username: "u@e.com",
        password: "pw",
      },
      { fetchImpl, sleep: noSleep }
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api-eval.signnow.com/oauth2/token");
    expect((init as RequestInit).method).toBe("POST");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe("Basic BASIC123");
    const body = String((init as RequestInit).body);
    expect(body).toContain("grant_type=password");
    expect(body).toContain("username=u%40e.com");

    expect(result.accessToken).toBe("acc-123");
    expect(result.refreshToken).toBe("ref-456");
    expect(result.scope).toBe("*");
    const expectedMs = Date.now() + 2592000 * 1000;
    expect(result.expiresAt.getTime()).toBeGreaterThan(expectedMs - 5000);
    expect(result.expiresAt.getTime()).toBeLessThanOrEqual(expectedMs);
  });

  it("lanza con detalle si la respuesta no es ok", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ error: "invalid_grant" }, 401));
    await expect(
      signnowPasswordGrant(
        { baseUrl: "https://api-eval.signnow.com", basicAuth: "B", username: "u", password: "p" },
        { fetchImpl, sleep: noSleep }
      )
    ).rejects.toThrow(/SignNow.*401/);
  });
});

describe("signnowRefreshGrant", () => {
  it("hace POST con grant_type=refresh_token", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp(tokenBody));
    const result = await signnowRefreshGrant(
      { baseUrl: "https://api-eval.signnow.com", basicAuth: "B", refreshToken: "old-ref" },
      { fetchImpl, sleep: noSleep }
    );
    const body = String((fetchImpl.mock.calls[0][1] as RequestInit).body);
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh_token=old-ref");
    expect(result.accessToken).toBe("acc-123");
  });

  it("no reintenta ante 5xx (el refresh token es de un solo uso)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ error: "server" }, 503));
    await expect(
      signnowRefreshGrant(
        { baseUrl: "https://api-eval.signnow.com", basicAuth: "B", refreshToken: "r" },
        { fetchImpl, sleep: noSleep }
      )
    ).rejects.toThrow(/SignNow.*503/);
    expect(fetchImpl).toHaveBeenCalledTimes(1); // retries:0 → un solo intento
  });
});
