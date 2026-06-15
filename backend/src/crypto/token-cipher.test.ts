import { describe, it, expect } from "vitest";
import { encryptToken, decryptToken } from "./token-cipher.js";

describe("token-cipher (AES-256-GCM)", () => {
  it("roundtrip: descifrar(cifrar(x)) === x", () => {
    const plain = "refresh-token-abc123";
    const enc = encryptToken(plain);
    expect(enc).not.toBe(plain);
    expect(decryptToken(enc)).toBe(plain);
  });

  it("el ciphertext es distinto en cada cifrado (IV aleatorio)", () => {
    const a = encryptToken("mismo-valor");
    const b = encryptToken("mismo-valor");
    expect(a).not.toBe(b);
    expect(decryptToken(a)).toBe("mismo-valor");
    expect(decryptToken(b)).toBe("mismo-valor");
  });

  it("un ciphertext alterado falla al descifrar (autenticación GCM)", () => {
    const enc = encryptToken("dato-sensible");
    const raw = Buffer.from(enc, "base64");
    raw[raw.length - 1] = raw[raw.length - 1] ^ 0xff; // corrompe el último byte
    const tampered = raw.toString("base64");
    expect(() => decryptToken(tampered)).toThrow(/authenticate|unsupported state/i);
  });

  it("un ciphertext demasiado corto falla con error claro", () => {
    const tooShort = Buffer.from("corto").toString("base64"); // 5 bytes < 28
    expect(() => decryptToken(tooShort)).toThrow(/demasiado corto/);
  });
});
