import { execSync } from "node:child_process";

export default function setup() {
  execSync("pnpm exec prisma migrate deploy", { stdio: "inherit" });
}
