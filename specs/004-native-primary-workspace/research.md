# Native owner decisions

- Use `resolvePath(getConfig().roots, workspace)` and its virtual result for reservation. This
  preserves the same approved-root and symlink behavior as the model-facing workstream tool.
- Extend `reserveWorkstream`, not `startWorkstream`: reservation must precede browser delivery,
  while the model must still call the normal `continue` operation to acquire its claim.
- Persist request/command references on the existing workstream. `/send/outcome` already owns
  delivery outcome; duplicating that state machine or replaying an uncertain request is unnecessary.
- `/workstreams/resume` unpauses work. A separate `/workstreams/open` validates an exact existing
  association and invokes the existing browser opener without changing lifecycle or sending text.
- Delivery exercises the packaged Electron runtime, including full image decode, rather than
  relying on host Node module loading. The existing smoke test accepts `COS_PACKAGED_ROOT`
  so the test runner can examine the exact built package and report native crash signals.
- The pinned sharp-libvips 1.3.2 packages publish license metadata in package.json and a
  versions manifest without a separate LICENSE file. Packaging verifies those actual files
  and the published third-party notices.
- On Linux the native Sharp decoder crashes inside packaged Electron during both encoding
  and the production full-pixel decoding operation. Sharp documents Electron's exported GLib
  symbols as a known Linux conflict (<https://sharp.pixelplumbing.com/install/#electron-and-linux>;
  <https://github.com/electron/electron/issues/46323>). Package the official WebAssembly backend
  at the same 0.35.3 version; the existing PNG/JPEG/GIF/WebP decoder API and pixel limits remain.
  Declare this backend as a runtime dependency so its emnapi and tslib dependencies ship.
  Package smoke must decode all four formats and reject malformed/over-limit input in the
  packaged Electron process, as well as exercising actual PTY spawning and Bash parsing.
- Native staging reads exact versions and SHA-512 integrity from bun.lock and fetches each
  package tarball from the npm registry.
  Verify metadata identity and the target CPU/OS, except the explicitly universal WebAssembly
  package. Keep byte-identical files untouched because Windows may have verified DLLs loaded.
  macOS node-pty's spawn-helper must retain its executable mode. Windows uses tar.exe;
  POSIX hosts use tar. Both architectures use the same verified staging path.
- Packaging includes built output and runtime dependencies, with target-specific native
  prebuilds. Exclude node-pty host build/third_party/prebuild leftovers because build/Release
  would override the intended prebuild. Extension, tunnel, ripgrep and notices remain external
  resources. The static AppImage toolset avoids the obsolete FUSE2 runtime on Ubuntu 24.04.
  macOS signing remains explicitly disabled under the existing 2.0.2 release policy.
  Public Linux artifact architecture labels remain stable across AppImage and DEB; Debian
  dependencies keep the Ubuntu 24.04 time64 and older GTK alternatives.
- Read existing rules coverage for the bound conversation; do not add a readiness nonce or an
  alternate admission gate. Readiness also needs the native current claimant and recorder session.
- Explicit saved-conversation association uses the same reservation and normal bootstrap targeted
  to that exact conversation. It cannot replace existing ownership or grant additional roots.
