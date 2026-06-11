import { Worker } from "bullmq";
import { getEnv } from "./config/env.js";

// BullMQ acepta { url } como RedisOptions — sin instancia IORedis separada.
const redisOpts = { url: getEnv().REDIS_URL, maxRetriesPerRequest: null as unknown as undefined };

// Cola placeholder "noop" — se reemplaza por las colas reales en un plan posterior.
const worker = new Worker(
  "noop",
  async (job) => {
    console.log(`[worker] procesando job ${job.id}`);
    return { ok: true };
  },
  { connection: redisOpts }
);

worker.on("ready", () => console.log("[worker] listo, conectado a Redis"));
worker.on("failed", (job, err) => console.error(`[worker] job ${job?.id} falló:`, err));

process.on("SIGTERM", async () => {
  await worker.close();
  process.exit(0);
});
