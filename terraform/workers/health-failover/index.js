import { DurableObject } from "cloudflare:workers";

/**
 * @typedef {object} Env
 * @property {DurableObjectNamespace<Failover>} FAILOVER
 * @property {string} CONTROL_HOST
 * @property {string} PUBLIC_HOST
 * @property {string} GOOGLE_ORIGIN
 * @property {string} AZURE_ORIGIN
 * @property {string} EMAIL_FROM
 * @property {string} [ADMIN_TOKEN]
 * @property {string} [RESEND_API_KEY]
 * @property {string} [ALERT_EMAIL_TO]
 */

/** @typedef {"google" | "azure"} Side */

/**
 * @typedef {object} Email
 * @property {string} id
 * @property {string} subject
 * @property {string} text
 */

/**
 * @typedef {object} State
 * @property {Side} active
 * @property {boolean} frozen
 * @property {boolean} drill treat Google as down
 * @property {string | null} since when the active side last changed
 * @property {number} failures Google's failed checks in a row
 * @property {boolean} warned the standby wasn't ready, and this outage's email says so
 * @property {Email[]} emails not yet accepted by Resend, oldest first
 * @property {number} version changes on every save, so a check can tell it has been overtaken
 */

const TROUBLE = "health is having trouble";
const ADVICE =
  "If you were saving something, it may not have gone through: check before entering it again. Try again shortly.";
const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${TROUBLE}</title>
    <style>
      :root { color-scheme: light dark; }
      body { font: 1.125rem/1.5 system-ui, sans-serif; max-width: 32rem; margin: 20vh auto 0; padding: 0 1.5rem; }
      h1 { font-size: 1.5rem; }
    </style>
  </head>
  <body>
    <main>
      <h1>${TROUBLE}</h1>
      <p>${ADVICE}</p>
    </main>
  </body>
</html>
`;

/** @type {State} */
const FRESH = {
  active: "google",
  frozen: false,
  drill: false,
  since: null,
  failures: 0,
  warned: false,
  emails: [],
  version: 0,
};

const FAILURES_TO_SWITCH = 3;
const GOOGLE_TIMEOUT_MS = 20_000;
const AZURE_TIMEOUT_MS = 30_000;
const RESEND_TIMEOUT_MS = 10_000;
// Unlike `cache: "no-store"`, adds no headers to the request.
const NEVER_CACHE = { cacheTtl: -1 };
const NO_STORE = { "Cache-Control": "no-store" };
const SHORTEST_TOKEN = 32;

/** @extends {DurableObject<Env>} */
export class Failover extends DurableObject {
  /** @returns {State} */
  read() {
    return this.ctx.storage.kv.get("state") ?? FRESH;
  }

  /** @param {Partial<State>} change */
  #save(change) {
    const before = this.read();
    const state = { ...before, ...change, version: before.version + 1 };
    if (state.active !== before.active) state.since = new Date().toISOString();
    this.ctx.storage.kv.put("state", state);
    return state;
  }

  freeze() {
    // Frozen stops the checks, so a drill left on would never move anyone off google.
    const { active, drill } = this.read();
    return this.#save({ frozen: true, drill: drill && active !== "google" });
  }

  /** @param {Side} side */
  activate(side) {
    return this.#save({ active: side, frozen: false, drill: false, failures: 0, warned: false });
  }

  /** Returns nothing if it refused. */
  drill() {
    const { active, frozen } = this.read();
    return frozen && active === "google" ? null : this.#save({ drill: true });
  }

  /**
   * Returns nothing if it recorded nothing. A failure only counts if the state is still at
   * `version`; a healthy answer always does, so it also stops a move being decided meanwhile.
   * @param {number} version @param {boolean} healthy
   */
  recordCheck(version, healthy) {
    const { active, drill, failures, version: now } = this.read();
    if (healthy) return active === "google" && !drill ? this.#save({ failures: 0, warned: false }) : null;
    return now === version ? this.#save({ failures: failures + 1 }) : null;
  }

  /** Whether it moved to Azure. @param {number} version @param {boolean} ready */
  recordStandby(version, ready) {
    const { version: now, drill, warned, emails } = this.read();
    if (now !== version) return false;
    if (ready) this.#save({ active: "azure", emails: [...emails, movedEmail(drill)] });
    else if (!warned) this.#save({ warned: true, emails: [...emails, stuckEmail(drill)] });
    return ready;
  }

  /** @param {string} id */
  emailSent(id) {
    const state = this.read();
    const emails = state.emails.filter((email) => email.id !== id);
    // Not #save: a new version would throw away a check in flight.
    this.ctx.storage.kv.put("state", { ...state, emails });
  }
}

/** @param {boolean} drill */
function stuckEmail(drill) {
  return compose(drill, "health is down and its standby on Azure isn't ready", [
    `Google failed ${FAILURES_TO_SWITCH} checks in a row by ${new Date().toUTCString()}, and the standby didn't say it could take over.`,
    "health still points at Google, so people may see an error page.",
    "The standby is asked again each minute until Google is back. You'll get another email if health moves.",
  ]);
}

