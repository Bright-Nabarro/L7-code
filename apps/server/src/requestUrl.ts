import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https`. Effect 4.1
 * stopped reading it, but TLS-terminating proxies in front of the server
 * (Tailscale Serve, tunnels) rely on it for OAuth, DPoP and pairing URLs.
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  Option.map(
    HttpServerRequest.toURL(
      request.headers["x-forwarded-proto"] === "https" && request.protocol !== "https"
        ? request.modify({ protocol: "https" })
        : request,
    ),
    (url) => {
      const rawPrefix = request.headers["x-forwarded-prefix"];
      if (typeof rawPrefix !== "string") return url;
      const prefix = rawPrefix.trim().replace(/\/+$/u, "");
      if (!/^\/env\/[A-Za-z0-9._~%-]+$/u.test(prefix)) return url;
      const next = new URL(url.toString());
      if (!next.pathname.startsWith(`${prefix}/`) && next.pathname !== prefix) {
        next.pathname = `${prefix}${next.pathname.startsWith("/") ? next.pathname : `/${next.pathname}`}`;
      }
      return next;
    },
  );
