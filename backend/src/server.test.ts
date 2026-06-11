import { describe, it, expect, afterAll } from "vitest";
import { buildServer } from "./server.js";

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
});
