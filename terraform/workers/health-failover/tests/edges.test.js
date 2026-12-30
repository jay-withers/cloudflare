import { SELF } from "cloudflare:test";
import { expect, it, vi } from "vitest";

import {
  callsTo,
  DOWN,
  emails,
  minute,
  minutes,
  net,
  NOT_READY,
  OK,
  post,
  READY,
  send,
  status,
  TOKEN,
} from "./helpers.js";

const MOVED = "health has moved to its standby on Azure";
const STUCK = "health is down and its standby on Azure isn't ready";
const subjects = async () => (await emails()).map((email) => email.subject);

/** Holds a host's answers until released. @param {"google" | "azure" | "resend"} host */
function hold(host) {
  /** @type {(() => void)[]} */
  const waiting = [];
  net[host] = (request) => new Promise((resolve) => waiting.push(() => resolve(answers[host](request))));
  /** @type {Record<"google" | "azure" | "resend", (request: Request) => Response>} */
  const answers = { google: DOWN, azure: READY, resend: OK };
  return {
    /** @param {number} count */
    asked: (count) => vi.waitFor(() => expect(waiting).toHaveLength(count)),
    /** @param {(request: Request) => Response} [answer] */
    release: (answer) => {
      if (answer) answers[host] = answer;
      waiting.splice(0).forEach((go) => go());
    },
  };
}

// Control API

it.each([
  "{",
  '{"side": "azure"',
  "side=azure",
  '["azure"]',
  '{"side": "Azure"}',
  '{"side": "azure "}',
  '{"side": ""}',
  '{"side": null}',
  '{"side": 1}',
  '{"side": {"side": "azure"}}',
  '{"side": "constructor"}',
  '{"side": "__proto__"}',
  '{"SIDE": "azure"}',
  "\u0000",
  "x".repeat(200_000),
])("answers 400 to the activate body %.40j and keeps the freeze, the count and the drill", async (body) => {
  net.google = DOWN;
  await minutes(2);
  await post("drill");
  await post("freeze");
  const before = await status();

  const headers = { Authorization: `Bearer ${TOKEN}` };
  const response = await send("https://control.test/activate", { method: "POST", headers, body });

  expect(response.status).toBe(400);
  expect(await status()).toEqual(before);
});

it("checks the token before the body", async () => {
  const init = { method: "POST", body: "{", headers: { Authorization: "Bearer wrong" } };

  expect((await send("https://control.test/activate", init)).status).toBe(401);
  expect((await send("https://control.test/activate", init, { ADMIN_TOKEN: "short" })).status).toBe(503);
});

it("doesn't let a token too short to use open the full status", async () => {
  const init = { headers: { Authorization: "Bearer short" } };
  const response = await send("https://control.test/status", init, { ADMIN_TOKEN: "short" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ active: "google", frozen: false });
});

it.each(["HEAD", "OPTIONS", "PUT", "DELETE", "GET"])("changes nothing on %s to an action", async (method) => {
  const before = await status();
  const headers = { Authorization: `Bearer ${TOKEN}` };
  for (const action of ["freeze", "activate", "drill"]) {
    const response = await send(`https://control.test/${action}`, { method, headers });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  }

  expect(await status()).toEqual(before);
});

it("gives the same answer when an action is sent twice", async () => {
  for (const [action, body, expected] of /** @type {const} */ ([
    ["freeze", undefined, { active: "google", frozen: true }],
    ["activate", { side: "azure" }, { active: "azure", frozen: false }],
    ["drill", undefined, { active: "azure", frozen: false }],
  ])) {
    for (let i = 0; i < 2; i++) expect(await (await post(action, body)).json()).toEqual(expected);
  }
});

it("activate forgets the failures counted so far", async () => {
  net.google = DOWN;
  await minutes(2);
  await post("activate", { side: "google" });
  expect(await status()).toMatchObject({ failures: 0 });

  await minutes(2);
  expect(await status()).toMatchObject({ active: "google", failures: 2 });
  await minutes(1);
  expect(await status()).toMatchObject({ active: "azure" });
});

// Checks and switching

it("fails over again in a second outage after a failback, with an email each", async () => {
  for (let outage = 0; outage < 2; outage++) {
    net.google = DOWN;
    await minutes(3);
    expect(await status()).toMatchObject({ active: "azure" });
    net.google = OK;
    await post("freeze");
    await post("activate", { side: "google" });
    await minutes(3);
    expect(await status()).toEqual({
      active: "google",
      frozen: false,
      failures: 0,
      drill: false,
      since: expect.any(String),
      email_waiting: false,
    });
  }

  expect(await subjects()).toEqual([MOVED, MOVED]);
});

it("emails about a second outage's unready standby after google was activated between them", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  await minutes(4);
  await post("activate", { side: "google" });
  await minutes(4);

  expect(await subjects()).toEqual([STUCK, STUCK]);
});

