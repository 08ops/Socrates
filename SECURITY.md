# Security Policy

## Supported versions

Only the latest release gets fixes. The installed app updates itself, or download the newest version from
[Releases](https://github.com/08ops/Socrates/releases/latest).

## Reporting a vulnerability

Please report security problems privately, not in a public issue:
[report a vulnerability](https://github.com/08ops/Socrates/security/advisories/new) (GitHub's private
reporting). Say what is affected, how to reproduce it, and what could happen.

You'll get a reply within a week. Once a fix is released, the report can be made public, with credit to you
if you want it.

## Good to know

- Socrates' server listens only on `127.0.0.1`, so other computers can't reach it.
- API keys are stored unencrypted in `settings.json` in the library folder, protected by your Windows account.
- Updates are downloaded only from this repository's GitHub releases, and each installer is checked against
  the SHA-256 fingerprint GitHub publishes before it runs.
