import { SELF } from "cloudflare:test";
import { expect, it } from "vitest";

import { DOWN, minutes, net, TOKEN } from "./helpers.js";

// As src/health/failover.py in jay-withers/health sends them, through `requests`.
const HEADERS = {
  "User-Agent": "python-requests/2.32.5",
  "Accept-Encoding": "gzip, deflate",
  Accept: "*/*",
  Connection: "keep-alive",
};

/** `_state`: what every answer must hold. @param {Response} response */
async function state(response) {
  expect(response.status).toBe(200);
  const { active, frozen } = /** @type {any} */ (await response.json());
  expect(["google", "azure"]).toContain(active);
  expect(typeof frozen).toBe("boolean");
  return { active, frozen };
}

const sideTakingSaves = async () =>
  state(await SELF.fetch("https://control.test/status", { headers: HEADERS, redirect: "manual" }));

/** `tell_worker` @param {string} action @param {string} [side] */
async function tell(action, side) {
  const headers = new Headers({ ...HEADERS, Authorization: `Bearer ${TOKEN}` });
  if (side) headers.set("Content-Type", "application/json");
  else headers.set("Content-Length", "0");
  const body = side ? `{"side": "${side}"}` : undefined;
  return state(
    await SELF.fetch(`https://control.test/${action}`, { method: "POST", headers, body, redirect: "manual" }),
  );
}

it("answers health's failback from start to finish", async () => {
  net.google = DOWN;
  await minutes(3);
  expect(await sideTakingSaves()).toEqual({ active: "azure", frozen: false });

  expect(await tell("freeze")).toEqual({ active: "azure", frozen: true });
  expect(await sideTakingSaves()).toEqual({ active: "azure", frozen: true });

  expect(await tell("activate", "google")).toEqual({ active: "google", frozen: false });
  expect(await sideTakingSaves()).toEqual({ active: "google", frozen: false });
});