/** @param {boolean} drill */
function movedEmail(drill) {
  return compose(drill, "health has moved to its standby on Azure", [
    `Google failed ${FAILURES_TO_SWITCH} checks in a row, so health moved to Azure at ${new Date().toUTCString()}.`,
    "Anything saved just before may be missing there until you move back.",
    "It won't move back by itself. Once Google is well, run the health-failback job.",
  ]);
}

/** @param {boolean} drill @param {string} subject @param {string[]} paragraphs @returns {Email} */
function compose(drill, subject, paragraphs) {
  if (drill) {
    subject = `Drill: ${subject}`;
    paragraphs = ["This is a drill: Google was only treated as down.", ...paragraphs];
  }
  return { id: crypto.randomUUID(), subject, text: paragraphs.join("\n\n") };
}

/** @param {Env} env */
function failoverOf(env) {
  // The hint only counts when the object is first made, which the cron does from anywhere.
  return env.FAILOVER.getByName("health", { locationHint: "weur" });
}

/** @param {Env} env */
async function check(env) {
  const failover = failoverOf(env);
  const before = await failover.read();
  if (before.active === "azure") {
    // Left alone it sleeps, and the next visitor waits about a minute.
    await azureIsReady(env);
    return;
  }
  if (before.frozen) return;
  const healthy = !before.drill && (await googleIsHealthy(env));
  const after = await failover.recordCheck(before.version, healthy);
  if (!after || healthy) return;
  console.warn(`check: google failed, ${after.failures} in a row`);
  // Asked from the first failure to wake it: starting can outlast the timeout.
  const ready = await azureIsReady(env);
  if (after.failures < FAILURES_TO_SWITCH) return;
  if (!ready) console.error("check: the standby isn't ready");
  if (await failover.recordStandby(after.version, ready)) console.error("check: moved to azure");
}

/** @param {Env} env */
async function sendEmails(env) {
  const failover = failoverOf(env);
  for (const email of (await failover.read()).emails) {
    if (!(await send(email, env))) return;
    await failover.emailSent(email.id);
  }
}

/** Whether Resend accepted it. @param {Email} email @param {Env} env */
async function send({ id, subject, text }, env) {
  const key = env.RESEND_API_KEY?.trim();
  const to = env.ALERT_EMAIL_TO?.trim();
  if (!key || !to) {
    console.error("email: RESEND_API_KEY or ALERT_EMAIL_TO isn't set");
    return false;
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": id,
      },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok) console.error(`email: Resend answered ${response.status}`);
    return response.ok;
  } catch {
    console.error("email: no answer from Resend");
    return false;
  }
}

/** @param {Env} env */
async function googleIsHealthy(env) {
  try {
    const response = await probe(`${env.GOOGLE_ORIGIN}/ready`, GOOGLE_TIMEOUT_MS);
    await response.body?.cancel();
    return response.status === 200;
  } catch {
    return false;
  }
}

/** @param {string} url @param {number} timeout */
function probe(url, timeout) {
  return fetch(url, { redirect: "manual", signal: AbortSignal.timeout(timeout), cf: NEVER_CACHE });
}

/** @param {Env} env */
async function azureIsReady(env) {
  try {
    const response = await probe(`${env.AZURE_ORIGIN}/takeover`, AZURE_TIMEOUT_MS);
    // The placeholder image answers 200 to everything.
    return response.status === 200 && JSON.stringify(await response.json()) === '{"ready":true}';
  } catch {
    return false;
  }
}

/**
 * What this copy of the Worker last read, for when it can't: the Durable Object's free daily
 * requests run out before the Worker's. It may be out of date, so each side also checks for
 * itself that it may take a save.
 * @type {Side}
 */
let lastActive = "google";

