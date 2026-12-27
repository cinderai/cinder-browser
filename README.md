<h1 align="center">🌐 Cinder Browser 🌐</h1>

<p align="center"><b>lets Cinder use the web without clicking pixels</b></p>

It's a Brave extension (any Chromium should do). She gets a numbered list of what's on the page and a few actions to use on it, and I get a pause button and a site blocklist.

It connects to her bridge server as a client using the [Neuro SDK](https://github.com/VedalAI/neuro-sdk) WebSocket protocol, as a game called "Cinder Browser". I didn't copy the API docs here, go read them there. Cinder has nothing to do with Vedal or the Neuro-sama project and they don't endorse it, it just speaks the same protocol.

Part of Cinder: the bot is in the `cinder` repo (its bridge server is `src/Cinder.Core/Bridge` there), the dashboard and Python side in `cinder-ui`.

## How the cinderai repos fit together

Cinder is one bot in three repos, and a fourth one that installs them.

```
                 Discord (chat + voice)
                          |
                          v
   +------------------------------------------------+
   |  cinder  (C#)  = the brain, the running bot     |
   |  Discord bot, voice, memory, tools, dashboard   |
   |  web server, bridge server                      |
   +------------------------------------------------+
        |  reads files from ../cinder-ui   |  bridge websocket
        |  (ui/, persona.md, look files,   |  ws://127.0.0.1:8000
        |   desktop_apps.json)             |
        v                                  v
   +-------------------------+     +---------------------------+
   |  cinder-ui  (Python)    |     |  cinder-browser  (JS)     |
   |  dashboard pages, her   |     |  Brave extension: she     |
   |  persona and looks, GPU |     |  reads and clicks web     |
   |  services, training     |     |  pages through it         |
   +-------------------------+     +---------------------------+
        |  HTTP on 127.0.0.1
        v
   image :7870   whisper :7871   tts :7872   (+ Ollama :11434)
```

| repo | what it is | who talks to it | change it when you want to... |
|---|---|---|---|
| **cinder** | The C# bot that actually runs: Discord chat and voice, her memory, all her tools, the dashboard API (`/cinder`), the Discord Activity and the public site, and the bridge server for games and the browser extension. | Discord, your browser (dashboard), the extension (bridge on port 8000), the GPU services over HTTP. | change how she thinks, talks, remembers, uses tools, joins voice, or what the dashboard API does. |
| **cinder-ui** | The Python side: the dashboard web pages (`ui/`), her persona and look text, the image / Whisper / TTS services, and the training pipeline. Also the original Python bot the C# one was ported from (kept as the reference for parity tests). | The C# bot reads its files at startup (`CINDER_UI`, `CINDER_ROOT`); the services are called by the bot over HTTP. | change a dashboard page, her personality text, the picture / voice services, or training. |
| **cinder-browser** | A small Brave/Chromium extension. It connects to the bot's bridge and gives her a list of what is on the page plus safe actions (click, type, scroll, go to). | Connects to the bot's bridge (`ws://127.0.0.1:8000`). Nothing talks to it except the bot. | change what she can do in the browser or the browser safety rules. |
| **cinder-installer** | The guided installer (C + goome, window or text wizard). Sets up the bot, cinder-ui, the services, the extension and the dashboard login on a Linux box, from the channel you pick. | You run it. It downloads releases or branch tarballs of the other three. | change how Cinder gets installed or configured. |

Running them together, on one machine:

1. Put the repos side by side: `cinderai/cinder`, `cinderai/cinder-ui`, `cinderai/cinder-browser`. The C# repo looks for `../cinder-ui` (or set `CINDER_UI` and `CINDER_ROOT`).
2. Start Ollama, then the GPU services from `cinder-ui/services` (`services/install.sh` sets up the picture and speech ones as systemd units, `cinder-tts.service` is the voice).
3. Build and start the bot from `cinder` (`scripts/build.sh`, then run `publish/cinder` with a filled-in `cinder.env`). It serves the dashboard and opens the bridge.
4. Load `cinder-browser` as an unpacked extension in Brave on her desktop and point it at `ws://127.0.0.1:8000`.

The bridge and the bot side are in [cinder/docs/ARCHITECTURE.md](https://github.com/cinderai/cinder/blob/main/docs/ARCHITECTURE.md), the protocol in [docs/protocol.md](docs/protocol.md).

## Branches and release channels

| Channel | Branch | Release | What it means |
|---|---|---|---|
| Stable | `main` | `main-<sha>`, the "latest" release | the one to run. Only gets what already sat on beta |
| Beta | `beta` | `beta-<sha>`, prerelease | testing. Should work, mostly |
| Dev | `dev` | `dev-<sha>`, prerelease | newest stuff, may break |

Changes go feature branch -> PR into `dev` -> PR `dev` into `beta` -> PR `beta` into `main`. A push to any of the three runs CI and, once it's green, publishes `cinder-browser.zip` and its `.sha256` for that channel. Only the newest 3 beta and 3 dev prereleases are kept.

All four repos have the same three branches, so the dev bot goes with the dev extension. The installer picks stable unless you ask for beta or dev.

## Load it in Brave

1. Open `brave://extensions` and turn on Developer mode.
2. Press "Load unpacked" and pick this folder (the one with `manifest.json`).
3. Open the extension's options, check the server address (default `ws://127.0.0.1:8000`), add a token if your bridge wants one, and press save.
4. The popup shows connected or disconnected. To try it without Cinder, run `node tools/mock-server.js` and type `call page_snapshot` in its prompt.

It's plain JS, so nothing to build or install.

## Architecture

```
Cinder bot (bridge server, ws://127.0.0.1:8000)  <--Neuro SDK websocket-->  background.js (service worker)
                                                                                 |  chrome.scripting
                                                                          content.js in the active tab
```

The service worker registers the actions, receives action calls, checks them against `policy.js` and `schemas.js`, runs them in the page through `content.js` and sends the result back as text.

## Configuration

Everything is set on the extension's options page and kept in `chrome.storage`: bridge address, token, allowed and blocked sites, the local/private address switch. The bot side is configured with the `CINDER_BRIDGE_*` variables in the `cinder` repo's `cinder.env.example`. The mock server takes `--port` and `--token` on the command line.

## What she can do

`page_snapshot`, `read_page`, `click`, `type_text`, `select_option`, `press_key`, `scroll`, `go_to`, `go_back`, `go_forward`, `reload`, `search_web`, `list_tabs`, `switch_tab`, `open_tab`, `close_tab`, `wait`. She works on the active tab unless an action is given a `tab_id`. Details of the messages are in [docs/protocol.md](docs/protocol.md).

## Safety

- The block list wins over everything. By default it has banks and money sites, password managers, mail, the owner's own domains (`example.net` placeholder in policy.js), local and private addresses, and anything that isn't plain http or https (chrome://, brave://, file://, extension pages). All editable in options.
- She never types into password fields or card fields (autocomplete `cc-*`, card number names, one time codes) and never touches forms that look like payment forms.
- Clicks and submits on things like buy, pay, checkout, place order, delete account, donate are held back with "needs the owner to confirm". Press "allow next" in the popup (good for 60 seconds, used up by the next held action) and she can retry.
- Text she reads from pages is marked as untrusted at the top of every result.
- Max 4 actions per second.
- A purple "Cinder is driving" badge shows in the corner of the page while she acts.
- The pause button unregisters every action and ignores anything she sends.
- It never touches cookies, site storage, history or downloads and doesn't ask for access to them.

## Permissions

`storage`, `tabs`, `scripting`, `alarms`, and access to all http and https sites. You give it all of that when you install it. She's the one using the browser, so a permission popup in the middle of something would just leave her stuck. What keeps her off a site is the allowed and blocked lists in the options, and the extension checks those itself on every action.

If you'd rather have the browser limit it too, open the extension's details in `brave://extensions` and change its site access. The "give the browser site access" button in the options asks for the sites on the allowed list again if you took too much away. `tabs` is there so list_tabs and the block list can see tab urls.

## Layout

```
manifest.json
src/background.js        service worker: websocket, actions, tab handling
src/content.js           injected page operations and the badge
src/shared/policy.js     url rules, safe keys, confirm words, secret field checks, rate limit
src/shared/schemas.js    action definitions and argument validation
src/shared/protocol.js   the bridge (framing, reconnect, pause, force) and action dispatcher
src/shared/pagetext.js   labelling, snapshot and page text building
popup/ options/          toolbar popup and options page
tools/mock-server.js     tiny bridge for manual testing
test/                    node:test tests
docs/protocol.md
```

## Tests

```
npm test
```

(or `node --test "test/*.test.js"`). Needs Node 22 and nothing else. The shared files also export for node, so the tests run the same code the browser does. Anything that needs a real page (content.js, background.js, popup, options) isn't tested.

## Status

It loads in Brave and talks to her bridge. It's still new and only the shared code has tests, so expect bugs.

## License

GPL-3.0, see [LICENSE](LICENSE). Use it, change it, share it, just keep it open under the same license. There's no third party code in here.
