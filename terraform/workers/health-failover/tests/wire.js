import { Response } from "miniflare";

/**
 * The far end of the Worker's real connections, in Node. Every host but Google's is dead.
 * @param {import("miniflare").Request} request
 */
export async function network(request) {
  const url = new URL(request.url);
  if (url.host !== "google.test") return new Response("no such host", { status: 530 });
  switch (url.pathname) {
    case "/redirect":
      return new Response(null, { status: 303, headers: { Location: "/echo" } });
    case "/cookies":
      return new Response("signed in", {
        headers: [
          ["Set-Cookie", "session=a; Path=/; HttpOnly"],
          ["Set-Cookie", "csrf=b; Expires=Thu, 01 Jan 2032 00:00:00 GMT"],
        ],
      });
    case "/broken":
      return Response.json({ detail: "storage is down" }, { status: 503, headers: { "Retry-After": "7" } });
    default:
      return Response.json({
        method: request.method,
        url: request.url,
        headers: [...request.headers],
        body: await request.text(),
      });
  }
}
