-- CreateEnum
CREATE TYPE "WikiAnnouncementNotifyMention" AS ENUM ('none', 'here', 'channel');

-- AlterTable
ALTER TABLE "wiki_announcement_notify" ADD COLUMN     "mention" "WikiAnnouncementNotifyMention" NOT NULL DEFAULT 'none';
