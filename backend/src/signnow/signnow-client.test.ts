import { describe, it, expect, vi } from "vitest";
import { SignNowClient } from "./signnow-client.js";

const noSleep = () => Promise.resolve();

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function clientWith(fetchImpl: ReturnType<typeof vi.fn>) {
  return new SignNowClient({
    baseUrl: "https://api-eval.signnow.com",
    getToken: async () => "tok-123",
    retry: { fetchImpl, sleep: noSleep },
  });
}

describe("SignNowClient.getUser", () => {
  it("hace GET /user con Bearer y devuelve el email", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ email: "me@signnow.com" }));
    const client = clientWith(fetchImpl);
    const user = await client.getUser();
    expect(user.email).toBe("me@signnow.com");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api-eval.signnow.com/user");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer tok-123" });
  });

  it("refresca el token y reintenta una vez ante un 401", async () => {
    const getToken = vi
      .fn()
      .mockResolvedValueOnce("tok-stale")
      .mockResolvedValueOnce("tok-fresh");
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResp({}, 401))
      .mockResolvedValueOnce(jsonResp({ email: "me@signnow.com" }));
    const client = new SignNowClient({
      baseUrl: "https://api-eval.signnow.com",
      getToken,
      retry: { fetchImpl, sleep: noSleep },
    });
    const user = await client.getUser();
    expect(user.email).toBe("me@signnow.com");
    expect(getToken).toHaveBeenNthCalledWith(1, undefined);
    expect(getToken).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("SignNowClient.listTemplates", () => {
  it("busca la carpeta Templates y devuelve sus plantillas", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResp({ folders: [{ id: "f-tpl", name: "Templates" }, { id: "f-doc", name: "Documents" }] })
      )
      .mockResolvedValueOnce(
        jsonResp({
          documents: [
            { id: "t1", document_name: "Contrato", template: true },
            { id: "d1", document_name: "No-plantilla", template: false },
          ],
        })
      );
    const client = clientWith(fetchImpl);
    const templates = await client.listTemplates();
    expect(templates).toEqual([{ id: "t1", name: "Contrato" }]);
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api-eval.signnow.com/user/folder");
    expect(fetchImpl.mock.calls[1][0]).toBe("https://api-eval.signnow.com/folder/f-tpl");
  });

  it("devuelve [] si no hay carpeta Templates", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ folders: [{ id: "f", name: "Documents" }] }));
    const client = clientWith(fetchImpl);
    expect(await client.listTemplates()).toEqual([]);
  });
});
