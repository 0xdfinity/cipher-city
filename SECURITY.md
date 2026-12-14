# Security Policy

This is a browser game, so the main risks are in the build and dependency chain rather than in
a server we operate.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Use GitHub's private vulnerability reporting:
**Security → Report a vulnerability** on the repository. If that is unavailable, contact a
maintainer listed in `.github/CODEOWNERS` through their GitHub profile.

Include what you found, how to reproduce it, and the affected version or commit. We aim to
acknowledge reports within a few days and to agree on a disclosure timeline with you.

## Supported versions

This project ships from `main`. Fixes land on `main`; older commits are not maintained.

## Scope

In scope:

- Malicious or compromised dependencies.
- Build or dev-server issues that could expose a contributor's machine.
- Cross-site scripting through player names, chat strings or loaded asset metadata.
- Asset-pipeline issues that could execute code from a downloaded file.

Out of scope:

- Gameplay cheats in a single-player game.
- Vulnerabilities in third-party assets themselves; report those upstream.
- Issues that require a modified local build.
