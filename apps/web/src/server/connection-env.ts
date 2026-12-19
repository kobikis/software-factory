// The env as what the factory runs uses it: the env file's values, with each
// connection's Keychain values filled in (`effectiveEnv` in ./connections).
// Kept on globalThis, like the Foreman, so every route, new Runs and the
// Supervisor see the same one. Until the connections are resolved at start,
// it is the process's own env.
const holder = globalThis as typeof globalThis & {
  __softwareFactoryConnectionEnv?: Readonly<Record<string, string | undefined>>;
};

/** The env with connection values filled in. Its values are secrets: pass them only to what needs them. */
export function connectionEnv(): Readonly<Record<string, string | undefined>> {
  return holder.__softwareFactoryConnectionEnv ?? process.env;
}

export function setConnectionEnv(env: Readonly<Record<string, string | undefined>>): void {
  holder.__softwareFactoryConnectionEnv = env;
}
