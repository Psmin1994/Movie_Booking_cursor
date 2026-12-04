import {
  extractErrorMessage,
  HttpError,
  isAbortError,
  NetworkError,
  RequestCancelledError,
  TimeoutError,
} from "./errors.js";

export type FetcherRequestOptions = RequestInit & {
  timeoutMs?: number;
};

export type CreateFetcherOptions = {
  baseUrl: string;
  timeoutMs?: number;
  credentials?: RequestCredentials;
};

export type Fetcher = <T = unknown>(
  path: string,
  options?: FetcherRequestOptions,
) => Promise<T>;

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function resolveRequestUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedBase = normalizeBaseUrl(baseUrl);
  return `${normalizedBase}${path.startsWith("/") ? path : `/${path}`}`;
}

function parseBody(body: string | null): unknown {
  if (body === null || body.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): {
  signal: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeoutId);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
    didTimeout: () => timedOut,
  };
}

export function createFetcher(options: CreateFetcherOptions): Fetcher {
  const { baseUrl, timeoutMs: defaultTimeoutMs, credentials } = options;

  return async function fetcher<T = unknown>(
    path: string,
    requestOptions: FetcherRequestOptions = {},
  ): Promise<T> {
    const { timeoutMs: requestTimeoutMs, signal: externalSignal, ...init } =
      requestOptions;
    const timeoutMs = requestTimeoutMs ?? defaultTimeoutMs;

    const timeout =
      typeof timeoutMs === "number" && timeoutMs > 0
        ? createTimeoutSignal(timeoutMs, externalSignal ?? undefined)
        : undefined;

    const requestInit: RequestInit = {
      ...init,
      credentials: init.credentials ?? credentials,
      signal: timeout?.signal ?? externalSignal,
    };

    let response: Response;
    try {
      response = await fetch(resolveRequestUrl(baseUrl, path), requestInit);
    } catch (error) {
      timeout?.cleanup();
      if (timeout?.didTimeout()) {
        throw new TimeoutError("Request timed out", {
          timeoutMs,
          cause: error,
        });
      }
      if (isAbortError(error) || externalSignal?.aborted) {
        throw new RequestCancelledError("Request was cancelled", error);
      }
      throw new NetworkError("Network request failed", error);
    }

    timeout?.cleanup();

    const bodyText = [204, 205, 304].includes(response.status)
      ? null
      : await response.text();
    const data = parseBody(bodyText);

    if (!response.ok) {
      throw new HttpError(
        response.status,
        data ?? bodyText,
        response.headers,
        extractErrorMessage(data, `HTTP ${response.status}`),
      );
    }

    if (bodyText && data === undefined) {
      throw new Error("Failed to parse response body");
    }

    return data as T;
  };
}
