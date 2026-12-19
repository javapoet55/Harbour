CREATE TABLE "ShoppingTrip" (
  "storeName" TEXT, "recipient" TEXT, "sender" TEXT, "channel" TEXT, "sentItems" TEXT,
  "scheduleHash" TEXT NOT NULL,
  "listId" TEXT NOT NULL PRIMARY KEY REFERENCES "ShoppingList"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "taskId" TEXT NOT NULL REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "eventId" TEXT NOT NULL REFERENCES "CalendarEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "submission" TEXT NOT NULL DEFAULT 'DRAFT', "response" TEXT NOT NULL DEFAULT 'WAITING',
  "tokenHash" TEXT, "expiresAt" TIMESTAMP(3), "submittedAt" TIMESTAMP(3), "pickupAt" TIMESTAMP(3),
  "reviewHash" TEXT, "providerReceipt" TEXT
);
CREATE UNIQUE INDEX "ShoppingTrip_taskId_key" ON "ShoppingTrip"("taskId");
CREATE UNIQUE INDEX "ShoppingTrip_eventId_key" ON "ShoppingTrip"("eventId");
CREATE UNIQUE INDEX "ShoppingTrip_tokenHash_key" ON "ShoppingTrip"("tokenHash");
