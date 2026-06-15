import { describe, it, expect, vi } from "vitest";
import { requestWithRetry } from "./request.js";

const noSleep = () => Promise.resolve();

function resp(status: number, body = ""): Response {
  return new Response(body, { status });
}

describe("requestWithRetry", () => {
  it("devuelve de inmediato cuando la respuesta es 200", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resp(200, "ok"));
    const res = await requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reintenta ante 429 y luego tiene éxito", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(resp(429))
      .mockResolvedValueOnce(resp(200, "ok"));
    const res = await requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("agota los reintentos ante 503 persistente y devuelve la última respuesta", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resp(503));
    const res = await requestWithRetry(
      "https://x.test/a",
      {},
      { fetchImpl, sleep: noSleep, retries: 2 }
    );
    expect(res.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // intento inicial + 2 reintentos
  });

  it("reintenta ante error de red y luego tiene éxito", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(resp(200, "ok"));
    const res = await requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("relanza el último error de red al agotar los reintentos", async () => {
    const err = new Error("ECONNRESET");
    const fetchImpl = vi.fn().mockRejectedValue(err);
    await expect(
      requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep, retries: 1 })
    ).rejects.toThrow("ECONNRESET");
    expect(fetchImpl).toHaveBeenCalledTimes(2); // intento inicial + 1 reintento
  });

  it("pasa un AbortSignal al fetch cuando se configura timeoutMs", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resp(200, "ok"));
    await requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep, timeoutMs: 50 });
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