/** @param {Request} request @param {Env} env */
async function proxy(request, env) {
  let active = lastActive;
  let drill = false;
  try {
    ({ active, drill } = await failoverOf(env).read());
    lastActive = active;
  } catch {
    console.error(`proxy: can't read which side is active, so using ${active}`);
  }
  if (active === "google" && drill) return trouble(request);
  const { origin: publicOrigin, pathname, search } = new URL(request.url);
  const origin = active === "google" ? env.GOOGLE_ORIGIN : env.AZURE_ORIGIN;
  // Joined as text: `new URL("//evil.test/", origin)` would leave the origin.
  const onward = new Request(origin + pathname + search, request);
  // health's forgery check compares Origin with Host. Any other Origin must still fail it.
  if (request.headers.get("Origin") === publicOrigin) onward.headers.set("Origin", origin);
  try {
    const response = await fetch(onward, { redirect: "manual", cf: NEVER_CACHE });
    // health sets this header on every answer, so a 5xx without it is Google's or Cloudflare's own.
    if (response.status < 500 || response.headers.has("Content-Security-Policy")) {
      return withPublicLocation(response, origin, publicOrigin);
    }
    await response.body?.cancel();
    console.error(`proxy: ${active} answered ${response.status}`);
  } catch {
    console.error(`proxy: no answer from ${active}`);
  }
  return trouble(request);
}

/**
 * health builds some redirects from the Host it sees, which is the origin's own.
 * @param {Response} response @param {string} origin @param {string} publicOrigin
 */
function withPublicLocation(response, origin, publicOrigin) {
  const location = response.headers.get("Location") ?? "";
  const [start, host] = /^(?:https?:)?\/\/([^/?#]*)/i.exec(location) ?? [];
  if (!start || host?.toLowerCase().replace(/:(80|443)$/, "") !== new URL(origin).host) return response;
  const changed = new Response(response.body, response);
  changed.headers.set("Location", publicOrigin + location.slice(start.length));
  return changed;
}

/** @param {Request} request */
function trouble(request) {
  const headers = { ...NO_STORE, "Retry-After": "60" };
  if (!request.headers.get("Accept")?.includes("text/html")) {
    return Response.json({ detail: `${TROUBLE}. ${ADVICE}` }, { status: 503, headers });
  }
  return new Response(PAGE, {
    status: 503,
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
}

/** @param {Request} request @param {Env} env */
async function control(request, env) {
  const failover = failoverOf(env);
  const token = (env.ADMIN_TOKEN ?? "").trim();
  const strong = token.length >= SHORTEST_TOKEN;
  const authorised = strong && (await presents(request, token));
  if (request.method === "POST") {
    if (!strong) return refuse(503, "ADMIN_TOKEN is missing or too short");
    if (!authorised) return refuse(401, "wrong token");
  }
  switch (`${request.method} ${new URL(request.url).pathname}`) {
    case "GET /status":
      return answer(await failover.read(), authorised);
    case "POST /freeze":
      return answer(await failover.freeze());
    case "POST /activate": {
      const body = /** @type {any} */ (await request.json().catch(() => null));
      const side = body?.side;
      if (side !== "google" && side !== "azure") return refuse(400, 'send {"side": "google"} or "azure"');
      return answer(await failover.activate(side));
    }
    case "POST /drill": {
      const state = await failover.drill();
      return state ? answer(state) : refuse(409, "saves are frozen: activate a side first");
    }
    default:
      return refuse(404, "not found");
  }
}

/** @param {Request} request @param {string} token */
async function presents(request, token) {
  // Hashed first, as timingSafeEqual only takes equal lengths.
  const given = await sha256(request.headers.get("Authorization") ?? "");
  return crypto.subtle.timingSafeEqual(given, await sha256(`Bearer ${token}`));
}

/** @param {string} text */
function sha256(text) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

/** @param {number} status @param {string} detail */
function refuse(status, detail) {
  return Response.json({ detail }, { status, headers: NO_STORE });
}

/** @param {State} state @param {boolean} [detailed] */
function answer({ active, frozen, failures, drill, since, emails }, detailed) {
  const details = { failures, drill, since, email_waiting: emails.length > 0 };
  return Response.json({ active, frozen, ...(detailed && details) }, { headers: NO_STORE });
}

export default {
  /** @param {Request} request @param {Env} env */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname !== env.CONTROL_HOST && url.hostname !== env.PUBLIC_HOST) {
      return refuse(404, "not found");
    }
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return new Response(null, { status: 308, headers: { ...NO_STORE, Location: url.href } });
    }
    if (url.hostname === env.PUBLIC_HOST) return proxy(request, env);
    try {
      return await control(request, env);
    } catch {
      console.error("control: can't reach the failover state");
      return refuse(503, "can't reach the failover state");
    }
  },

  /** @param {ScheduledController} _controller @param {Env} env */
  async scheduled(_controller, env) {
    await check(env);
    await sendEmails(env);
  },
};
