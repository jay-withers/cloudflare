import { expect, it, vi } from "vitest";

import { callsTo, DOWN, emails, minutes, net, NOT_READY, OK, post, READY, send, status } from "./helpers.js";

it("moves to azure after three failed checks in a row, once the standby is ready", async () => {
  net.google = DOWN;

  await minutes(2);
  expect(await status()).toMatchObject({ active: "google" });

  await minutes(1);
  expect(await status()).toMatchObject({ active: "azure", frozen: false });
  expect(callsTo("google.test").map((call) => call.url)).toEqual(Array(3).fill("https://google.test/ready"));
  expect(callsTo("azure.test").map((call) => call.url)).toEqual(Array(3).fill("https://azure.test/takeover"));
});

it("wakes a sleeping standby at the first failed check, so the third finds it ready", async () => {
  net.google = DOWN;
  net.azure = () => (callsTo("azure.test").length < 2 ? NOT_READY() : READY());

  await minutes(3);

  expect(await status()).toMatchObject({ active: "azure" });
  expect((await emails()).map((email) => email.subject)).toEqual([
    "health has moved to its standby on Azure",
  ]);
});

/** Resolves as `AbortSignal.timeout` does, at once, and rejects as fetch does. @param {Request} request */
const never = (request) =>
  /** @type {Promise<Response>} */ (
    new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason)))
  );

it.each([
  ["another 2xx", () => new Response(null, { status: 204 })],
  ["a redirect", () => Response.redirect("https://google.test/login")],
  ["an error page", DOWN],
  [
    "no connection",
    () => {
      throw new TypeError("connection refused");
    },
  ],
])("counts %s as a failed check", async (_name, answer) => {
  net.google = answer;

  await minutes(1);

  expect(await status()).toMatchObject({ failures: 1 });
  expect(callsTo("google.test").map((call) => call.redirect)).toEqual(["manual"]);
});

it("counts no answer in 20 seconds as a failed check", async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const asked = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(1));
  net.google = never;

  await minutes(1);

  expect(asked).toHaveBeenCalledWith(20_000);
  expect(await status()).toMatchObject({ failures: 1 });
});

it("never moves while checks flap", async () => {
  for (let i = 0; i < 4; i++) {
    net.google = DOWN;
    await minutes(2);
    net.google = OK;
    await minutes(1);
  }

  expect(await status()).toMatchObject({ active: "google", failures: 0 });
  expect(await emails()).toEqual([]);
});

it.each([
  ["the placeholder image's page", () => new Response("<h1>Hello</h1>")],
  ["ready false", () => Response.json({ ready: false })],
  ["ready as text", () => Response.json({ ready: "true" })],
  ["anything beside ready", () => Response.json({ ready: true, service: "placeholder" })],
  ["ready with an error status", () => Response.json({ ready: true }, { status: 503 })],
  ["ready with another 2xx", () => Response.json({ ready: true }, { status: 203 })],
  ["a redirect", () => Response.redirect("https://azure.test/login")],
  [
    "no connection",
    () => {
      throw new TypeError("connection refused");
    },
  ],
])("stays on google when the standby answers %s", async (_name, answer) => {
  net.google = DOWN;
  net.azure = answer;

  await minutes(3);

  expect(callsTo("azure.test").map((call) => call.redirect)).toEqual(Array(3).fill("manual"));
  expect(await status()).toMatchObject({ active: "google", failures: 3 });
});

it("gives the standby 30 seconds, long enough to start", async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const asked = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(1));
  net.google = DOWN;
  net.azure = never;

  await minutes(3);

  expect(asked).toHaveBeenCalledWith(30_000);
  expect(await status()).toMatchObject({ active: "google" });
});

it("asks the standby again each minute while google stays down", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  await minutes(5);
  expect(callsTo("azure.test")).toHaveLength(5);
  expect(await status()).toMatchObject({ active: "google" });

  net.azure = READY;
  await minutes(1);
  expect(await status()).toMatchObject({ active: "azure" });
});

it("never moves back by itself, or checks google while on azure", async () => {
  net.google = DOWN;
  await minutes(3);
  net.google = OK;
  net.calls = [];

  await minutes(5);

  expect(await status()).toMatchObject({ active: "azure" });
  expect(callsTo("google.test")).toEqual([]);
});

