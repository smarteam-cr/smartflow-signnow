import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "./db/client.js";

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: true });

  app.get("/health", async () => {
    let db = "down";
    try {
      await prisma.$queryRaw`SELECT 1`;
      db = "up";
    } catch {
      db = "down";
    }
    return { status: "ok", db };
  });

  return app;
}
