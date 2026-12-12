# Execution control requirements

- [x] CHK001 Can an owner distinguish refusal, accepted interruption and actual termination? [US1](../spec.md#us1-control-one-execution-p1) keeps receipt status separate from the control response.
- [x] CHK002 Can another caller use a visible identifier as authority? [The interface](../contracts/control.md) requires owner authentication and the current pair. FR-03–04 also require a private worker claim and live restrictions.
- [x] CHK003 Does an empty target set imply permission to act? US3 permits only explicitly selected targets. Independent schedule checks still apply.
- [x] CHK004 What proves attribution across two machines? US4 requires actual independent observations on both and keeps missing associations unresolved. The resource section covers native platforms, invalidation and retention.
