# pi-openai-switch

Switch two saved **native ChatGPT OAuth** logins in one Pi profile. `/account 1` and `/account 2` change the login behind `openai`, not the model. Any Pi process sharing that profile, including a `--no-extensions` worker, uses the new login on its next model request. Requests already sent are not interrupted.

No proxy, provider registration, automatic switching, model calls, or prompt additions. Pi owns the browser login and OAuth refresh.

## Install

With access to this repository: `pi install git:github.com/DigitalXception/pi-openai-switch`. For a local checkout, run `npm ci --omit=dev --legacy-peer-deps`, then `pi install /absolute/path/to/pi-openai-switch`. Restart Pi or `/reload`.

## Set up once

For a new setup:

1. Run `/login openai` and sign into account 1 using **Sign in with ChatGPT**.
2. Run `/account park`. This puts the first login away and frees the native slot.
3. Run `/login openai` again and sign into account 2. Both accounts are now saved, and account 2 is active.

If both logins already exist as named native OpenAI aliases in the active profile's `auth.json`, use `/account import openai@work openai@personal` (substitute your actual keys). This **moves** both credentials and activates account 1. It refuses to overwrite a pre-existing native `openai` credential. Stop using the old alias manager after importing.

If the main session has no model selected, the switch selects its configured native OpenAI model. If it still has an old `openai@…` model selected, the switch tries the same model under native `openai`. Select `openai/<model>` rather than an account alias in `/subagent-models` and `/om:model`. Each role can still choose a different model.

| Command | Action |
| --- | --- |
| `/account` | Show active slot or setup/sign-in status |
| `/account 1` | Activate saved account 1 |
| `/account 2` | Activate saved account 2 |
| `/account park` | Save the first login as account 1 during setup |
| `/account import <slot-1-key> <slot-2-key>` | Move existing OAuth aliases into managed slots |

The active credential is `openai` in `auth.json`; the other is parked at `openai@1` or `openai@2`. There is one copy of each login, and the missing parked key identifies the active slot. Pi's native `/login openai` reauthenticates the current slot. The switch locks the credential file, reads it fresh, and replaces it atomically so the latest refresh token moves with its account. There are no changes to credentials for other providers.

All Pi sessions sharing that `auth.json` share the same active OpenAI account. Use separate `--agent-dir` profiles if you need independent selections. This package supports two accounts using the **`openai`** sign-in, not the legacy `openai-codex` provider or API keys.

## Tests

`npm test` uses dummy credentials. No provider traffic or real credentials are needed.