it("keeps the standby awake while on azure", async () => {
  await post("activate", { side: "azure" });
  net.calls = [];

  await minutes(5);

  expect(net.calls.map((call) => call.url)).toEqual(Array(5).fill("https://azure.test/takeover"));
});

it("never moves while saves are frozen", async () => {
  net.google = DOWN;
  await minutes(2);
  await post("freeze");
  net.calls = [];

  await minutes(5);

  expect(await status()).toMatchObject({ active: "google", frozen: true });
  expect(callsTo("azure.test")).toEqual([]);
});

/** Holds a host's next answer until it is called. @param {"google" | "azure"} host */
function hold(host) {
  /** @type {(response: Response) => void} */
  let release = () => {};
  const answer = new Promise((resolve) => (release = resolve));
  const asked = new Promise((resolve) => {
    net[host] = () => {
      resolve(undefined);
      return /** @type {Promise<Response>} */ (answer);
    };
  });
  return { asked, release };
}

it.each([
  ["saves are frozen", () => post("freeze"), { active: "google", frozen: true }],
  ["google is activated", () => post("activate", { side: "google" }), { active: "google", failures: 0 }],
  [
    "a later check finds google healthy",
    async () => {
      net.google = OK;
      await minutes(1);
    },
    { active: "google", failures: 0 },
  ],
])("doesn't move when %s while the standby is being asked", async (_name, happen, expected) => {
  net.google = DOWN;
  await minutes(2);
  const standby = hold("azure");
  const check = minutes(1);
  await standby.asked;

  await happen();
  standby.release(READY());
  await check;

  expect(await status()).toMatchObject(expected);
});

it("ignores a failed check that began before a failback finished", async () => {
  net.google = DOWN;
  await minutes(2);
  net.calls = [];
  const google = hold("google");
  const check = minutes(1);
  await google.asked;

  await post("freeze");
  await post("activate", { side: "google" });
  google.release(DOWN());
  await check;

  expect(await status()).toMatchObject({ active: "google", frozen: false, failures: 0 });
  expect(callsTo("azure.test")).toEqual([]);
});

it("counts overlapping checks once", async () => {
  const google = hold("google");
  const checks = [minutes(1), minutes(1), minutes(1)];
  await vi.waitFor(() => expect(callsTo("google.test")).toHaveLength(3));

  google.release(DOWN());
  net.google = DOWN;
  await Promise.all(checks);

  expect(await status()).toMatchObject({ active: "google", failures: 1 });
});

it("moves in a drill though google is healthy, until the next activate", async () => {
  const drill = await post("drill");
  expect(drill.status).toBe(200);
  expect(await drill.json()).toEqual({ active: "google", frozen: false });
  expect(await status()).toMatchObject({ drill: true });

  await minutes(3);
  expect(await status()).toMatchObject({ active: "azure", drill: true });

  await post("activate", { side: "google" });
  await minutes(3);
  expect(await status()).toMatchObject({ active: "google", drill: false, failures: 0 });
});

it("says when the active side last changed", async () => {
  expect(await status()).toMatchObject({ since: null });
  const before = Date.now();
  net.google = DOWN;
  await minutes(3);

  const { since } = await status();
  expect(Date.parse(since)).toBeGreaterThanOrEqual(before);

  await post("activate", { side: "azure" });
  expect(await status()).toMatchObject({ since });
  await post("activate", { side: "google" });
  expect(Date.parse((await status()).since)).toBeGreaterThanOrEqual(Date.parse(since));
});

it("doesn't let a healthy check that began before a drill end it or reset its count", async () => {
  const google = hold("google");
  const check = minutes(1);
  await google.asked;
  await post("drill");
  await minutes(1);

  google.release(OK());
  await check;

  expect(await status()).toMatchObject({ drill: true, failures: 1 });
});

it("refuses a drill while saves are frozen on google, which would never move", async () => {
  await post("freeze");
  const before = await status();

  const response = await post("drill");

  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ detail: "saves are frozen: activate a side first" });
  expect(await status()).toEqual(before);
});

it("ends a drill when saves are frozen on google", async () => {
  await post("drill");
  await post("freeze");

  expect(await status()).toMatchObject({ active: "google", frozen: true, drill: false });
  expect((await send("https://health.test/")).status).toBe(200);
});

it("keeps a drill going when saves are frozen on azure", async () => {
  await post("drill");
  await minutes(3);
  await post("freeze");

  expect(await status()).toMatchObject({ active: "azure", frozen: true, drill: true });
});
