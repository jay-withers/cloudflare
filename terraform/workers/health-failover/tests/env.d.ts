import type { Env as WorkerEnv } from "../index.js";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {}
  }
}
