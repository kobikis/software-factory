# Production credentials never enter a sandbox

Each Target Repo's Run Recipe declares the secrets it needs. They are held in the host's secret store and injected per Run. Implementers and the Verifier get only dev and test values. A devops Run that genuinely needs real credentials must request them through an Inbox approval, every time. A standing grant is never allowed.

AFK agents running with broad permissions in a sandbox are the factory's biggest blast radius. Keeping production credentials out by default means a confused or prompt-injected Run can damage a branch but not production. That guarantee isn't visible in the code, so it is recorded here. The factory's own tokens are kept out the same way: the factory passes a Run's environment itself, and the runner refuses any Run whose Target Repo clone has a `.sandcastle/.env`, because Sandcastle fills that file's empty keys from the factory's environment.
