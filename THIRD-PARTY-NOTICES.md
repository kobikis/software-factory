# Third-party notices

This project is licensed under the [MIT License](LICENSE). It also contains material from other projects, used under their licenses, listed here.

## mattpocock/skills

The following files are copies of templates from [mattpocock/skills](https://github.com/mattpocock/skills) (the `setup-matt-pocock-skills` skill), used under the MIT License below:

- `docs/agents/issue-tracker.md`
- `docs/agents/domain.md`
- `docs/agents/triage-labels.md`

```text
MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Dependencies

The factory installs other open-source packages through npm (see `package.json` and `package-lock.json`), each under its own license, and runs agents in [mattpocock/sandcastle](https://github.com/mattpocock/sandcastle) sandboxes (MIT). It doesn't include copies of them. The Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) is not open source: its use is governed by Anthropic's Commercial Terms of Service.
