# Recurring tasks and shopping lists

Today includes a Recurring Tasks card below Important Moments. See all opens repeating tasks and shopping lists. General tasks reuse the existing recurrence engine; completing an occurrence creates its successor. New repeating tasks support daily, weekly, monthly and yearly schedules.

Shopping lists support scratch/copy creation, weekly dates, categorized items, quantities, pack sizes, notes, completion, editing, swipe deletion and within-category reordering. Complete Shopping Trip retains history and creates exactly one next weekly list, with copied items unchecked. Missed weeks advance to the next future occurrence on the same weekday. Weekly list generation is completion-driven, not a background job.

The microphone opens a consent-based continuous WebRTC transcription session using the existing authenticated transcription endpoint. Multiple speech turns accumulate until pause/review, with a five-minute session limit. Backgrounding or closing ends recording. Grocery parsing is deterministic and does not make another AI request. Common quantities, fractions and sizes are extracted; every result can be corrected before adding. Unrecognized products remain editable in Other. Live provider audio still needs a physical-device smoke test.

## Backend

Authenticated GET/POST `/api/shopping` supports create, save, delete, complete, share, revoke and parse. Lists belong to the signed-in account. Revisions protect against stale writes; item replacement and completion are transactional. No production seed data is added.

Sharing text uses the native share sheet. Explicitly creating a share link enables a read-only `/shared/shopping/[token]` page. Anyone with that random link can read the list until revoked or deleted. It shows current saved contents; no contacts are uploaded and nothing is sent automatically.

Additive migrations create ShoppingList and ShoppingItem tables in PostgreSQL and the local SQLite test schema. Deploy using the repository's `npm run db:migrate:deploy` release procedure before shipping the new iOS client.

## Verification

- Shopping service integration tests: parsing, owner isolation, stale-write rejection, weekly rollover, explicit sharing/revocation and cascade deletion.
- Existing bounded recurring-task completion integration test.
- Swift model/transcript unit tests, including multiple utterances, duplicate finals and out-of-order final delivery.
- Simulator UI tests use a local URLProtocol fixture: item check-off/edit, copy last list and typed transcript review. No live microphone/provider requests or messages are sent by these tests.
- Production backend compiled with `next build --webpack`; sandbox blocked Turbopack's local worker port.

Release validation (2026-09-17): full backend suite 437 passed / 10 failed; unchanged main reproduces the same 10 failures. Native suite 120 passed / 1 overdue-task failure; verified against unchanged main. Shopping tests pass (5 backend, 4 Swift unit tests, 3 simulator UI flows). Live microphone/provider audio remains a device smoke-test item.

## Continuous voice connection fix

Production rejected the original `gpt-live-transcribe` + `server_vad` session with HTTP 400: turn detection is not supported for that model. The transcription-session endpoint now uses `gpt-4o-transcribe`, retaining automatic pause detection and the existing multi-turn transcript events. A production credential-only probe confirmed HTTP 200 with this configuration; no user audio was sent. iOS preserves useful backend/network error messages and explains that the voice consent switch must be enabled. This server fix also benefits existing app builds.

## Item image attachments

The Item editor supports Photos, camera capture, an editable AI description and Generate with AI, preview, replacement and removal. Save commits the attachment; Cancel discards the editor draft. Attached images take precedence over the bundled AI grocery illustrations and colorful fallbacks. Images are normalized to JPEG thumbnails (maximum 480px / 67KB); re-rendering removes camera EXIF/location metadata. The selected photo is synced to the owner's list, never sent to the image-generation provider. For image generation, AI receives only the item name and optional description after explicit consent. Generation is limited to six attempts per user per hour per server instance with a concurrent-request guard.

`POST /api/shopping/image` returns artwork for preview without saving it. A nullable `ShoppingItem.imageData` column persists thumbnails across copies and weekly rollover. The new PostgreSQL/SQLite migrations add this column. Explicit JSON null removes an image; an omitted field preserves images from older clients. List requests are capped at 4MB. Text/link sharing remains text-only for attached photos.

## Photo identification

After camera capture or Photos selection, **Fill Details** lets iOS Vision read the label and classify the object locally. The editor asks each time. **Enter Manually** keeps the attachment without making a recognition request. A higher-resolution copy is used only in memory; saved items keep their normal thumbnail. OpenAI does not receive photo bytes.

