/**
 * MCP ツールの引数のスキーマで、複数のツール群に共通するもの(サーバー専用)
 *
 * `mcp.ts` はトークンの発行画面からも読むので、ツールの引数はこちらに置く。
 */

import { z } from 'zod'

/** ボード ID かボードキーを受ける引数(`resolveBoardId` が解決する)。説明は使う側で付ける */
export const zMcpBoardRef = z.string().min(1)
