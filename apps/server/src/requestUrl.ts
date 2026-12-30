import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

/** Honors `X-Forwarded-Proto: https` while keeping internal route pathnames unprefixed. */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    request.headers["x-forwarded-proto"] === "https" && request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );

/** External URL with `/env/<id>` from `X-Forwarded-Prefix` for DPoP `htu` checks. */
export const externalRequestUrl = (
  request: HttpServerRequest.HttpServerRequest,
): Option.Option<URL> =>
  Option.map(requestUrl(request), (url) => {
    const rawPrefix = request.headers["x-forwarded-prefix"];
    if (typeof rawPrefix !== "string") return url;
    const prefix = rawPrefix.trim().replace(/\/+$/u, "");
    if (!/^\/env\/[A-Za-z0-9._~%-]+$/u.test(prefix)) return url;
    const next = new URL(url.toString());
    if (!next.pathname.startsWith(`${prefix}/`) && next.pathname !== prefix) {
      next.pathname = `${prefix}${next.pathname.startsWith("/") ? next.pathname : `/${next.pathname}`}`;
    }
    return next;
  });
