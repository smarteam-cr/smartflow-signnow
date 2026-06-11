import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "./db/client.js";

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: true });

  app.get("/health", async (_req, reply) => {
    let db = "down";
    try {
      await prisma.$queryRaw`SELECT 1`;
      db = "up";
    } catch {
      db = "down";
    }
    const healthy = db === "up";
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? "ok" : "degraded",
      db,
    });
  });

  return app;
}
