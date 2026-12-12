export interface LaunchAgentOptions {
  /** The launchd job label, e.g. `local.software-factory`. */
  readonly label: string;
  /** Absolute path of the launcher script that loads the env file, picks the bind address and starts the UI server. */
  readonly launcher: string;
  /** The repo checkout the service runs from. */
  readonly workingDirectory: string;
  /** PATH for the service: launchd starts jobs with a bare PATH, so node, npm, git and gh must be on it. */
  readonly path: string;
  /** Where the service's stdout and stderr go. */
  readonly logFile: string;
}

/**
 * Renders the per-user LaunchAgent that runs the factory (the UI server, its in-process Foreman and the
 * Slack Surface, per ADR-0008) as a background service: it starts at login (`RunAtLoad`) and launchd
 * restarts it whenever it exits, whatever the exit code (`KeepAlive` true), at most once every 10 seconds.
 * A drain (Restart when idle, `npm run restart:drain`) relies on that: it exits with 75 once nothing is at work.
 * FACTORY_SERVICE_LABEL tells the server it runs as the service, so Settings →
 * Agents can offer Restart now (the server exits and launchd starts it again).
 *
 * Secrets such as Slack tokens are deliberately not in the plist; the launcher reads them from the
 * owner's env file at start.
 */
export function renderLaunchAgent(options: LaunchAgentOptions): string {
  const s = (value: string) => `<string>${escapeXml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${s(options.label)}
  <key>ProgramArguments</key>
  <array>
    ${s(options.launcher)}
  </array>
  <key>WorkingDirectory</key>
  ${s(options.workingDirectory)}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    ${s(options.path)}
    <key>NODE_ENV</key>
    <string>production</string>
    <key>FACTORY_SERVICE_LABEL</key>
    ${s(options.label)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  ${s(options.logFile)}
  <key>StandardErrorPath</key>
  ${s(options.logFile)}
</dict>
</plist>
`;
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
