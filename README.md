# pi-openai-switch

Switch, add, and remove saved **native ChatGPT OAuth** logins in one Pi profile. `/account 1`, `/account 2`, and higher numbered slots change the login behind `openai`, not the model. Any Pi process sharing that profile, including a `--no-extensions` worker, uses the new login on its next model request. Requests already sent are not interrupted.

No proxy, provider registration, automatic switching, model calls, or prompt additions. Pi owns the browser login and OAuth refresh.

## Install

With access to this repository: `pi install git:github.com/DigitalXception/pi-openai-switch`. For a local checkout, run `npm ci --omit=dev --legacy-peer-deps`, then `pi install /absolute/path/to/pi-openai-switch`. Restart Pi or `/reload`.

## Set up once

For a new setup, run `/login openai` and sign into your first account using **Sign in with ChatGPT**. Then run `/account add` and complete Pi's native browser login to add another account. The newly added slot is activated after a successful login. `/account add` can be repeated for more accounts.

If both logins already exist as named native OpenAI aliases in the active profile's `auth.json`, use `/account import openai@work openai@personal` (substitute your actual keys). This **moves** both credentials and activates account 1. It refuses to overwrite a pre-existing native `openai` credential. Stop using the old alias manager after importing.

If the main session has no model selected, the switch selects its configured native OpenAI model. If it still has an old `openai@…` model selected, the switch tries the same model under native `openai`. Select `openai/<model>` rather than an account alias in `/subagent-models` and `/om:model`. Each role can still choose a different model.

| Command | Action |
| --- | --- |
| `/account` | Show active slot or setup/sign-in status, including valid numbered commands when enrolled |
| `/account add` | Sign into and activate the next numbered account using Pi's native OAuth dialog |
| `/account <n>` | Activate a saved account slot (for example `/account 1`, `/account 2`, `/account 3`) |
| `/account remove <n>` | Remove the saved login in slot `n` after confirmation |
| `/account park` | Save the first login as account 1 during setup |
| `/account import <slot-1-key> <slot-2-key>` | Move existing OAuth aliases into managed slots |

The active credential is `openai` in `auth.json`; inactive credentials are parked at `openai@<number>`. There is one copy of each login, and the missing parked key identifies the active slot. `/account add` uses Pi's native OAuth login dialog and only changes `auth.json` after success; cancel or login failure leaves account credentials untouched. Pi's native `/login openai` reauthenticates the current slot. `/account add` is available only in Pi's interactive TUI, not RPC, JSON, or print modes. The switch locks the credential file, reads it fresh, and replaces it atomically so the latest refresh token moves with its account. There are no changes to credentials for other providers.

Removal only forgets the saved login in this Pi profile; it does not revoke the OpenAI login remotely or cancel a subscription. Higher slots move down one position to close the gap, preserving account order. Removing an inactive login leaves the current login unchanged; removing the active login activates the lowest-numbered remaining account, which becomes slot 1. A lone native login can be removed with `/account remove 1`. Removing the last saved login leaves no managed OpenAI login; use `/login openai` to sign in again. Removal requires an interactive confirmation (TUI or a compatible RPC client).

All Pi sessions sharing that `auth.json` share the same active OpenAI account. Use separate `--agent-dir` profiles if you need independent selections. This package supports multiple accounts using the **`openai`** sign-in, not the legacy `openai-codex` provider or API keys.

## Tests

`npm test` uses dummy credentials. No provider traffic or real credentials are needed.
