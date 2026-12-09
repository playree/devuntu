-- CreateEnum
CREATE TYPE "TicketEventKind" AS ENUM ('created', 'status_changed', 'assignee_changed', 'agent_state_changed', 'commented');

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
    "commentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_event_pkey" PRIMARY KEY ("id")
);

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
ALTER TABLE "ticket_event" ADD CONSTRAINT "ticket_event_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_event" ADD CONSTRAINT "ticket_event_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_event" ADD CONSTRAINT "ticket_event_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "ticket_comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
