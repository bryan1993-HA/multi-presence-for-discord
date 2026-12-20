# Contributing

Thanks for helping! Bug reports, ideas, translations and pull requests are all welcome.

## Before you start

- **Bug or idea?** Open an [issue](../../issues/new/choose) first, so we can agree on the approach before you write
  code. Small fixes (typos, obvious bugs) can go straight to a pull request.
- **Security problem?** Do not open a public issue: see [SECURITY.md](SECURITY.md).

## Setup

No build step and no dependency: the extension is plain JavaScript.

```sh
git clone https://github.com/bryan1993-HA/multi-presence-for-discord.git
cd multi-presence-for-discord
npm test            # Node.js 22 or later
```

To try your changes, open the folder in VS Code and press `F5` (Run Extension). The Discord desktop app must be
running on the same computer.

## Project layout

| Path | What it is |
| --- | --- |
| `extension.js` | Loader: starts `core.js`. |
| `core.js` | Everything else: Discord connection, shared state between windows, card text, privacy. |
| `package.json` | Commands and settings. Texts are in `package.nls.json` (English) and `package.nls.<lang>.json`. |
| `l10n/` | Translations of the messages shown in VS Code. |
| `test/` | Tests (`node:test`), with a fake `vscode` module and a private temp folder. |

## Rules

- **No network.** The extension talks only to the local Discord app. No telemetry, no web requests.
- **No dependency** unless there is a very good reason: discuss it in an issue first.
- **Files in the shared folder can be partial or forged:** validate everything you read from it.
- **Discord limits:** 2 text lines of 128 characters, about 5 updates per 20 seconds.
- **Add or update a test** in `test/core.test.js` for any change to the card text or the shared state.
- Keep the code style of the file you edit (2 spaces, single quotes, semicolons; see `.editorconfig`).

## Adding a language

1. Add the card texts to `CARD_TEXT` in `core.js` and the language code to `cardLanguage` in `package.json`.
2. Copy `package.nls.json` to `package.nls.<lang>.json` and translate the values.
3. Copy `l10n/bundle.l10n.fr.json` to `l10n/bundle.l10n.<lang>.json` and translate the values (keys stay English).

## Pull requests

- One topic per pull request, with a short description of what changes and why.
- `npm test` must pass; the CI runs it on Windows, Linux and macOS.
- Pull requests are squash-merged: the title becomes the commit message.

## Releasing (maintainer)

1. Bump `version` in `package.json` and add a `## X.Y.Z` section at the top of `CHANGELOG.md`.
2. Merge to `main`, then tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The [Release workflow](.github/workflows/release.yml) checks the tag, runs the tests and builds the `.vsix`.
   After an approval on the `release` environment, it publishes to Open VSX and the VS Code Marketplace with
   trusted publishing (no stored token) and creates the GitHub release.

By contributing, you agree that your work is released under the [MIT License](LICENSE).
