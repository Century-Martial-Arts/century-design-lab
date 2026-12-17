-- CreateTable
CREATE TABLE "ArtworkPreviewJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "artworkFileUrl" TEXT NOT NULL,
    "artworkFileName" TEXT,
    "payloadJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "processedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ArtworkPreviewCandidate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "targetKey" TEXT NOT NULL,
    "itemId" TEXT,
    "itemDescription" TEXT,
    "itemColor" TEXT,
    "itemColorDescription" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "confidence" REAL,
    "sourcePage" INTEGER,
    "cropJson" TEXT,
    "imageUrl" TEXT,
    "fileId" TEXT,
    "candidateJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ArtworkPreviewCandidate_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "ArtworkPreviewJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ArtworkPreviewJob_shop_status_idx" ON "ArtworkPreviewJob"("shop", "status");

-- CreateIndex
CREATE INDEX "ArtworkPreviewJob_productId_idx" ON "ArtworkPreviewJob"("productId");

-- CreateIndex
CREATE INDEX "ArtworkPreviewCandidate_jobId_targetKey_idx" ON "ArtworkPreviewCandidate"("jobId", "targetKey");

-- CreateIndex
CREATE INDEX "ArtworkPreviewCandidate_status_idx" ON "ArtworkPreviewCandidate"("status");
