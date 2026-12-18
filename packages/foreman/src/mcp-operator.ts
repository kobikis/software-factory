/**
 * Who runs an MCP connection's server (#256, ADR-0017): a read from one
 * connection doesn't close another's On tools when the two have the same
 * operator, since that operator already holds what was read. It is a
 * security boundary, so every doubt splits operators apart, never joins them.
 *
 * The operator is the registrable domain of the URL's host
 * (`gmailmcp.googleapis.com` → `googleapis.com`), except:
 * - on shared hosting, where anyone gets a name (`alice.vercel.app`), it is
 *   the whole host, with its port;
 * - on a host that serves many operators' servers by path
 *   (`server.smithery.ai/@alice/…`), it is the host and the path's first part;
 * - for `localhost`, an IP address or a single-label host, it is the whole
 *   host, with its port.
 * A URL that doesn't parse is its own operator.
 */
export function mcpOperator(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const port = parsed.port === "" ? "" : `:${parsed.port}`;
  const whole = `${hostname}${port}`;
  if (hostname === "" || hostname === "localhost" || hostname.endsWith(".localhost") || isIpAddress(hostname) || !hostname.includes(".")) return whole;
  const registrable = registrableDomain(hostname);
  if (SHARED_HOSTING.has(registrable)) return whole;
  if (PATH_HOSTED.has(registrable)) {
    const first = parsed.pathname.split("/").find((part) => part !== "");
    return first === undefined ? whole : `${whole}/${first}`;
  }
  return registrable;
}

function isIpAddress(hostname: string): boolean {
  // The URL parser writes every IPv4 form as four numbers, and IPv6 in brackets.
  return hostname.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(hostname);
}

/** The public suffix and one label before it, or the whole host when it is a public suffix itself. */
function registrableDomain(hostname: string): string {
  const labels = hostname.split(".");
  const suffix = publicSuffixLabels(labels);
  return labels.length <= suffix ? hostname : labels.slice(-(suffix + 1)).join(".");
}

/** How many labels the host's public suffix has: two for a listed or likely multi-label suffix, else one. */
function publicSuffixLabels(labels: readonly string[]): number {
  if (labels.length < 2) return 1;
  const [second, top] = labels.slice(-2) as [string, string];
  if (MULTI_LABEL_SUFFIXES.has(`${second}.${top}`)) return 2;
  // A generic second level under a country code (co.xx, com.xx, org.xx…) is taken as a suffix even when unlisted:
  // a wrong guess only splits one operator in two, never joins two.
  return top.length === 2 && GENERIC_SECOND_LEVELS.has(second) ? 2 : 1;
}

/** Second-level names that country codes commonly hand out under, as public suffixes. */
const GENERIC_SECOND_LEVELS = new Set(["ac", "co", "com", "edu", "gen", "go", "gob", "gov", "gv", "id", "ltd", "me", "mil", "ne", "net", "nic", "or", "org", "plc", "sch"]);

/** Multi-label public suffixes beyond those `GENERIC_SECOND_LEVELS` already covers. */
const MULTI_LABEL_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.jp",
  "ne.jp",
  "or.jp",
  "co.kr",
  "com.br",
  "com.cn",
  "com.hk",
  "com.sg",
  "com.tw",
  "com.mx",
  "co.in",
  "co.za",
  "co.il",
  "com.tr",
]);

/** Hosting where anyone gets a name under the domain: the whole host is the operator. */
const SHARED_HOSTING = new Set([
  "vercel.app",
  "netlify.app",
  "workers.dev",
  "pages.dev",
  "herokuapp.com",
  "onrender.com",
  "fly.dev",
  "github.io",
  "ngrok-free.app",
  "ngrok-free.dev",
  "ngrok.io",
  "ngrok.app",
  "ngrok.dev",
  "trycloudflare.com",
  "run.app",
  "appspot.com",
  "cloudfunctions.net",
  "azurewebsites.net",
  "amazonaws.com",
  "cloudfront.net",
  "railway.app",
  "deno.dev",
  "deno.net",
  "replit.app",
  "modal.run",
  "web.app",
  "firebaseapp.com",
  "gitlab.io",
  "glitch.me",
  "supabase.co",
  "val.run",
]);

/** Hosts that serve many operators' MCP servers, each under its own path. */
const PATH_HOSTED = new Set(["smithery.ai"]);
