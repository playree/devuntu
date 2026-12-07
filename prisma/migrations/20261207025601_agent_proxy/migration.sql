-- CreateEnum
CREATE TYPE "AgentDelegation" AS ENUM ('createBoard', 'manageBoard', 'agentMode', 'boardKnowledge', 'announcement', 'wikiRecursiveDelete');

-- AlterEnum
ALTER TYPE "TicketActivityField" ADD VALUE 'agentMode';

-- AlterTable
ALTER TABLE "ticket_activity" ADD COLUMN     "onBehalfOfId" TEXT;

-- CreateTable
CREATE TABLE "agent_proxy" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "proxyUserId" TEXT NOT NULL,
    "delegations" "AgentDelegation"[],
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_proxy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_proxy_agentId_key" ON "agent_proxy"("agentId");

-- CreateIndex
CREATE INDEX "agent_proxy_proxyUserId_idx" ON "agent_proxy"("proxyUserId");

-- CreateIndex
CREATE INDEX "agent_proxy_updatedById_idx" ON "agent_proxy"("updatedById");

-- AddForeignKey
ALTER TABLE "agent_proxy" ADD CONSTRAINT "agent_proxy_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_proxy" ADD CONSTRAINT "agent_proxy_proxyUserId_fkey" FOREIGN KEY ("proxyUserId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_proxy" ADD CONSTRAINT "agent_proxy_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_activity" ADD CONSTRAINT "ticket_activity_onBehalfOfId_fkey" FOREIGN KEY ("onBehalfOfId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
