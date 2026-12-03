import type { ZodType } from "zod";
import { ApiContractError, ApiError } from "./errors";

export interface ApiClient {
  get<T>(
    path: string,
    schema: ZodType<T>,
    signal?: AbortSignal,
    headers?: HeadersInit,
  ): Promise<T>;
  post<T>(
    path: string,
    schema: ZodType<T>,
    body: unknown,
    headers?: HeadersInit,
  ): Promise<T>;
  put<T>(
    path: string,
    schema: ZodType<T>,
    body: unknown,
    headers?: HeadersInit,
  ): Promise<T>;
  delete<T>(
    path: string,
    schema: ZodType<T>,
    body?: unknown,
    headers?: HeadersInit,
  ): Promise<T>;
  postForm<T>(path: string, schema: ZodType<T>, body: FormData): Promise<T>;
  download(path: string): Promise<{ blob: Blob; filename: string | null }>;
}

export function createApiClient(baseUrl: string, timeoutMs: number): ApiClient {
  const base = baseUrl.replace(/\/$/, "");
  async function request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    schema: ZodType<T>,
    body?: unknown,
    headers?: HeadersInit,
    externalSignal?: AbortSignal,
  ) {
    const url = `${base}${path}`;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort("request timeout"), timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeout.signal])
      : timeout.signal;
    try {
      const requestHeaders = new Headers(headers);
      requestHeaders.set("Accept", "application/json");
      if (body !== undefined)
        requestHeaders.set("Content-Type", "application/json");
      const init: RequestInit = {
        method,
        headers: requestHeaders,
        signal,
      };
      if (body !== undefined) init.body = JSON.stringify(body);
      const response = await fetch(url, init);
      if (!response.ok) {
        throw new ApiError(
          `El backend respondió con HTTP ${response.status}.`,
          url,
          response.status,
        );
      }
      const responseBody: unknown = await response.json();
      const result = schema.safeParse(responseBody);
      if (!result.success) throw new ApiContractError(url, result.error);
      return result.data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const message = timeout.signal.aborted
        ? "Tiempo de espera agotado al consultar el backend."
        : "Backend no disponible.";
      throw new ApiError(message, url, null, error);
    } finally {
      clearTimeout(timer);
    }
  }
  async function postForm<T>(path: string, schema: ZodType<T>, body: FormData) {
    const url = `${base}${path}`;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort("request timeout"), timeoutMs);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { Accept: "application/json" },
        body,
        signal: timeout.signal,
      });
      if (!response.ok)
        throw new ApiError(
          `El backend respondió con HTTP ${response.status}.`,
          url,
          response.status,
        );
      const result = schema.safeParse(await response.json());
      if (!result.success) throw new ApiContractError(url, result.error);
      return result.data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        timeout.signal.aborted
          ? "Tiempo de espera agotado al consultar el backend."
          : "Backend no disponible.",
        url,
        null,
        error,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  async function download(path: string) {
    const url = `${base}${path}`;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort("request timeout"), timeoutMs);
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/octet-stream" },
        signal: timeout.signal,
      });
      if (!response.ok)
        throw new ApiError(
          `El backend respondió con HTTP ${response.status}.`,
          url,
          response.status,
        );
      const disposition = response.headers.get("Content-Disposition");
      const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      return {
        blob: await response.blob(),
        filename: encoded ? decodeURIComponent(encoded) : null,
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        timeout.signal.aborted
          ? "Tiempo de espera agotado al consultar el backend."
          : "Backend no disponible.",
        url,
        null,
        error,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    get: (path, schema, signal, headers) =>
      request("GET", path, schema, undefined, headers, signal),
    post: (path, schema, body, headers) =>
      request("POST", path, schema, body, headers),
    put: (path, schema, body, headers) =>
      request("PUT", path, schema, body, headers),
    delete: (path, schema, body, headers) =>
      request("DELETE", path, schema, body, headers),
    postForm,
    download,
  };
}
