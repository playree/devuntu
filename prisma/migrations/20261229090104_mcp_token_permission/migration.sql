-- CreateEnum
CREATE TYPE "McpTokenPermission" AS ENUM ('readOnly', 'readWrite');

-- AlterTable
ALTER TABLE "mcp_token" ADD COLUMN     "permission" "McpTokenPermission" NOT NULL DEFAULT 'readWrite';
