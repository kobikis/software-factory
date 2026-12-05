/**
 * The supply-chain guards for npm inside the sandbox image (README "Supply-chain guards"): the same
 * defaults as the factory repo's own .npmrc, in the agent's global npm config.
 */

/** npm's global config file in the node image (`$PREFIX/etc/npmrc`, prefix /usr/local). */
export const SANDBOX_NPMRC_PATH = "/usr/local/etc/npmrc";

/**
 * The npm the image upgrades to. Node 22's npm 10 doesn't know min-release-age, which npm 11.10.0
 * added. Pinned to a release older than the minimum release age itself.
 */
export const SANDBOX_NPM_VERSION = "11.21.3";

export const SANDBOX_NPMRC = `# The Software Factory's npm defaults for agents. Installed by the sandbox image; don't edit.
# No version published under 3 days ago (npm 11.10+).
min-release-age=3
# No dependency install scripts. Run one package's with: npm rebuild --ignore-scripts=false <package>
ignore-scripts=true
`;

/**
 * The sandbox image's supply-chain block, root-owned and before the agent user exists. Kept apart
 * from the rest of the template so other changes to the image don't touch it.
 */
export const SANDBOX_NPM_GUARDS = `# --- Supply-chain guards (README "Supply-chain guards") ---
# The agent's global npm config: no version published under 3 days ago, and no dependency install
# scripts. A step below that needs one package's install script runs
# \`npm rebuild --ignore-scripts=false <package>\` after installing it.
RUN npm install -g npm@${SANDBOX_NPM_VERSION}
COPY <<'SANDBOX_NPMRC' ${SANDBOX_NPMRC_PATH}
${SANDBOX_NPMRC}SANDBOX_NPMRC
# --- End of supply-chain guards ---
`;
