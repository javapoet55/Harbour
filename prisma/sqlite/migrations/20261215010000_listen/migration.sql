-- CreateTable
CREATE TABLE "ListenEpisode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,
    "position" REAL NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ListenEpisode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ListenPart" (
    "episodeId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "speaker" TEXT NOT NULL,
    "words" TEXT NOT NULL,
    "page" INTEGER NOT NULL,
    "audio" BLOB,
    "lease" TEXT,
    "until" DATETIME,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "ready" BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY ("episodeId", "sequence"),
    CONSTRAINT "ListenPart_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "ListenEpisode" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ListenEpisode_userId_requestId_key" ON "ListenEpisode"("userId", "requestId");

