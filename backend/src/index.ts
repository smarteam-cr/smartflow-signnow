import { buildServer } from "./server.js";
import { getEnv } from "./config/env.js";

const env = getEnv();
const app = buildServer();

app
  .listen({ port: env.PORT, host: "0.0.0.0" })
  .then((addr) => app.log.info(`API escuchando en ${addr}`))
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
