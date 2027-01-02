# Nix package (experimental)

The flake in this repository is the first stage of a Linux source-build package
for the Buzz desktop app. It is a packaging and validation path, not the release
channel used by the desktop updater.

## Build

On an x86_64 or aarch64 Linux machine with flakes enabled:

```sh
nix build .#buzz
```

The result is the unpacked `/usr` tree from Tauri's Debian bundle. Start the app
as `result/bin/Buzz` in a Linux desktop session. The bundled helper programs are
under the app's resource directory in `result/lib/`.

A macOS host can evaluate the flake but cannot build these Linux derivations
without a Linux builder:

```sh
nix flake check --no-build --all-systems
```

## What is packaged

The package has no updater configuration: `BUZZ_UPDATER_PUBLIC_KEY` and
`BUZZ_UPDATER_ENDPOINT` are deliberately unset, so release-update behavior is
not compiled in.

There are no Tauri `externalBin` entries. Tauri bundles the repository icons and
maps `src-tauri/resources/bin/` to `bin/`; the Nix build stages these helpers
before invoking the Tauri bundler:

| Resource | Source |
| --- | --- |
| `buzz-agent-command` | Built from this repository's Rust workspace |
| `buzz` | Built from the `block/buzz` revision pinned by `buzz-audio-client` in `src-tauri/Cargo.toml` |
| `goose-acp` | The exact release archive pinned by target triple in `runtime/goose-acp.json` |

All network inputs are fixed-output Nix derivations: the `block/buzz` source,
Cargo vendor output, pnpm store, and Goose archive. Build scripts are not allowed
to download replacements inside the build sandbox. The `beforeBuildCommand` that
would do so is removed after patching, and the build performs its effects first.
The Tauri bundler comes from nixpkgs' `cargo-tauri.hook`, whose patched CLI does
not download the Linux `asset://` GStreamer plugin; the wrapper uses nixpkgs'
source-built plugin instead. Native executables shipped by npm optional
dependencies are patched to their Nix interpreters before the offline frontend
build.

The flake uses the Rust toolchain pinned in `rust-toolchain.toml`, the pnpm major
series available in the pinned nixpkgs, Node 24, WebKitGTK 4.1, GTK, DBus,
OpenSSL, SQLite, and libayatana-appindicator. The app and CLI compile AWS-LC
from its locked crate source, which is why CMake and Perl are native build
inputs.

## Systems and CI

The flake exposes `x86_64-linux` and `aarch64-linux` packages. GitHub Actions
evaluates both systems and builds `x86_64-linux`; aarch64-linux is eval-only in
CI until an aarch64 Linux builder is available.

## Updating inputs and hashes

`flake.lock` pins nixpkgs and the Rust overlay. Update it deliberately with
`nix flake update`, then evaluate and build before committing.

Changes to these inputs can require hash updates:

- `Cargo.lock` — both Cargo vendor hashes
- `pnpm-lock.yaml`, `pnpm-workspace.yaml`, or `patches/` — the pnpm store hash
- the `buzz-audio-client` revision — the `block/buzz` source and its Cargo hash
- `runtime/goose-acp.json` — the fixed-output archive hash for the target

To refresh a hash, temporarily set that `hash` or `cargoHash` to `""`, run the
Linux build, and copy the `got: sha256-...` value from the fixed-output mismatch
back into the expression. Empty hashes must never be committed.