it("doesn't email about an outage that ends before three failures", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  await minutes(2);
  net.google = OK;
  await minutes(2);

  expect(await subjects()).toEqual([]);
});

it("sends nothing by itself when a side is activated by hand", async () => {
  await post("activate", { side: "azure" });
  await minutes(3);
  await post("activate", { side: "google" });
  await minutes(1);

  expect(await subjects()).toEqual([]);
});

it("moves once and emails once when overlapping runs all see the third failure", async () => {
  net.google = DOWN;
  await minutes(2);
  const google = hold("google");
  const runs = [minute(), minute(), minute()];
  await google.asked(3);
  google.release();
  await Promise.all(runs);
  net.google = DOWN;
  await minutes(3);

  expect(await status()).toMatchObject({ active: "azure" });
  expect(new Set(callsTo("api.resend.com").map((call) => call.headers.get("Idempotency-Key"))).size).toBe(1);
});

it("moves once when overlapping runs all find the standby ready", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  await minutes(3);
  net.calls = [];
  const azure = hold("azure");
  const runs = [minute(), minute()];
  await vi.waitFor(() => expect(callsTo("google.test")).toHaveLength(2));
  await azure.asked(1);
  azure.release();
  net.azure = READY;
  await Promise.all(runs);
  await minutes(2);

  expect(await status()).toMatchObject({ active: "azure" });
  expect(new Set(callsTo("api.resend.com").map((call) => call.headers.get("Idempotency-Key"))).size).toBe(1);
});

it.each([
  ["a freeze", () => post("freeze"), { active: "google", frozen: true }],
  ["activating google", () => post("activate", { side: "google" }), { active: "google", failures: 0 }],
  ["activating azure", () => post("activate", { side: "azure" }), { active: "azure", failures: 0 }],
])("%s during google's third check wins", async (_name, happen, expected) => {
  net.google = DOWN;
  await minutes(2);
  net.calls = [];
  const google = hold("google");
  const run = minute();
  await google.asked(1);
  await happen();
  google.release();
  await run;

  expect(await status()).toMatchObject(expected);
  expect(callsTo("azure.test")).toEqual([]);
  expect(await subjects()).toEqual([]);
});

it("doesn't move when an overlapping check finds google healthy while the standby is being asked", async () => {
  net.google = DOWN;
  await minutes(2);
  /** @type {((response: Response) => void)[]} */
  const google = [];
  net.google = () => new Promise((resolve) => google.push(resolve));
  const azure = hold("azure");
  const runs = [minute(), minute()];
  await vi.waitFor(() => expect(google).toHaveLength(2));

  google[0]?.(DOWN());
  await azure.asked(1);
  google[1]?.(OK());
  await Promise.any(runs);
  azure.release();
  await Promise.all(runs);

  expect(await status()).toMatchObject({ active: "google", failures: 0 });
  expect(await subjects()).toEqual([]);
});

it("stays frozen on google through a drill", async () => {
  await post("freeze");
  await post("drill");
  await minutes(4);

  expect(await status()).toMatchObject({ active: "google", frozen: true });
});

it("doesn't move back after a drill started on azure", async () => {
  await post("activate", { side: "azure" });
  await post("drill");
  net.azure = () => new Response("azure");

  expect(await (await send("https://health.test/")).text()).toBe("azure");
  await minutes(4);
  expect(await status()).toMatchObject({ active: "azure" });
});

it("starts the count again when a healthy check follows an outage the standby sat out", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  await minutes(5);
  net.google = OK;
  await minutes(1);
  net.google = DOWN;
  net.azure = READY;
  await minutes(2);
  expect(await status()).toMatchObject({ active: "google", failures: 2 });
  await minutes(1);
  expect(await status()).toMatchObject({ active: "azure" });
});

// Emails

it("keeps both emails when neither could be sent, and sends each once", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  net.resend = DOWN;
  await minutes(3);
  net.azure = READY;
  await minutes(1);
  expect(await status()).toMatchObject({ active: "azure", email_waiting: true });

  net.calls = [];
  net.resend = OK;
  await minutes(3);
  expect((await subjects()).sort()).toEqual([STUCK, MOVED].sort());
  expect(await status()).toMatchObject({ email_waiting: false });
});

it("still sends a waiting email once google is healthy, frozen or activated", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  net.resend = DOWN;
  await minutes(3);
  net.google = OK;
  await post("activate", { side: "google" });
  await post("freeze");
  net.calls = [];
  net.resend = OK;
  await minutes(2);

  expect(await subjects()).toEqual([STUCK]);
});

it("moves while an earlier email is still being sent", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  const resend = hold("resend");
  const first = minutes(3);
  await resend.asked(1);

  net.azure = READY;
  const second = minute();
  await vi.waitFor(async () => expect(await status()).toMatchObject({ active: "azure" }));
  net.resend = OK;
  resend.release();
  await Promise.all([first, second]);
});

