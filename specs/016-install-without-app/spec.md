# Install on a host with no installed app

Owning issue: [#7](https://github.com/dzackgarza/chat-on-steroids/issues/7) (installation and upgrade). Origin: [dzackgarza/ai specs/002-task-bound-commits](https://github.com/dzackgarza/ai/blob/main/specs/002-task-bound-commits/spec.md), FR-009.

## Problem

The native delivery of a Spec Kit run calls `just install` after publication (`flow install project` in dzackgarza/ai). The `install` recipe upgrades an installed app: a launcher on `PATH`, or the user unit `chat-on-steroids.service`. On a host with neither, it exits 1 ("No chat-on-steroids on PATH and no user unit chat-on-steroids.service"). Such a host has no installed app to replace, so every run delivered from it fails after its publication.

## Requirements

- **FR-001** On a host where `command -v chat-on-steroids` fails and the user manager has no loaded `chat-on-steroids.service`, `just install` builds nothing, prints `No installed chat-on-steroids on this host: nothing to upgrade.` and exits 0.
- **FR-002** The launcher branch and the user-service branch of `install` are unchanged.

## Acceptance

`just test-script scripts/test-install-recipe.ts "install on a host with no launcher and no user service names it and exits 0"` passes. The case runs the real `just install` with `PATH` that holds no `chat-on-steroids` launcher, `XDG_RUNTIME_DIR` set to a new empty directory and `DBUS_SESSION_BUS_ADDRESS` unset, so `systemctl --user` reaches no user manager. It asserts exit status 0 and the line of FR-001. Before the repair it fails with exit status 1 and the present message.

## Out of scope

A first installation of the app or of the Rust service on a new host: #7.
