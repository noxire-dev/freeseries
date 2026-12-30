# Contributing

Fixed something in your own copy? Send it. It doesn't have to be finished or match our style: we help with the rest.

- **A fix or something small:** open a pull request, no issue needed.
- **A feature, or anything that changes how the app looks or works:** open an issue first, so nobody builds something that doesn't fit.
- **Your headset:** the easiest first contribution. It is one table of what the headset says over USB, no app code. [docs/headsets.md](docs/headsets.md#adding-a-headset) has the steps.
- **A bug you can't fix:** the bug form asks for what we need.

## From a fork that has gone its own way

One pull request per fix is easiest to take. Start a branch from our master and bring only that fix over:

```
git remote add upstream https://github.com/noxire-dev/freeseries.git
git fetch upstream
git switch -c my-fix upstream/master
git cherry-pick <commit>
```

If it doesn't apply any more, open an issue with a link to your commit. That is worth a lot too.

You stay the author of your commits. If we have to adapt one, your name stays on it.

## Where a change goes

What works the same everywhere (EQ, mixing, presets, the pages) is the core. What Windows and macOS do differently is in the three `platform/` folders. The core never asks which system it runs on, and the check fails if it does. A change to the core goes out to everyone, one in `platform/` only to that system. [AGENTS.md](AGENTS.md#core-and-platforms) has the details.

## Build and try it

On a Mac see [the README](README.md#on-a-mac-experimental); the commands below are the same, with `./check.sh` as the check. On Windows you need Windows 11, Rust (stable), Node 24 and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```
git config core.hooksPath .githooks
cd app
npm ci
npm run dev          # the interface in a browser, with made-up devices and no sound
npm run tauri:dev    # "FreeSeries dev", with its own settings, next to an installed FreeSeries
```

In `tauri:dev`, Start plays real sound on the output you choose. It leaves the Windows default output alone.

## Before you send it

```
pwsh -File check.ps1    # PowerShell 7. The tests, the type check and the interface build; opens no sound device
```

The hook runs the same on every commit, and GitHub runs the tests and builds the installer on your pull request.

A bug in logic or settings gets a test that fails without the fix. A change you can see gets a picture. [AGENTS.md](AGENTS.md) says where things are and what else a change has to touch.

In the pull request, say what was wrong, how you saw it, and what you couldn't try on real hardware. "Not tested" is a fine answer; we just need to know.

FreeSeries is AGPL-3.0-or-later, and so is what you send. There is nothing to sign.
