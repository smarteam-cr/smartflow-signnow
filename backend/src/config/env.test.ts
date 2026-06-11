import { describe, it, expect } from "vitest";
import { parseEnv } from "./env.js";

describe("parseEnv", () => {
  const valid = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    REDIS_URL: "redis://localhost:6379",
    PORT: "3000",
    NODE_ENV: "development",
    // 32-byte base64 test stub (not a real key)
    TOKEN_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  };

  it("parsea env válido y coacciona PORT a número", () => {
    const cfg = parseEnv(valid);
    expect(cfg.PORT).toBe(3000);
    expect(cfg.DATABASE_URL).toContain("postgresql://");
  });

  it("lanza si falta una variable requerida", () => {
    const { DATABASE_URL, ...incomplete } = valid;
    expect(() => parseEnv(incomplete)).toThrow(/DATABASE_URL/);
  });
});
