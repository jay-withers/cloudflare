import { expect, it } from "vitest";

import { net, post, send, status, TOKEN } from "./helpers.js";

it("starts on google with saves allowed", async () => {
  const response = await send("https://control.test/status");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ active: "google", frozen: false });
});

it("freezes saves, and unfreezes them on the side it activates", async () => {
  const frozen = await post("freeze");
  expect(frozen.status).toBe(200);
  expect(await frozen.json()).toEqual({ active: "google", frozen: true });

  const activated = await post("activate", { side: "azure" });
  expect(activated.status).toBe(200);
  expect(await activated.json()).toEqual({ active: "azure", frozen: false });
  expect(await status()).toMatchObject({ active: "azure", frozen: false });
});

it.each([undefined, "", "google", null, {}, { side: "gcp" }, { side: ["azure"] }])(
  "refuses to activate %j and changes nothing",
  async (body) => {
    await post("freeze");

    expect((await post("activate", body)).status).toBe(400);
    expect(await status()).toMatchObject({ active: "google", frozen: true });
  },
);

it.each(["freeze", "activate", "drill"])("refuses to %s without the token", async (action) => {
  const url = `https://control.test/${action}`;
  const body = JSON.stringify({ side: "azure" });

  expect((await send(url, { method: "POST", body })).status).toBe(401);
  expect((await post(action, { side: "azure" }, "")).status).toBe(401);
  expect((await post(action, { side: "azure" }, `${TOKEN}x`)).status).toBe(401);
  expect((await post(action, { side: "azure" }, "x".repeat(TOKEN.length))).status).toBe(401);
  const basic = { method: "POST", body, headers: { Authorization: `Basic ${TOKEN}` } };
  expect((await send(url, basic)).status).toBe(401);
  expect(await status()).toMatchObject({ active: "google", frozen: false });
});

it.each([undefined, "", "   ", "undefined", "a".repeat(31), `${"a".repeat(31)}\n`])(
  "refuses every change while its own token is %j",
  async (ADMIN_TOKEN) => {
    for (const action of ["freeze", "activate", "drill"]) {
      const init = {
        method: "POST",
        body: JSON.stringify({ side: "azure" }),
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      };
      expect((await send(`https://control.test/${action}`, init, { ADMIN_TOKEN })).status).toBe(503);
    }
    expect(await status()).toMatchObject({ active: "google", frozen: false });
  },
);

it("accepts a token pasted into the dashboard with a line break", async () => {
  const init = { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` } };
  const response = await send("https://control.test/freeze", init, { ADMIN_TOKEN: `${TOKEN}\n` });

  expect(response.status).toBe(200);
});

it.each([
  ["GET", "https://control.test/"],
  ["GET", "https://control.test/freeze"],
  ["GET", "https://control.test/status/"],
  ["POST", "https://control.test/status"],
  ["GET", "https://health-failover.workers.test/status"],
  ["GET", "https://elsewhere.test/"],
])("has nothing at %s %s", async (method, url) => {
  const response = await send(url, { method, headers: { Authorization: `Bearer ${TOKEN}` } });

  expect(response.status).toBe(404);
  expect(net.calls).toEqual([]);
});

it.each([
  ["GET", "status"],
  ["POST", "freeze"],
  ["POST", "activate"],
  ["POST", "drill"],
])("answers 503 to %s /%s when the state can't be reached", async (method, action) => {
  const down = () => Promise.reject(new Error("overloaded"));
  const FAILOVER = /** @type {any} */ ({
    getByName: () => ({ read: down, freeze: down, activate: down, drill: down }),
  });
  const body = method === "POST" ? JSON.stringify({ side: "azure" }) : undefined;
  const init = { method, body, headers: { Authorization: `Bearer ${TOKEN}` } };
  const response = await send(`https://control.test/${action}`, init, { FAILOVER });

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ detail: "can't reach the failover state" });
});

it("tells everyone the side, and only the token's holder the rest", async () => {
  const init = { headers: { Authorization: "Bearer wrong" } };
  for (const response of [
    await send("https://control.test/status"),
    await send("https://control.test/status", init),
    await send("https://control.test/status", {}, { ADMIN_TOKEN: undefined }),
  ]) {
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ active: "google", frozen: false });
  }
  expect(await status()).toEqual({
    active: "google",
    frozen: false,
    failures: 0,
    drill: false,
    since: null,
    email_waiting: false,
  });
});

it("keeps every answer out of caches", async () => {
  const answers = [
    await send("https://control.test/status"),
    await post("freeze"),
    await post("drill"),
    await post("activate", { side: "azure" }),
    await post("activate", {}),
    await post("freeze", undefined, "wrong"),
    await send("https://control.test/nothing"),
    await send("http://control.test/status"),
  ];

  expect(answers.map((answer) => answer.status)).toEqual([200, 200, 409, 200, 400, 401, 404, 308]);
  for (const answer of answers) expect(answer.headers.get("Cache-Control")).toBe("no-store");
});