// Proxying

it.each(["HEAD", "OPTIONS", "DELETE", "PUT"])("passes %s on over the wire", async (method) => {
  vi.unstubAllGlobals();
  const response = await SELF.fetch("https://health.test/echo?a=1", { method });

  expect(response.status).toBe(200);
  if (method === "HEAD") expect(await response.text()).toBe("");
  else expect(await response.json()).toMatchObject({ method, url: "https://google.test/echo?a=1" });
});

it("passes these headers on over the wire as they came", async () => {
  vi.unstubAllGlobals();
  const sent = {
    authorization: "Bearer an-app-token",
    range: "bytes=0-9",
    "if-none-match": '"etag"',
    origin: "https://health.test",
    referer: "https://health.test/log",
    "x-csrf-token": "c",
    "accept-language": "en-GB",
    accept: "text/event-stream",
  };
  const got = /** @type {any} */ (await (await SELF.fetch("https://health.test/", { headers: sent })).json());

  expect(Object.fromEntries(got.headers)).toMatchObject({ ...sent, origin: "https://google.test" });
});

it("passes a large binary body on byte for byte, once", async () => {
  const body = new Uint8Array(5_000_000).map((_, i) => i % 251);
  let received = new Uint8Array();
  net.google = async (request) => {
    received = new Uint8Array(await request.arrayBuffer());
    return new Response(received);
  };
  const response = await send("https://health.test/upload", { method: "POST", body });
  const digest = async (/** @type {ArrayBuffer | Uint8Array} */ bytes) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

  expect(await digest(received)).toEqual(await digest(body));
  expect(await digest(await response.arrayBuffer())).toEqual(await digest(body));
  expect(callsTo("google.test")).toHaveLength(1);
});

it.each([204, 304, 400, 401, 404, 409, 422, 429, 500, 502, 504])(
  "passes the app's own %i back with its headers",
  async (code) => {
    const body = [204, 304].includes(code) ? null : "the app's words";
    net.google = () =>
      new Response(body, {
        status: code,
        headers: { ETag: '"e"', "Cache-Control": "private", "Content-Security-Policy": "default-src 'self'" },
      });
    const response = await send("https://health.test/x", { headers: { Accept: "text/html" } });

    expect(response.status).toBe(code);
    expect(response.headers.get("ETag")).toBe('"e"');
    expect(response.headers.get("Cache-Control")).toBe("private");
    expect(await response.text()).toBe(body ?? "");
  },
);

it("passes a websocket upgrade through", async () => {
  net.google = (request) => {
    expect(request.headers.get("Upgrade")).toBe("websocket");
    const [client, server] = Object.values(new WebSocketPair());
    server?.accept();
    return new Response(null, { status: 101, webSocket: client });
  };
  const response = await send("https://health.test/ws", { headers: { Upgrade: "websocket" } });

  expect(response.status).toBe(101);
  expect(response.webSocket).toBeTruthy();
});

it("sends a request once when the answer breaks off part-way", async () => {
  net.google = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("half"));
          controller.error(new Error("connection lost"));
        },
      }),
    );
  const response = await send("https://health.test/log", { method: "POST", body: "reps=5" });

  await expect(response.text()).rejects.toThrow();
  expect(net.calls).toHaveLength(1);
});

it("sends a request once when the client goes away", async () => {
  const google = hold("google");
  const client = new AbortController();
  const answer = send("https://health.test/log", { method: "POST", body: "x", signal: client.signal });
  await google.asked(1);
  client.abort();
  google.release(OK);
  await answer.catch(() => {});

  expect(net.calls).toHaveLength(1);
});

it.each(["https://HEALTH.test/x", "https://health.test:443/x"])(
  "knows the public host as %s",
  async (url) => {
    expect((await send(url)).status).toBe(200);
    expect(net.calls.map((call) => call.url)).toEqual(["https://google.test/x"]);
  },
);

it.each([
  [undefined, "json"],
  ["", "json"],
  ["*/*", "json"],
  ["application/json", "json"],
  ["text/html", "html"],
  ["application/json, text/html;q=0.5", "html"],
])("answers Accept %j with %s in an outage", async (accept, kind) => {
  net.google = () => {
    throw new TypeError("connection lost");
  };
  const headers = new Headers();
  if (accept !== undefined) headers.set("Accept", accept);
  const response = await send("https://health.test/", { headers });

  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBeTruthy();
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("Content-Type")).toContain(kind);
  expect(await response.text()).toContain("may not have gone through");
});

it("answers HEAD in an outage with no body", async () => {
  vi.unstubAllGlobals();
  await post("activate", { side: "azure" });
  const response = await SELF.fetch("https://health.test/", { method: "HEAD" });

  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBeTruthy();
  expect(await response.text()).toBe("");
});
