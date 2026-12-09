-- CreateEnum
CREATE TYPE "AgentDelegation" AS ENUM ('createBoard', 'manageBoard', 'agentMode', 'boardKnowledge', 'announcement', 'wikiRecursiveDelete');

-- CreateEnum
CREATE TYPE "TicketEventKind" AS ENUM ('created', 'status_changed', 'assignee_changed', 'agent_state_changed', 'commented');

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

-- CreateTable
CREATE TABLE "ticket_event" (
    "id" TEXT NOT NULL,
    "txId" xid8 NOT NULL DEFAULT pg_current_xact_id(),
    "seq" BIGSERIAL NOT NULL,
    "boardId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "kind" "TicketEventKind" NOT NULL,
    "actorId" TEXT,
    "before" TEXT,
    "after" TEXT,
    "awaitingDecision" BOOLEAN,
    "commentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_proxy_agentId_key" ON "agent_proxy"("agentId");

-- CreateIndex
CREATE INDEX "agent_proxy_proxyUserId_idx" ON "agent_proxy"("proxyUserId");

-- CreateIndex
CREATE INDEX "agent_proxy_updatedById_idx" ON "agent_proxy"("updatedById");

-- CreateIndex
CREATE INDEX "ticket_event_txId_seq_idx" ON "ticket_event"("txId", "seq");

-- CreateIndex
CREATE INDEX "ticket_event_ticketId_idx" ON "ticket_event"("ticketId");

-- CreateIndex
CREATE INDEX "ticket_event_boardId_idx" ON "ticket_event"("boardId");

-- CreateIndex
CREATE INDEX "ticket_event_commentId_idx" ON "ticket_event"("commentId");

-- CreateIndex
CREATE INDEX "ticket_event_createdAt_idx" ON "ticket_event"("createdAt");

-- AddForeignKey
ALTER TABLE "agent_proxy" ADD CONSTRAINT "agent_proxy_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_proxy" ADD CONSTRAINT "agent_proxy_proxyUserId_fkey" FOREIGN KEY ("proxyUserId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_proxy" ADD CONSTRAINT "agent_proxy_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_activity" ADD CONSTRAINT "ticket_activity_onBehalfOfId_fkey" FOREIGN KEY ("onBehalfOfId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_event" ADD CONSTRAINT "ticket_event_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_event" ADD CONSTRAINT "ticket_event_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_event" ADD CONSTRAINT "ticket_event_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "ticket_comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
