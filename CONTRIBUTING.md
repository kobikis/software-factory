# Contributing

Thanks for looking. This is a personal project built in the open: issues and pull requests are welcome, but there is no roadmap promise or fixed review time.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you start

- It runs on **macOS** only (the macOS Keychain, a LaunchAgent for the always-on service). Real agent Runs need **Docker Desktop**, the GitHub CLI and the `claude` CLI.
- You need **Node 26** and **npm 11**. `make install` sets everything up; `make dev` runs the UI with pretend agents, for free.
- Read the README's "How it works", [GLOSSARY.md](GLOSSARY.md) for the words the code uses (Order, Ticket, Run, Gate, Inbox…), and the decisions in [docs/adr/](docs/adr/). Use the glossary's words in code, docs and PRs.

## Making a change

1. Open an issue first for anything bigger than a small fix, so we can agree on the approach.
2. Work test-first, and test behaviour through the existing seams: the Foreman's commands and events, the Assistant's process protocol, the gateways as HTTP servers, the web page with Playwright.
3. **Tests never touch real services.** No real Docker, GitHub, Slack, Telegram, Google, Anthropic, Ollama or Keychain in the default tests; use the in-memory fakes (`@software-factory/foreman/fakes` and friends). Contract tests that do touch real services are opt-in behind `SF_*_CONTRACT=1` and are for maintainers.
4. Never commit secrets. Test tokens are built at runtime (for example `["xoxb-", "planted"].join("")`) and checked by the plant-and-scan tests.
5. Run `make check` (typecheck, unit tests, browser tests) before opening a PR. CI runs the same.
6. Keep PRs focused. Say what changed, show the evidence (a test, a screenshot), and how risky it is to merge.

A decision that is hard to reverse, surprising, and a real trade-off gets a short ADR in `docs/adr/` (one paragraph is fine).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
