import {
  createFetcher,
  type CreateFetcherOptions,
  type Fetcher,
} from "./fetcher.js";

export type CreateServerFetcherOptions = Omit<
  CreateFetcherOptions,
  "credentials"
>;

export function createServerFetcher(
  options: CreateServerFetcherOptions,
): Fetcher {
  return createFetcher({
    ...options,
    credentials: "omit",
  });
}

export type { Fetcher };
