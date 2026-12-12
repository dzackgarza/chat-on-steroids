# Recording requirements

Review of the [specification](../spec.md) and [contracts](../contracts/recording.md) against [#12](https://github.com/dzackgarza/chat-on-steroids/issues/12).

- [x] CHK001 Does US1 distinguish a lost registration reply from a lost command reply? Each request has its own caller key. A stale registration cannot recover an active claim.
- [x] CHK002 Does US1 identify the evidence for a result, a publication and actual remote receipt? The same result can be read repeatedly. Reading it does not confirm delivery to a model.
- [x] CHK003 Does US2 distinguish an unavailable database, a refused publication and an empty history? FR-02 and A1–A3 include the acknowledgement, failure and latency criteria.
- [x] CHK004 Does US3 define the scope of migration, source retirement and confidentiality? FR-04 through FR-06 and A4–A6 cover the independent corpus comparison, actual placement, account replica and temporary exclusions.
