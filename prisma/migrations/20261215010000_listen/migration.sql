-- CreateTable
CREATE TABLE "ListenEpisode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "minutes" INTEGER NOT NULL,
    "position" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListenEpisode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListenPart" (
    "episodeId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "speaker" TEXT NOT NULL,
    "words" TEXT NOT NULL,
    "page" INTEGER NOT NULL,
    "audio" BYTEA,
    "lease" TEXT,
    "until" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "ready" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ListenPart_pkey" PRIMARY KEY ("episodeId","sequence")
);

-- CreateIndex
CREATE UNIQUE INDEX "ListenEpisode_userId_requestId_key" ON "ListenEpisode"("userId", "requestId");

-- AddForeignKey
ALTER TABLE "ListenEpisode" ADD CONSTRAINT "ListenEpisode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListenPart" ADD CONSTRAINT "ListenPart_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "ListenEpisode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

