import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";

import { callsTo, DOWN, emails, minute, minutes, net, NOT_READY, OK, post, status } from "./helpers.js";

it("emails once when it moves", async () => {
  net.google = DOWN;

  await minutes(6);

  const [request] = callsTo("api.resend.com");
  expect(request?.url).toBe("https://api.resend.com/emails");
  expect(request?.method).toBe("POST");
  expect(request?.headers.get("Authorization")).toBe("Bearer resend-key");
  expect(await emails()).toEqual([
    {
      from: "health failover <failover@health.test>",
      to: ["owner@example.test"],
      subject: "health has moved to its standby on Azure",
      text: expect.stringContaining("health-failback"),
    },
  ]);
});

it("emails once an outage when the standby isn't ready, and again if it then moves", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  await minutes(6);
  const stuck = "health is down and its standby on Azure isn't ready";
  expect((await emails()).map((email) => email.subject)).toEqual([stuck]);

  net.google = OK;
  await minutes(1);
  net.google = DOWN;
  await minutes(4);
  expect((await emails()).map((email) => email.subject)).toEqual([stuck, stuck]);

  net.azure = () => Response.json({ ready: true });
  await minutes(1);
  const moved = "health has moved to its standby on Azure";
  expect((await emails()).map((email) => email.subject)).toEqual([stuck, stuck, moved]);
});

it.each([
  ["refuses it", () => new Response("quota", { status: 429 })],
  [
    "can't be reached",
    () => {
      throw new TypeError("connection refused");
    },
  ],
])(
  "still moves when Resend %s, and sends the same email each minute until it is taken",
  async (_n, answer) => {
    net.google = DOWN;
    net.resend = answer;
    await minutes(4);
    expect(await status()).toMatchObject({ active: "azure", email_waiting: true });
    expect(callsTo("api.resend.com")).toHaveLength(2);

    net.resend = OK;
    await minutes(2);
    expect(await status()).toMatchObject({ active: "azure", email_waiting: false });
    const keys = callsTo("api.resend.com").map((call) => call.headers.get("Idempotency-Key"));
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBeTruthy();
  },
);

it("gives Resend 10 seconds", async () => {
  const asked = vi.spyOn(AbortSignal, "timeout");
  net.google = DOWN;

  await minutes(3);

  expect(asked).toHaveBeenLastCalledWith(10_000);
});

it("stores the email with the move, so a crash before sending loses nothing", async () => {
  net.google = DOWN;
  await minutes(2);
  const failover = env.FAILOVER.getByName("health");
  const { version } = (await failover.recordCheck((await failover.read()).version, false)) ?? { version: -1 };
  await failover.recordStandby(version, true);
  expect(await status()).toMatchObject({ active: "azure", email_waiting: true });

  await minutes(1);

  expect(await emails()).toHaveLength(1);
});

it.each([{ RESEND_API_KEY: undefined }, { RESEND_API_KEY: "" }, { ALERT_EMAIL_TO: undefined }])(
  "moves without the email's secrets (%j), and sends it once they are set",
  async (missing) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    net.google = DOWN;
    for (let i = 0; i < 3; i++) await minute(missing);

    expect(await status()).toMatchObject({ active: "azure", email_waiting: true });
    expect(callsTo("api.resend.com")).toEqual([]);
    expect(log).toHaveBeenCalledWith("email: RESEND_API_KEY or ALERT_EMAIL_TO isn't set");

    await minutes(1);
    expect(await emails()).toHaveLength(1);
  },
);

it("says in the email that it was a drill", async () => {
  await post("drill");
  await minutes(3);

  expect((await emails())[0].subject).toBe("Drill: health has moved to its standby on Azure");
});

it("doesn't undo a check in flight by sending an email", async () => {
  net.google = DOWN;
  net.azure = NOT_READY;
  net.resend = () => new Response("quota", { status: 429 });
  await minutes(3);
  const { id } = (await env.FAILOVER.getByName("health").read()).emails[0] ?? { id: "" };
  net.google = async () => {
    await env.FAILOVER.getByName("health").emailSent(id);
    return DOWN();
  };

  await minutes(1);

  expect(await status()).toMatchObject({ failures: 4, email_waiting: false });
});
