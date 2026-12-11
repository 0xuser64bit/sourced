import { existsSync } from "node:fs";
import path from "node:path";

// Local runs read TEST_DATABASE_URL from the repo's .env; CI sets it in the environment.
const envFile = path.resolve(import.meta.dirname, "../../../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
