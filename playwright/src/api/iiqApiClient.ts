import { APIRequestContext, APIResponse, request } from '@playwright/test';
import { getEnvConfig } from '../config/env';
import { IIQAuth } from './iiqAuth';

/**
 * Reusable IdentityIQ SCIM HTTP client.
 *
 * [EXISTING - REUSED] Uses the framework's selected EnvConfig.
 * [FRIEND - ADAPTED] Uses Playwright APIRequestContext and Bearer authentication.
 * [NEW - FRAMEWORK] Centralizes GET/POST/PUT/PATCH/DELETE and HTTP error handling.
 *
 * Call dispose() after using the client. Do not log tokens or full auth responses.
 */
export class IIQApiClient {
  private constructor(
    private readonly api: APIRequestContext,
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
  ) {}

  /** [NEW - FRAMEWORK] Factory: authenticate once for this client instance. */
  static async create(): Promise<IIQApiClient> {
    // [EXISTING - REUSED] Use TEST_ENV and existing property overrides.
    const env = getEnvConfig();
    const baseUrl = (env.get('iiq.scim.url') ?? `${env.baseUrl}/scim/v2`).replace(/\/+$/, '');
    const timeoutMs = env.getNumber('iiq.api.timeout', 60_000);

    // [FRIEND - ADAPTED] Obtain an OAuth token using the extracted auth component.
    const token = await IIQAuth.getAccessToken();
    const api = await request.newContext({
      ignoreHTTPSErrors: env.ignoreHttpsErrors,
      timeout: timeoutMs,
      extraHTTPHeaders: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/scim+json',
      },
    });
    return new IIQApiClient(api, baseUrl, timeoutMs);
  }

  /** [NEW - FRAMEWORK] Relative SCIM paths only; avoids sending tokens to other hosts. */
  private url(endpoint: string): string {
    if (!endpoint.startsWith('/') || endpoint.startsWith('//') || endpoint.includes('\\') || /[?#]/.test(endpoint)) {
      throw new Error(`API endpoint must be a relative path beginning with / (without query or fragment): ${endpoint}`);
    }
    return `${this.baseUrl}${endpoint}`;
  }

  /** [NEW - FRAMEWORK] Standardized HTTP response validation. */
  private async check(response: APIResponse, method: string, endpoint: string): Promise<APIResponse> {
    if (!response.ok()) {
      // Do not include the body: server error responses may contain sensitive data.
      throw new Error(`IdentityIQ ${method} ${endpoint} failed: HTTP ${response.status()}`);
    }
    return response;
  }

  /** [NEW - FRAMEWORK] Decode JSON when present; return undefined for empty bodies. */
  private async jsonOrUndefined<T>(response: APIResponse): Promise<T | undefined> {
    const body = await response.body();
    return body.length ? (JSON.parse(body.toString('utf8')) as T) : undefined;
  }

  /** [NEW - FRAMEWORK] GET a SCIM resource, optionally with query parameters. */
  async get<T = unknown>(endpoint: string, params?: Record<string, string | number | boolean>): Promise<T> {
    const response = await this.api.get(this.url(endpoint), { params, timeout: this.timeoutMs });
    await this.check(response, 'GET', endpoint);
    return (await this.jsonOrUndefined<T>(response)) as T;
  }

  /** [FRIEND - ADAPTED] SCIM POST request body and content type. */
  async post<T = unknown>(endpoint: string, body: unknown): Promise<T> {
    const response = await this.api.post(this.url(endpoint), {
      data: body,
      headers: { 'Content-Type': 'application/scim+json' },
      timeout: this.timeoutMs,
    });
    await this.check(response, 'POST', endpoint);
    return (await this.jsonOrUndefined<T>(response)) as T;
  }

  /** [NEW - FRAMEWORK] PUT a SCIM resource. */
  async put<T = unknown>(endpoint: string, body: unknown): Promise<T | undefined> {
    const response = await this.api.put(this.url(endpoint), {
      data: body,
      headers: { 'Content-Type': 'application/scim+json' },
      timeout: this.timeoutMs,
    });
    await this.check(response, 'PUT', endpoint);
    return this.jsonOrUndefined<T>(response);
  }

  /** [NEW - FRAMEWORK] PATCH a SCIM resource. */
  async patch<T = unknown>(endpoint: string, body: unknown): Promise<T | undefined> {
    const response = await this.api.patch(this.url(endpoint), {
      data: body,
      headers: { 'Content-Type': 'application/scim+json' },
      timeout: this.timeoutMs,
    });
    await this.check(response, 'PATCH', endpoint);
    return this.jsonOrUndefined<T>(response);
  }

  /** [NEW - FRAMEWORK] DELETE a SCIM resource; handles HTTP 204. */
  async delete(endpoint: string): Promise<void> {
    const response = await this.api.delete(this.url(endpoint), { timeout: this.timeoutMs });
    await this.check(response, 'DELETE', endpoint);
  }

  /** [FRIEND - ADAPTED] Release Playwright's request context. */
  async dispose(): Promise<void> {
    await this.api.dispose();
  }
}
