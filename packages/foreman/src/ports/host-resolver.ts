/**
 * DNS, as the factory uses it: only to check an MCP connection's URL when
 * the owner saves it (ADR-0017), so the owner sees at once why an address
 * isn't on the public internet. The factory never connects to the address;
 * the Assistant gateway checks again, connecting only to what it checked.
 */
export interface HostResolver {
  /** Every address `hostname` resolves to. Rejects when it resolves to none. */
  resolve(hostname: string): Promise<readonly string[]>;
}
