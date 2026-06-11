import { describe, it, expect, afterAll, vi } from "vitest";
import { buildServer } from "./server.js";
import { prisma } from "./db/client.js";

const app = buildServer();

afterAll(async () => {
  await app.close();
});

describe("GET /health", () => {
  it("responde 200 con status ok y chequeo de DB", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.db).toBe("up");
  });

  it("responde 503 con status degraded cuando la DB está caída", async () => {
    const spy = vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("db down"));
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe("degraded");
    expect(body.db).toBe("down");
    spy.mockRestore();
  });
});
