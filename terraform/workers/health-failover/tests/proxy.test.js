import { SELF } from "cloudflare:test";
import { expect, it, vi } from "vitest";

import { DOWN, emails, minutes, net, OK, post, send, status } from "./helpers.js";

it("sends each request to the active side alone, control paths included", async () => {
  net.google = () => new Response("google's status page");
  net.azure = () => new Response("azure's status page");

  expect(await (await send("https://health.test/status")).text()).toBe("google's status page");
  await post("activate", { side: "azure" });
  expect(await (await send("https://health.test/status")).text()).toBe("azure's status page");

  expect(net.calls.map((call) => call.url)).toEqual([
    "https://google.test/status",
    "https://azure.test/status",
  ]);
});

it("passes the method, path, query, headers and body on unchanged", async () => {
  vi.unstubAllGlobals();
  const response = await SELF.fetch("https://health.test//evil.test/log%2Fa?q=a%20b&q=%26&empty=", {
    method: "PATCH",
    headers: { Cookie: "session=a; csrf=b", "Content-Type": "text/plain", "X-Custom": "kept" },
    body: "reps=5",
  });

  const got = /** @type {any} */ (await response.json());
  expect(got.method).toBe("PATCH");
  expect(got.url).toBe("https://google.test//evil.test/log%2Fa?q=a%20b&q=%26&empty=");
  expect(got.body).toBe("reps=5");
  const headers = Object.fromEntries(got.headers);
  expect(headers).toMatchObject({
    cookie: "session=a; csrf=b",
    "content-type": "text/plain",
    "x-custom": "kept",
  });
  expect(headers).not.toHaveProperty("cache-control");
  expect(headers).not.toHaveProperty("pragma");
});

it("passes a redirect back rather than following it", async () => {
  vi.unstubAllGlobals();
  const response = await SELF.fetch("https://health.test/redirect", { redirect: "manual" });

  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/echo");
});

it("passes back every cookie", async () => {
  vi.unstubAllGlobals();
  const response = await SELF.fetch("https://health.test/cookies");

  expect(response.headers.getSetCookie()).toEqual([
    "session=a; Path=/; HttpOnly",
    "csrf=b; Expires=Thu, 01 Jan 2032 00:00:00 GMT",
  ]);
});

it("passes the app's own errors back untouched", async () => {
  vi.unstubAllGlobals();
  const response = await SELF.fetch("https://health.test/broken", { headers: { Accept: "text/html" } });

  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("7");
  expect(await response.json()).toEqual({ detail: "storage is down" });
});

it("keeps answers out of Cloudflare's cache", async () => {
  await send("https://health.test/icon.png");

  expect(net.calls[0]?.cf).toMatchObject({ cacheTtl: -1 });
});

it("streams both ways, with no timeout of its own", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const up = new TransformStream();
  const down = new TransformStream();
  /** @type {ReadableStreamDefaultReader | undefined} */
  let received;
  net.google = (request) => {
    received = request.body?.getReader();
    return new Response(down.readable, { headers: { "Content-Type": "text/event-stream" } });
  };

  const response = await send("https://health.test/mcp", { method: "POST", body: up.readable });
  const [writeUp, writeDown] = [up.writable.getWriter(), down.writable.getWriter()];
  const answer = response.body?.getReader();
  for (const chunk of ["first", "second"].map((text) => new TextEncoder().encode(text))) {
    writeUp.write(chunk);
    expect((await received?.read())?.value).toEqual(chunk);
    writeDown.write(chunk);
    expect((await answer?.read())?.value).toEqual(chunk);
  }
  expect(timeout).not.toHaveBeenCalled();
});

const DETAIL =
  "health is having trouble. If you were saving something, it may not have gone through: check before entering it again. Try again shortly.";

it.each([
  [
    "google can't be reached",
    () => {
      throw new TypeError("connection lost");
    },
  ],
  ["Google's front end answers 500 for it", () => new Response("google's page", { status: 500 })],
  ["Google's front end answers 503 for it", () => new Response("google's page", { status: 503 })],
  ["Cloudflare answers 520 for it", () => new Response("cloudflare's page", { status: 520 })],
  ["Cloudflare answers 530 for it", () => new Response("cloudflare's page", { status: 530 })],
])("says a save may not have gone through, and never repeats it, when %s", async (_name, answer) => {
  net.google = async (request) => {
    await request.text();
    return answer();
  };

  const response = await send("https://health.test/log", { method: "POST", body: "reps=5" });

  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("60");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ detail: DETAIL });
  expect(net.calls.map((call) => call.url)).toEqual(["https://google.test/log"]);
});

