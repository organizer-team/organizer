/**
 * Reads the OpenID Connect discovery document of `issuer` and returns its
 * `jwks_uri`. The document's `issuer` must equal `issuer` exactly; any failure
 * (including a 10 s timeout) throws a clear Error.
 */
export async function discoverJwksUri(
  issuer: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000,
): Promise<URL> {
  const fail = (reason: string): Error =>
    new Error(`OIDC discovery failed for ${issuer}: ${reason}`);
  const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw fail(`request to ${url} timed out after ${timeoutMs} ms`);
    }
    throw fail(`request to ${url} failed (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!res.ok) throw fail(`${url} returned HTTP ${res.status}`);
  let doc: unknown;
  try {
    doc = await res.json();
  } catch {
    throw fail(`${url} did not return JSON`);
  }
  if (typeof doc !== 'object' || doc === null) throw fail('discovery document is not an object');
  const { jwks_uri: jwksUri, issuer: docIssuer } = doc as Record<string, unknown>;
  if (typeof docIssuer !== 'string' || docIssuer !== issuer) {
    throw fail(`discovery document issuer ${JSON.stringify(docIssuer)} does not match`);
  }
  if (typeof jwksUri !== 'string' || jwksUri === '')
    throw fail('discovery document has no jwks_uri');
  try {
    return new URL(jwksUri);
  } catch {
    throw fail(`jwks_uri ${JSON.stringify(jwksUri)} is not a URL`);
  }
}
