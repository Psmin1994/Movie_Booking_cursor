import {
  createFetcher,
  type CreateFetcherOptions,
  type Fetcher,
} from "./fetcher.js";

export type CreateClientFetcherOptions = Omit<
  CreateFetcherOptions,
  "credentials"
>;

export function createClientFetcher(
  options: CreateClientFetcherOptions,
): Fetcher {
  return createFetcher({
    ...options,
    credentials: "include",
  });
}

export type { Fetcher };