it("shows a browser a page that needs nothing else to load", async () => {
  net.google = () => new Response(null, { status: 522 });

  const accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
  const response = await send("https://health.test/", { headers: { Accept: accept } });
  const page = await response.text();

  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("60");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  expect(page).toContain("check before entering it again");
  expect(page).not.toMatch(/<script|<link|<img|src=|url\(|@import/);
});

const UNREADABLE = /** @type {any} */ ({
  getByName: () => ({ read: () => Promise.reject(new Error("overloaded")) }),
});

it("stays on the side it last read when it can't read which is active", async () => {
  await post("activate", { side: "azure" });
  await send("https://health.test/");
  await send("https://health.test/", {}, { FAILOVER: UNREADABLE });
  await post("activate", { side: "google" });
  await send("https://health.test/");
  await send("https://health.test/", {}, { FAILOVER: UNREADABLE });

  expect(net.calls.map((call) => new URL(call.url).host)).toEqual([
    "azure.test",
    "azure.test",
    "google.test",
    "google.test",
  ]);
});

it("sends a save once when it can't read which side is active", async () => {
  await send("https://health.test/");
  net.calls = [];
  const init = { method: "POST", body: "reps=5" };
  const response = await send("https://health.test/log", init, { FAILOVER: UNREADABLE });

  expect(response.status).toBe(200);
  expect(net.calls.map((call) => call.url)).toEqual(["https://google.test/log"]);
  expect(await net.calls[0]?.text()).toBe("reps=5");
});

it("shows the trouble page when it can't read which side is active and google is down", async () => {
  await send("https://health.test/");
  net.google = DOWN;
  const response = await send("https://health.test/", {}, { FAILOVER: UNREADABLE });

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ detail: DETAIL });
});

it("shows the trouble page in a drill until the move, sending google nothing", async () => {
  await post("drill");

  expect((await send("https://health.test/")).status).toBe(503);
  expect(net.calls).toEqual([]);

  await minutes(3);
  net.azure = OK;
  expect((await send("https://health.test/")).status).toBe(200);
  await post("activate", { side: "google" });
  expect((await send("https://health.test/")).status).toBe(200);
});

it("sends plain http to https before anything reaches the app", async () => {
  const response = await send("http://health.test/log?day=1", { method: "POST", body: "reps=5" });

  expect(response.status).toBe(308);
  expect(response.headers.get("Location")).toBe("https://health.test/log?day=1");
  expect(net.calls).toEqual([]);
});

it("stays put and says so when both sides are down", async () => {
  net.google = net.azure = () => {
    throw new TypeError("connection lost");
  };

  await minutes(5);

  expect(await status()).toMatchObject({ active: "google", failures: 5 });
  expect(await emails()).toMatchObject([{ subject: "health is down and its standby on Azure isn't ready" }]);
  expect((await send("https://health.test/")).status).toBe(503);
});

it.each([
  ["http://google.test/login", "https://health.test/login"],
  ["https://google.test/a%2Fb?next=%2Flog&x=a%20b#top", "https://health.test/a%2Fb?next=%2Flog&x=a%20b#top"],
  ["http://GOOGLE.test:80/login", "https://health.test/login"],
  ["//google.test/login", "https://health.test/login"],
])("points a redirect to google's own address, %s, at %s", async (location, expected) => {
  net.google = () => new Response(null, { status: 307, headers: { Location: location } });

  const response = await send("https://health.test/login/");

  expect(response.status).toBe(307);
  expect(response.headers.get("Location")).toBe(expected);
});

it("points a redirect to the standby's own address at the public one while it is active", async () => {
  await post("activate", { side: "azure" });
  net.azure = () => Response.redirect("http://azure.test/login", 307);

  expect((await send("https://health.test/login/")).headers.get("Location")).toBe(
    "https://health.test/login",
  );
});

it.each([
  "/login",
  "login?next=http://google.test/",
  "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fgoogle.test%2Fcb",
  "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?a=b",
  "https://claude.ai/api/mcp/auth_callback?code=a%2Fb",
  "https://google.test.evil.test/",
  "https://google.test@evil.test/",
  "https://google.test:8443/",
  "https://azure.test/",
])("leaves the redirect to %s as it came", async (location) => {
  net.google = () => new Response(null, { status: 302, headers: { Location: location } });

  expect((await send("https://health.test/x")).headers.get("Location")).toBe(location);
});

it("keeps every cookie and the body of a redirect it changes", async () => {
  vi.unstubAllGlobals();
  const response = await SELF.fetch("https://health.test/signed-in", { redirect: "manual" });

  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("https://health.test/log");
  expect(response.headers.getSetCookie()).toEqual(["session=a; Path=/; HttpOnly", "csrf=b; Path=/"]);
  expect(await response.text()).toBe("moved");
});

it.each([
  ["https://health.test", "https://google.test"],
  ["null", "null"],
  ["http://health.test", "http://health.test"],
  ["https://health.test.evil.test", "https://health.test.evil.test"],
  ["https://evil.test", "https://evil.test"],
  ["https://health.test:8443", "https://health.test:8443"],
  ["https://google.test", "https://google.test"],
])("sends the Origin %s on as %s", async (sent, expected) => {
  await send("https://health.test/log", { method: "POST", body: "reps=5", headers: { Origin: sent } });

  expect(net.calls[0]?.headers.get("Origin")).toBe(expected);
  expect(await net.calls[0]?.text()).toBe("reps=5");
});

it("adds no Origin to a request that has none", async () => {
  await send("https://health.test/log");

  expect(net.calls[0]?.headers.has("Origin")).toBe(false);
});
