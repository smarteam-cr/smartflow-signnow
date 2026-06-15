import { describe, it, expect } from "vitest";
import { requireSignNowConfig, requireHubSpotConfig } from "./integrations.js";

const snEnv = {
  SIGNNOW_API_BASE: "https://api-eval.signnow.com",
  SIGNNOW_BASIC_AUTH_TOKEN: "Zm9vOmJhcg==",
  SIGNNOW_DEMO_USERNAME: "user@example.com",
  SIGNNOW_DEMO_PASSWORD: "secret",
};

const hsEnv = {
  HUBSPOT_API_BASE: "https://api.hubapi.com",
  HUBSPOT_PRIVATE_APP_TOKEN: "pat-na1-abc",
  HUBSPOT_DEMO_DEAL_ID: "12345",
};

describe("requireSignNowConfig", () => {
  it("devuelve la config cuando todas las variables están presentes", () => {
    const cfg = requireSignNowConfig(snEnv);
    expect(cfg).toEqual({
      baseUrl: "https://api-eval.signnow.com",
      basicAuth: "Zm9vOmJhcg==",
      username: "user@example.com",
      password: "secret",
    });
  });

  it("lanza listando todas las variables que faltan", () => {
    expect(() => requireSignNowConfig({})).toThrow(
      /SIGNNOW_API_BASE.*SIGNNOW_BASIC_AUTH_TOKEN.*SIGNNOW_DEMO_USERNAME.*SIGNNOW_DEMO_PASSWORD/s
    );
  });
});

describe("requireHubSpotConfig", () => {
  it("devuelve la config cuando todas están presentes", () => {
    const cfg = requireHubSpotConfig(hsEnv);
    expect(cfg).toEqual({
      baseUrl: "https://api.hubapi.com",
      token: "pat-na1-abc",
      dealId: "12345",
    });
  });

  it("lanza si falta el token", () => {
    const { HUBSPOT_PRIVATE_APP_TOKEN, ...rest } = hsEnv;
    expect(() => requireHubSpotConfig(rest)).toThrow(/HUBSPOT_PRIVATE_APP_TOKEN/);
  });
});
