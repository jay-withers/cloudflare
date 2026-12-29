import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

import { network } from "./tests/wire.js";

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./index.js",
      miniflare: {
        compatibilityDate: "2026-12-15",
        durableObjects: { FAILOVER: { className: "Failover", useSQLite: true } },
        bindings: {
          CONTROL_HOST: "control.test",
          PUBLIC_HOST: "health.test",
          GOOGLE_ORIGIN: "https://google.test",
          AZURE_ORIGIN: "https://azure.test",
          EMAIL_FROM: "health failover <failover@health.test>",
          ADMIN_TOKEN: "an-admin-token-of-32-characters!",
          RESEND_API_KEY: "resend-key",
          ALERT_EMAIL_TO: "owner@example.test",
        },
        // Everything the Worker sends that a test hasn't stubbed ends here, never on the network.
        outboundService: network,
      },
    }),
  ],
  test: {
    include: ["tests/**/*.test.js"],
    coverage: {
      // v8's own coverage doesn't exist in workerd.
      provider: "istanbul",
      include: ["index.js"],
      reporter: ["text", "cobertura"],
    },
  },
});
