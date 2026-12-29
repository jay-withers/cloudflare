import { beforeEach, expect, it, vi } from "vitest";

import { minute, minutes, net, NOT_READY, post, send, status, TOKEN } from "./helpers.js";

/** @type {unknown[][]} */
let lines;

beforeEach(() => {
  lines = [];
  for (const level of /** @type {const} */ (["debug", "log", "info", "warn", "error"])) {
    vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args));
  }
});

const PRIVATE = [TOKEN, "resend-key", "owner@example.test", "private-", ".test", "http"];

it("logs what went wrong without a secret, an address, a URL or a body", async () => {
  const broken = () => {
    throw new TypeError("private-error at https://google.test/private-path");
  };
  net.google = broken;
  net.azure = NOT_READY;
  net.resend = () => new Response("private-body owner@example.test", { status: 422 });
  await minutes(3);
  net.resend = broken;
  net.azure = () => Response.json({ ready: true });
  await minutes(2);
  await minute({ RESEND_API_KEY: undefined });
  net.azure = broken;
  const init = { method: "POST", body: "private-body", headers: { Cookie: "private-cookie" } };
  const answer = await (await send("https://health.test/private-path?code=private-code", init)).text();
  await post("activate", { side: "private-side" });

  const logged = JSON.stringify(lines);
  for (const line of [
    "check: google failed, 3 in a row",
    "check: the standby isn't ready",
    "check: moved to azure",
    "email: Resend answered 422",
    "email: no answer from Resend",
    "proxy: no answer from azure",
  ]) {
    expect(logged).toContain(line);
  }
  for (const secret of PRIVATE) {
    expect(logged).not.toContain(secret);
    expect(answer + JSON.stringify(await status())).not.toContain(secret);
  }
});

it("logs nothing while all is well", async () => {
  await minutes(2);
  net.google = () => new Response("ok");
  await send("https://health.test/");

  expect(lines).toEqual([]);
});
