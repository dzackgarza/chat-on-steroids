# Deliver direct conversations under the service owner

Build on the Rust 2024 service and the [private interface](contracts/runtime.md). Preserve the [data owners](data-model.md) and [observed contracts](research.md). The [specification](spec.md) and the entire [issue](https://github.com/dzackgarza/chat-on-steroids/issues/11) govern delivery. Each checkpoint must give an actual caller a usable operation.

## Account access and execution

First let the operator inspect the current account, find an existing chat and identify its status with the viewer closed. This gives the execution caller the actual account and target before a send. Use Axum on the existing private socket with its current key. Hold one listener lock. Only reclaim an abandoned socket. Do not touch an active listener. Keep Core available on account failure. Use read-only rusqlite connections to Feature 008. Verify with its real replica writer and an independent socket caller. Isolate runtime, config and data paths in the process fixtures.

Deliver cached full graphs and authorized local asset reads using the same owner. Reuse the visible message and branch contracts in Feature 003. Migrate direct sends with the common account budget and evidence before moving external workers. Use the observed stream records for incremental decoding and the live sender to prove delivery. Keep temporary content in the live operation and persist only the required metadata. Expose status, result, follow-up and release to actual one-shot callers. Use existing controls for admission, interruption and release. Bring up ordinary delivery, recovery and configured continuation under those same controls. Preserve the one writer when transferring synchronization and mutations from Browser Chat. Move the CLI, driver and scheduled consumers. Migrate the active service and package consumers before removing legacy execution. Coordinate with Features 008–011 and #7, #10, #23, #26–28.

## Checks

Use the [selectors and request budgets](quickstart.md). Keep one prepared local case within the repository editing limit. The native checkpoints own compilation, test-commit and test-push. For each new consumer add its focused recipe to the commit path when the consumer lands. Keep automatic push CI deferred. Use real account and installation evidence at the assigned boundaries. Never substitute recorded streams for live delivery or a local socket for remote authentication.

## Constitution

I–V require external selection and judgment, independent proof of remote effects and typed operation evidence. VI–VII require the resource lifetimes and stage timings in the specification. VIII preserves the account replica, transactional control decisions and independent recorder. Reuse and check the applicable Feature 003 models before modifying the represented behavior. Use TLC for changed lifecycle rules. Verify the actual installed services and refreshed surface before retiring callers.
