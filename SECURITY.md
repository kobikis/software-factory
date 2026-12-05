# Security

The factory holds tokens for Claude, GitHub, Slack, Telegram and Google, and runs AI agents that read untrusted text (issues, mail, web pages). Security reports are very welcome.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through GitHub: the repository's **Security** tab → **Report a vulnerability**. Include what you found, how to reproduce it, and what an attacker could do with it.

You'll get an answer as soon as I can manage; this is a personal project maintained in spare time, so there is no fixed response time.

## What counts

Anything that breaks one of the factory's promises, for example:

- a token or secret reaching a log, an event, the checkpoint, a page, a URL, a sandbox, or the Assistant's process;
- an agent in a sandbox reaching the network beyond the sandbox gateway's allow-list, or the owner's machine;
- anything reaching the default branch without the owner's approval at the merge Gate;
- the Assistant sending, posting or acting without the owner's approval, including through a prompt injection in mail, documents, web pages or GitHub text;
- someone other than the owner driving the factory from the web page, Slack or Telegram.

The design behind these is in [docs/adr/](docs/adr/) (especially 0004, 0007, 0012 and 0015) and the "Is it safe?" section of the README.

## Supported versions

Only the latest `main` is supported.
