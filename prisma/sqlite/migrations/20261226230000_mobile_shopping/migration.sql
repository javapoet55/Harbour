ALTER TABLE "ShoppingItem" ADD COLUMN "priceCents" INTEGER;
ALTER TABLE "ShoppingList" ADD COLUMN "budgetCents" INTEGER;
CREATE TABLE "ShoppingMember" (
 "listId" TEXT NOT NULL REFERENCES "ShoppingList"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "role" TEXT NOT NULL,
 "accepted" BOOLEAN NOT NULL DEFAULT false,
 "alerts" BOOLEAN NOT NULL DEFAULT true,
 PRIMARY KEY ("listId","userId")
);
CREATE INDEX "ShoppingMember_userId_accepted_idx" ON "ShoppingMember"("userId","accepted");
CREATE TABLE "ShoppingChange" (
 "id" TEXT PRIMARY KEY NOT NULL,
 "listId" TEXT NOT NULL REFERENCES "ShoppingList"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "actor" TEXT NOT NULL,
 "message" TEXT NOT NULL,
 "revision" INTEGER NOT NULL
);
CREATE INDEX "ShoppingChange_listId_revision_idx" ON "ShoppingChange"("listId","revision");
