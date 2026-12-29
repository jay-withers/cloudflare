import { createScheduledController, env, reset } from "cloudflare:test";
import { afterEach, beforeEach, vi } from "vitest";

import worker from "../index.js";

export const TOKEN = "an-admin-token-of-32-characters!";
export const READY = () => Response.json({ ready: true });
export const NOT_READY = () => Response.json({ ready: false }, { status: 503 });
export const OK = () => new Response("ok");
export const DOWN = () => new Response("down", { status: 503 });

/** @typedef {(request: Request) => Response | Promise<Response>} Answer */

/** What each host answers; `calls` is every request the Worker sent. */
export const net = {
  google: /** @type {Answer} */ (OK),
  azure: /** @type {Answer} */ (READY),
  resend: /** @type {Answer} */ (OK),
  calls: /** @type {Request[]} */ ([]),
};

/** @param {string} host */
export const callsTo = (host) => net.calls.filter((call) => new URL(call.url).host === host);
export const emails = () => Promise.all(callsTo("api.resend.com").map((call) => call.clone().json()));

beforeEach(() => {
  Object.assign(net, { google: OK, azure: READY, resend: OK, calls: [] });
  vi.stubGlobal("fetch", async (/** @type {RequestInfo} */ input, /** @type {RequestInit} */ init) => {
    const request = new Request(input, init);
    net.calls.push(request.clone());
    const host = new URL(request.url).host;
    if (host === "google.test") return net.google(request);
    if (host === "azure.test") return net.azure(request);
    if (host === "api.resend.com") return net.resend(request);
    throw new Error(`a test reached for ${host}`);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await reset();
});

/**
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {Partial<Cloudflare.Env>} [overrides]
 */
export function send(url, init, overrides) {
  return worker.fetch(new Request(url, init), { ...env, ...overrides });
}

/** @param {string} action @param {unknown} [body] @param {string} [token] */
export function post(action, body, token = TOKEN) {
  return send(`https://control.test/${action}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** @returns {Promise<any>} */
export async function status() {
  const response = await send("https://control.test/status", {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  return response.json();
}

/** @param {Partial<Cloudflare.Env>} [overrides] */
export function minute(overrides) {
  return worker.scheduled(createScheduledController(), { ...env, ...overrides });
}

/** @param {number} count */
export async function minutes(count) {
  for (let i = 0; i < count; i++) await minute();
}
