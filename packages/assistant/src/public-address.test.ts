import { hostNameIsPublic, isPublicAddress as factorySaysPublic } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { isPublicAddress, isPublicWebUrl } from "./web-fetch.ts";

// The address rules have twins (ADR-0017): the factory checks an MCP
// connection's URL when the owner saves it (the foreman package's
// public-address.ts), and the Assistant gateway checks it again after DNS
// (web-fetch.ts). Neither package can import the other's, so this holds
// them to the same answers.

const ADDRESSES = [
  "93.184.215.14",
  "8.8.8.8",
  "10.0.0.1",
  "100.64.0.1",
  "100.127.255.254",
  "127.0.0.1",
  "169.254.169.254",
  "172.16.0.1",
  "172.31.255.255",
  "192.168.65.254",
  "192.0.2.1",
  "198.18.0.1",
  "224.0.0.1",
  "0.0.0.0",
  "::1",
  "::",
  "::ffff:10.0.0.1",
  "::ffff:93.184.215.14",
  "64:ff9b::10.0.0.1",
  "fd7a:115c:a1e0::1",
  "fe80::1",
  "ff02::1",
  "2001:db8::1",
  "2606:4700::6810:84e5",
];

const HOSTS = [
  "mcp.notion.com",
  "localhost",
  "intranet",
  "host.docker.internal",
  "printer.local",
  "nas.lan",
  "box.home.arpa",
  "notes.tail1234.ts.net",
  "10.1.2.3",
  "93.184.215.14",
  "0x7f.0.0.1",
  "127.1",
  "[::1]",
];

describe("the factory's and the gateway's address rules agree", () => {
  it.each(ADDRESSES)("on the address %s", (address) => {
    expect(factorySaysPublic(address)).toBe(isPublicAddress(address));
  });

  it.each(HOSTS)("on the host name %s", (host) => {
    expect(hostNameIsPublic(host)).toBe(isPublicWebUrl(`https://${host}/mcp`));
  });
});
