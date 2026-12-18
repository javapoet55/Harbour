# AI Usage & Cost

The Execution Center displays recorded OpenAI server API usage for the authenticated account and selected rolling 7/30/90-day period. It reads the existing AiApiReceipt table, not AI quota counters; the same receipts are used in the admin API Cost report. Email Execute now runs in authenticated health/receipt context and is tagged Email Execute. Shopping List Agent's deterministic request does not call a model.

Metrics include request count (including unsuccessful attempts), reported input/output tokens, partial estimated USD, priced coverage and feature/model/operation breakdown. Null estimates or token counts are unavailable, never assumed zero. Costs are stored estimates based on the receipt's pricing configuration; update NEXDO_AI_PRICES_JSON as appropriate. This is not an invoice, a charge to the user, or total company spend. Realtime voice receipts remain in the separate Voice Analytics report, and external service fees, unobserved routes, anonymous/background calls without user attribution, discounts, taxes and missing prices are excluded. Historical unattributed Email Execute receipts cannot be safely assigned to an account.

No new schema or duplicate ledger; only full Execution Center loads the usage query. If usage telemetry cannot be read, execution history and approvals remain accessible.