`POST /api/shopping/recognize` requires sign-in and `{ consent: true, labels: string[], text: string[] }` (up to 6 object labels and 16 printed lines, each up to 160 characters). Raw image requests are rejected. NexDo screens the observations before quota or network access, then requests structured output using the existing `OPENAI_API_KEY` and optional `OPENAI_SHOPPING_VISION_MODEL` (default `gpt-5.4-mini`). The request uses `store: false`, no tools and a 30-second timeout. The daily shopping photo quota applies, with at most 30 attempts per user per hour per server instance and one concurrent request.

The editor fills missing name, default category, brand, size and notes. Brand, size and variant notes must appear in the printed text. A multipack count is a size, not the purchase quantity. The editor preserves manual entries, ignores stale responses, and leaves ambiguous results for manual entry or retry. Only Save commits the item.

Deploy the API before the updated iOS client. Device QA: capture a labeled multipack → Fill Details → check size and purchase quantity → edit brand → Save → reopen. Repeat with a non-food object, blurry image, Enter Manually, retry, cancellation and Photos selection. Confirm declining sends no recognition request and photo bytes never appear in recognition requests.

## List recommendations and search refinements (September 25)

The iOS Shopping Recommendations screen uses authenticated `POST /api/shopping/recommendations` with the question, list title and item names. The endpoint supplies this context to GPT and returns structured suggestions without mutation tools or approval actions. General grocery questions such as “What practical essentials are missing from this list?” are supported. Responses do not add items automatically. Provider failures keep retry available; requests are limited to 30 per user per hour per server instance, with one in flight per user. The existing OpenAI key and model setting are used.

My Lists uses its Create New List card instead of a duplicate navigation-bar plus button. Task search resets to all statuses, priorities and dates, including undated and old completed tasks; open matches appear first. Business-result cards use a single map symbol and white selection-button text. Generated outreach asks only for availability and labels numeric locations `Zip:`. Recognizable legacy generated drafts refresh on read; personalized copy is preserved, and newly saved drafts are explicitly marked as edited.

## Typed and dictated items, repeat completion and store details (December 26)

**Reading typed text.** `parse` turns typed, pasted or dictated text into items on the server, for the iPhone app, the Android app, the web app and the assistant. It now:

- keeps a name whole when "and" or a number belongs to it: "half and half", "mac and cheese", "two percent milk", "seven grain bread", "7 Up", "vitamin A", "can opener";
- reads pasted lists with bullets, check boxes or numbers ("- milk", "[ ] eggs", "1. bread") and dictation with full stops and filler ("We need milk. Also get eggs please.");
- reads amounts written as "1 1/2 pounds of beef", "one and a half pounds", "a couple of lemons", "2x paper towels", "bananas x3", "1 lb. ground beef", "two 12 oz cans of tuna";
- drops parts that are not items (a lone number, "and", "buy").

**Aisle.** `categoryFor` picks the category from the last word that names a kind of food, after a short list of whole phrases. "Peanut butter" is Pantry, "orange juice" is Drinks, "butternut squash" and "eggplant" are Produce, "aluminum foil" is Household, "pepperoni pizza" is Frozen. A word inside another word no longer counts ("scanner" is not a can, "pecans" are not cans, "watermelon" is not water).

**Completing twice.** `complete` on a trip that is already complete returns the same answer as the first time, whatever revision the request carries: the next weekly list, or the completed list itself for a one-off list or when the next list has been deleted. It never makes a second next list. A phone that lost the first answer can retry safely. On both phones Complete Shopping is off on a completed list.

**Store details.** A save keeps the store's website and place unless the request itself changes the store's name, address or ZIP. A client that sends no store fields (the web app, the assistant) no longer clears them.

**Web.** Every typed item and every suggestion goes through `parse`, as on the phones, so one typed item also gets its amount and aisle. If the server cannot be reached the text is still added as typed.

**Assistant.** An assistant edit reads the list in its saved order, so adding, checking or removing an item keeps the order the owner set.

**Shared link wording.** The shared page shows the checked items of the list. The share sheet on both phones now says so, as the web app does.

**iPhone dates.** My Lists and List settings show and pick the shopping date in the list's own time zone.
