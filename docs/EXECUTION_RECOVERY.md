# Execution Center recovery and live status

While the execution center is visible, clients refresh the owner-scoped read model approximately every 15 seconds (not a push or delivery guarantee). Web pauses in hidden tabs, and native clients stop polling in the background. Pending provider submissions are never repeated by polling. Refresh status manually at any time.

Recovery:
- Definitive rejection: resolve the cause and review the exact current recipient and content before a new approval.
- In progress: wait for status; never retry an active claim.
- Unknown/timeout: do not automatically resend. Check Sent mail or contact the store directly. An unexpected adapter exception conservatively persists an uncertain outcome. A persistence error may leave the prior claim in progress until the stale-claim rule applies.
- Accepted: provider acceptance is not delivery or store confirmation. Store readiness requires the store confirmation link.
- If a submission or refresh fails on the review screen, refresh the server snapshot before another approval; discard the prior shopping preview.

These controls do not activate live provider credentials or enable feature flags. Test with simulated mail/SMS only.