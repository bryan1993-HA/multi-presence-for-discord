# Multi Presence for Discord

Show **every project you have open in VS Code** on your Discord profile, in **one card**, each with how long it has
been open. Other Discord extensions show only the window you are looking at; this one lists them all.

![The Discord card with two projects](images/card.png)

## Features

- **One card for all windows.** Every VS Code window counts, local or remote (SSH, WSL, containers).
- **2 projects per page, rotating.** With more than 2 projects, pages turn every few seconds and show `+3 projects`.
  Hover the image to see the full list:

  ![The full list on hover](images/card-hover.png)
- **Durations that survive a reload.** Reload a window or reopen a project within 2 minutes and its time keeps
  counting.
- **Privacy built in.** Hide a project, show it as `Private project`, or give it another name (`Client A`).
- **English or French card,** separate from VS Code's language: your Discord friends read it, not you.
- **Active project first.** The window you used last comes first, marked with ✏️.
- **Pause in one click** from the status bar, for a meeting or a stream.
- **Up to 2 buttons** on the card, linking to your site, your GitHub, or anything else.
- **No account, no server.** The extension talks only to the Discord app on your computer.

## Requirements

- The **Discord desktop app** running on the same computer as VS Code (the web version cannot receive activities).
- In Discord: *User Settings → Activity Privacy → Share your detected activities with others* turned on.

## Usage

Install the extension: the card appears by itself. Click **Discord** in the status bar (bottom right) for the menu:

- **Pause the card**: hides it from Discord, in every window, until you resume it (even after a restart).
- **Privacy of this project**: choose how the current project appears (below).
- **Reconnect to Discord**, and **Settings**.

The button also shows the state: visible, paused, or Discord not reachable. The same actions are in the Command
Palette (`Ctrl+Shift+P`). How the current project can appear:

| Choice | On the card |
| --- | --- |
| Show its name | `my-project · 1 h 20` |
| Show another name… | `Client A · 1 h 20` |
| Show "Private project" | `Private project · 1 h 20` |
| Do not show it | nothing (no card at all if every project is hidden) |

**Multi Presence for Discord: Reconnect** reconnects to Discord if the card is stuck.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `discordMultiPresence.paused` | `false` | Hide the card (the status bar button toggles it). |
| `discordMultiPresence.hidden` | `[]` | Projects never shown. Case is ignored, `*` is allowed (`client-*`). |
| `discordMultiPresence.privateProjects` | `[]` | Projects shown as `Private project`. Same format. |
| `discordMultiPresence.aliases` | `{}` | Another name for a project: `{ "client-crm": "Client A" }`. |
| `discordMultiPresence.cardLanguage` | `auto` | `auto` (VS Code's language), `en` or `fr`. |
| `discordMultiPresence.rotateSeconds` | `4` | Seconds between pages. Minimum 4: Discord limits updates. |
| `discordMultiPresence.stripRemoteSuffix` | `true` | Remove ` [SSH: host]` from remote project names. |
| `discordMultiPresence.largeImage` | `logo` | Large image: a public HTTPS URL, or `logo`. Empty for none. |
| `discordMultiPresence.smallImage` | `logo` | Small image, shown only when different from the large one. |
| `discordMultiPresence.activeMarker` | `✏️` | Shown before the active project. Empty for none. |
| `discordMultiPresence.buttons` | `[]` | Up to 2 link buttons: `[{ "label": "My site", "url": "https://example.com" }]`. |
| `discordMultiPresence.clientId` | built in | Your own Discord application ID, to change the card title. |

Order of the privacy rules: hidden first, then aliases, then private projects.

## How it works

Each VS Code window writes a small file (project name, opening time) to a folder in your temp directory, private to
your user account. The oldest open window reads them all and is the only one that talks to Discord, through Discord's
local connection (a named pipe or socket). Nothing is sent over the network by the extension.

## Other Discord extensions

Discord shows **one** activity at a time, so another Rich Presence extension (VSCord, Discord Presence…) would replace
this card. The extension warns you once and can turn the other one off for you.

## License

[MIT](LICENSE)
