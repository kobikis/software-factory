/**
 * What a sealed sandbox gateway (a Benchmark's) refuses on top of any other:
 * every way a sandbox could look up the finished change its task was made
 * from. The Target Repos are public, so that is GitHub, whatever the
 * allowlist says, and anything Anthropic's servers would search for or fetch.
 */

/** GitHub's own domains, each with every subdomain: git, the API, Pages, packages, raw files, archives and release downloads. */
const GITHUB_DOMAINS = ["github.com", "githubusercontent.com", "githubassets.com", "githubapp.com", "github.io", "github.dev", "ghcr.io", "git.io"];

export function isGitHubHost(host: string): boolean {
  const name = host.toLowerCase();
  return GITHUB_DOMAINS.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

/** The most of a tunnel's first bytes read to find the host its TLS asks for. */
const MAX_CLIENT_HELLO = 64 * 1024;

/**
 * The host a TLS client asks for (its ClientHello's server name), from a
 * tunnel's first bytes: `undefined` while more bytes are needed, `null` when
 * they name none or aren't TLS. A registry behind a CDN shares its addresses
 * with other sites, GitHub's downloads among them, so the tunnel's own host
 * name doesn't say which one the client then asks for.
 */
export function tlsServerName(bytes: Buffer): string | null | undefined {
  try {
    const hello = clientHello(bytes);
    if (hello === undefined) return bytes.length >= MAX_CLIENT_HELLO ? null : undefined;
    if (hello === null) return null;
    // After the version and random: the session id, cipher suites and compression methods, then the extensions.
    let at = 34;
    at += 1 + hello.readUInt8(at);
    at += 2 + hello.readUInt16BE(at);
    at += 1 + hello.readUInt8(at);
    const end = at + 2 + hello.readUInt16BE(at);
    at += 2;
    while (at < end) {
      const type = hello.readUInt16BE(at);
      const length = hello.readUInt16BE(at + 2);
      // server_name: a list's length, then one entry: its kind (0, a host name), its length and the name.
      if (type === 0) {
        if (hello.readUInt8(at + 6) !== 0) return null;
        const name = hello.subarray(at + 9, at + 9 + hello.readUInt16BE(at + 7));
        return name.length + 5 === length ? name.toString("latin1").toLowerCase() : null;
      }
      at += 4 + length;
    }
    return null;
  } catch {
    // It ends before what it says it holds.
    return null;
  }
}

/** The ClientHello's body, put together from as many TLS records as it takes; `undefined` while it isn't all there, `null` when it isn't one. */
function clientHello(bytes: Buffer): Buffer | null | undefined {
  const fragments: Buffer[] = [];
  let at = 0;
  for (;;) {
    if (at < bytes.length && bytes[at] !== 22) return null;
    if (bytes.length < at + 5) return undefined;
    const end = at + 5 + bytes.readUInt16BE(at + 3);
    if (bytes.length < end) return undefined;
    fragments.push(bytes.subarray(at + 5, end));
    at = end;
    const handshake = Buffer.concat(fragments);
    if (handshake.length < 4) continue;
    if (handshake[0] !== 1) return null;
    const length = handshake.readUIntBE(1, 3);
    if (handshake.length >= 4 + length) return handshake.subarray(4, 4 + length);
  }
}
