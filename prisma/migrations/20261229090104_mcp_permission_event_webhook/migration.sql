-- CreateEnum
CREATE TYPE "McpTokenPermission" AS ENUM ('readOnly', 'readWrite');

-- CreateEnum
CREATE TYPE "McpEventAuthKind" AS ENUM ('oauth', 'pat', 'agent');

-- AlterTable
ALTER TABLE "mcp_token" ADD COLUMN     "permission" "McpTokenPermission" NOT NULL DEFAULT 'readWrite';

-- CreateTable
CREATE TABLE "mcp_event_subscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "authKind" "McpEventAuthKind" NOT NULL,
    "clientId" TEXT NOT NULL,
    "authorizedAt" TIMESTAMP(3) NOT NULL,
    "scope" JSONB NOT NULL,
    "filter" JSONB NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "previousSecret" TEXT,
    "previousSecretExpiresAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3) NOT NULL,
    "cursor" TEXT NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "retryEventId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mcp_event_subscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mcp_event_subscription_userId_url_idx" ON "mcp_event_subscription"("userId", "url");

-- CreateIndex
CREATE INDEX "mcp_event_subscription_expiresAt_idx" ON "mcp_event_subscription"("expiresAt");

-- AddForeignKey
ALTER TABLE "mcp_event_subscription" ADD CONSTRAINT "mcp_event_subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
