# NexDo Shopping List Agent

Open Shopping List Agent from Shopping on the web or My Lists on iOS and Android. The native apps open the same authenticated web review on their configured NexDo server. A browser without a NexDo session prompts for sign-in.

Choose groceries, local shopping time, time zone and recurrence. A one-time trip creates one list, task and 30-minute event. A weekly series creates the chosen number of separately reviewable trips, up to 12. Replaying the same schedule reopens its trips. Scheduling uses NexDo’s conflict warnings and writes newly created events to an authorized writable calendar when connected.

Open the task or event, select a verified store or enter a store name and a one-time email address or international SMS number. Check the unverified destination carefully. It stays on this trip’s receipt and is never added to the verified directory. Choose a sender and review the exact destination and message. The request includes unchecked items, quantities, brands and sizes. Personal notes, images, account identifiers and checked items stay out of the message. The approval covers this occurrence and this revision. Edited lists and changed contacts require a new preview. A receipt records the selected contact and submitted items.

Provider acceptance leaves the trip waiting. A definitive rejection permits a newly reviewed retry. An ambiguous submission or a crash during submission prevents another send. The owner receives a follow-up reminder after 24 hours without a store response. The store uses its private link to confirm a pickup time and subsequently mark the groceries ready. Opening the link alone makes no change. Treat possession of the link as authority to respond for the store. The initial link lasts seven days and a confirmed pickup extends access through the following day when necessary. The store form accepts pickup times within the next 30 days.

Only the ready action queues the ready reminder. Delivery uses NexDo’s reminder worker, account and task notification preferences, and registered Web Push subscriptions. The owner separately approves moving the linked task and calendar event to the proposed pickup time. Store email and SMS inboxes are not read.

## Deployment

1. Deploy the included PostgreSQL migration, or the corresponding SQLite migration for development. Set the existing `APP_URL` to the public HTTPS origin serving this installation.
2. Optionally supply `SHOPPING_AGENT_CONTACTS` as a JSON array of store records with a unique `store` display name and a verified `email`, E.164 `sms` number, or both. Verify ownership and the store’s ability to handle pickup requests out of band before adding a contact. Use a branch-specific name for chains. Store search results do not verify order destinations.
3. For email, configure NexDo Execute Gmail or Outlook OAuth, enable `NEXDO_EXECUTE_EMAIL_ENABLED`, and connect the user’s sending account through AI Execution Center → Compose email on the web or the mobile Execute flow. See [Execute email setup](NEXDO_EXECUTE_EMAIL.md). The shopping message uses the reviewed grocery items directly and needs no model key.
4. For SMS, configure the existing Twilio account SID, auth token and sending number. For manual SMS, enter the country code and number in E.164 format, such as +14155550123. For ready notifications, configure VAPID, run the existing notification worker, enable push and register the user’s browser subscription. Native-only installations need a Web Push registration for background delivery.
5. Enable `NEXDO_SHOPPING_AGENT_ENABLED=true` after staging checks. The flag defaults off. The store response endpoint uses this flag too, so disabling the feature pauses responses to outstanding requests.

## Simulated checks

Run `npm test -- src/server/shopping-agent/service.test.ts src/server/execute-email/service.test.ts` and the mobile Shopping List Agent link tests. The tests use disposable SQLite and simulated mail and SMS transports.
