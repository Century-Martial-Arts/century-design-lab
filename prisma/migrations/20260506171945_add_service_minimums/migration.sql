-- CreateTable
CREATE TABLE "ServiceMinimum" (
    "serviceId" TEXT NOT NULL PRIMARY KEY,
    "minimumValue" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
