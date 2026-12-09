import { request } from '@playwright/test';
import { getEnvConfig } from '../config/env';

/**
 * ============================================================
 * SailPoint IdentityIQ - Reusable OAuth Authentication
 * ============================================================
 *
 * [Anusha - ADAPTED]
 * OAuth 2.0 client_credentials authentication logic originates
 * from the existing IIQTaskRunner implementation.
 *
 * [EXISTING - REUSED]
 * Uses our framework's getEnvConfig() instead of introducing
 * another properties file reader.
 *
 * [NEW - FRAMEWORK]
 * Authentication is separated into its own reusable component.
 * This allows Task, Schema, Identity and Workflow services
 * to share the same authentication functionality.
 *
 * ============================================================
 */

export class IIQAuth {

  static async getAccessToken(): Promise<string> {

    // [EXISTING - REUSED]
    // Load the selected environment using our existing framework.
    const env = getEnvConfig();

    // [EXISTING - REUSED]
    // Read OAuth credentials through EnvConfig.require().
    const clientId = env.require('iiq.client.id');
    const clientSecret = env.require('iiq.client.secret');

    // [NEW - FRAMEWORK]
    // Support environment-specific OAuth token endpoints.
    const tokenUrl = env.get(
      'iiq.oauth.token.url',
      `${env.baseUrl}/oauth2/token`
    )!;

    // [NEW - FRAMEWORK]
    // Make the API request timeout configurable.
    const timeout = env.getNumber(
      'iiq.api.timeout',
      60000
    );

    // [Anusha - ADAPTED]
    // Encode OAuth client credentials using Basic authentication.
    const basicAuth = Buffer.from(
      `${clientId}:${clientSecret}`
    ).toString('base64');

    // [Anusha - ADAPTED]
    // Create an independent Playwright API request context.
    //
    // [NEW - FRAMEWORK]
    // Apply existing environment HTTPS and timeout settings.
    const api = await request.newContext({
      ignoreHTTPSErrors: env.ignoreHttpsErrors,
      timeout
    });

    try {

      // [Anusha - ADAPTED]
      // Request an OAuth access token using client_credentials.
      const response = await api.post(tokenUrl, {

        headers: {
          Authorization: `Basic ${basicAuth}`,
          Accept: 'application/json'
        },

        form: {
          grant_type: 'client_credentials'
        }

      });

      // [Anusha - ADAPTED]
      // Validate the OAuth HTTP response.
      //
      // [NEW - FRAMEWORK]
      // Avoid exposing authentication response bodies in errors.
      if (!response.ok()) {

        throw new Error(
          `IdentityIQ OAuth authentication failed. HTTP ${response.status()}`
        );

      }

      // [Anusha - ADAPTED]
      // Extract the access token from the OAuth response.
      const result = await response.json();

      if (
        typeof result.access_token !== 'string' ||
        !result.access_token
      ) {

        throw new Error(
          'IdentityIQ OAuth response does not contain a valid access_token'
        );

      }

      return result.access_token;

    } finally {

      // [Anusha - ADAPTED]
      // Dispose of the temporary authentication request context.
      await api.dispose();

    }

  }

}