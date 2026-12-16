/**
 * Whether an address or a host name is on the public internet: not this
 * Mac, the local network, the tailnet or Docker (ADR-0017), for an MCP
 * connection's URL as the owner saves it. Twin: isPublicWebUrl's name rules
 * and isPublicAddress in the assistant package's web-fetch.ts, which the
 * Assistant gateway checks again after DNS. The foreman package can't import
 * that file (the assistant package depends on this one), so change both
 * together; public-address.test.ts in the assistant package holds them to
 * the same answers.
 */

/**
 * Whether a URL's host name could be on the public internet by its name
 * alone: not a bare intranet name, an IPv6 literal, a private IPv4 literal,
 * shorthand or hex IPv4, or a local, tailnet or Docker suffix.
 */
export function hostNameIsPublic(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "" || !host.includes(".") || host.includes(":")) return false; // bare intranet names and IPv6 literals
  if (isIpv4(host)) return isPublicAddress(host);
  if (/^[\d.]+$/.test(host) || /^0x/i.test(host)) return false; // shorthand or hex IPv4
  return ![".localhost", ".local", ".internal", ".lan", ".home.arpa", ".ts.net"].some((suffix) => `.${host}`.endsWith(suffix));
}

/** Whether `value` is a literal IPv4 address. */
export function isIpv4(value: string): boolean {
  return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(value);
}

/** IPv4 ranges that are not the public web, as [first octets, prefix length]. */
const NOT_PUBLIC_V4: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 0, 0, 8], // "this network"
  [10, 0, 0, 0, 8], // private
  [100, 64, 0, 0, 10], // carrier-grade NAT, which Tailscale uses
  [127, 0, 0, 0, 8], // loopback
  [169, 254, 0, 0, 16], // link-local, including the cloud metadata service
  [172, 16, 0, 0, 12], // private, including Docker's bridge networks
  [192, 0, 0, 0, 24], // IETF protocol assignments
  [192, 0, 2, 0, 24], // documentation
  [192, 88, 99, 0, 24], // 6to4 relay
  [192, 168, 0, 0, 16], // private, including Docker Desktop's host.docker.internal
  [198, 18, 0, 0, 15], // benchmarking
  [198, 51, 100, 0, 24], // documentation
  [203, 0, 113, 0, 24], // documentation
  [224, 0, 0, 0, 4], // multicast
  [240, 0, 0, 0, 4], // reserved and broadcast
];

function v4Number(address: string): number {
  return address.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

function publicV4(address: string): boolean {
  const value = v4Number(address);
  return !NOT_PUBLIC_V4.some(([a, b, c, d, bits]) => {
    const size = 2 ** (32 - bits);
    const start = v4Number(`${a}.${b}.${c}.${d}`);
    return value >= start && value < start + size;
  });
}

/** The eight 16-bit groups of an IPv6 address, or undefined if it isn't one. */
function v6Groups(address: string): number[] | undefined {
  let text = address.toLowerCase().replace(/%.*$/, "");
  const embedded = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (embedded) {
    if (!isIpv4(embedded[2]!)) return undefined;
    const value = v4Number(embedded[2]!);
    text = `${embedded[1]}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0]!);
  const tail = halves.length === 2 ? parse(halves[1]!) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return undefined;
  return groups.map((group) => parseInt(group, 16));
}

function publicV6(groups: number[]): boolean {
  const [first = 0] = groups;
  const zerosUntil = (n: number) => groups.slice(0, n).every((group) => group === 0);
  const embeddedV4 = () => `${groups[6]! >> 8}.${groups[6]! & 255}.${groups[7]! >> 8}.${groups[7]! & 255}`;
  if (zerosUntil(8)) return false; // unspecified
  if (zerosUntil(7) && groups[7] === 1) return false; // loopback
  if (zerosUntil(5) && groups[5] === 0xffff) return publicV4(embeddedV4()); // IPv4-mapped
  if (zerosUntil(6)) return false; // IPv4-compatible (deprecated)
  if (first === 0x64 && groups[1] === 0xff9b) return publicV4(embeddedV4()); // NAT64
  if ((first & 0xfe00) === 0xfc00) return false; // unique local, including Tailscale's fd7a:115c:a1e0::/48
  if ((first & 0xffc0) === 0xfe80) return false; // link-local
  if ((first & 0xff00) === 0xff00) return false; // multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return false; // documentation
  return true;
}

/**
 * Whether an address is on the public web: not loopback, private, link-local
 * (the cloud metadata service), carrier-grade NAT (the tailnet), unique local,
 * Docker-internal, multicast or reserved.
 */
export function isPublicAddress(address: string): boolean {
  if (isIpv4(address)) return publicV4(address);
  const groups = v6Groups(address);
  return groups !== undefined && publicV6(groups);
}
