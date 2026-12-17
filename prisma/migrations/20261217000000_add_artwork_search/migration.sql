CREATE TABLE "ArtworkSearch" (
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "normalizedEmail" TEXT,
    "filename" TEXT NOT NULL,
    "artworkNumber" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL,
    PRIMARY KEY ("shop", "productId")
);
CREATE INDEX "ArtworkSearch_shop_normalizedEmail_createdAt_idx"
    ON "ArtworkSearch"("shop", "normalizedEmail", "createdAt");
