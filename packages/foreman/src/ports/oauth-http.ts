/**
 * HTTPS, as the factory uses it for an MCP connection's OAuth sign-in
 * (ADR-0017): reading the server's protected-resource metadata and its
 * authorization server's metadata, registering a client, and trading the
 * owner's authorization code for a refresh token. The Foreman checks every
 * URL (HTTPS, and every address its name resolves to on the public
 * internet) and hands over the address it checked: the port connects only
 * there, never follows a redirect, and sends no credential of the
 * Assistant's MCP connections to an MCP server. The Assistant gateway alone
 * uses the tokens.
 */
export interface OAuthHttp {
  /** One request to `url`, connecting to `address` (already checked), never following a redirect. */
  request(request: OAuthHttpRequest): Promise<OAuthHttpResponse>;
  /**
   * Where the owner's browser is sent for an authorization server's consent
   * page: the URL itself, or, with the test-only fake MCP server, its
   * stand-in on the factory's own loopback.
   */
  browserUrl(url: string): string;
}

export interface OAuthHttpRequest {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly address: string;
  /** Header names in lowercase. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface OAuthHttpResponse {
  readonly status: number;
  /** Header names in lowercase. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The body as text, at most what the port reads (it stops past its own cap). */
  readonly body: string;
}
