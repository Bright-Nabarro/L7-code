export * from "@t3tools/shared/advertisedEndpoint";

export const environmentEndpointUrl = (httpBaseUrl: string, pathname: string): string => {
  const url = new URL(httpBaseUrl);
  const basePath = url.pathname.replace(/\/+$/u, "");
  const normalizedSubpath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  url.pathname = basePath.length > 0 ? `${basePath}${normalizedSubpath}` : normalizedSubpath;
  url.search = "";
  url.hash = "";
  return url.toString();
};
