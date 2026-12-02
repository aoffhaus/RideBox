// The Claude connector's MCP endpoint (/mcp). The OAuth provider (worker/index.ts)
// has already checked the bearer token by the time a request gets here; ctx.props
// holds what the sign-in page stored: the rider's user id and email.

import type { AuthEnv } from '../auth';
import { userExists, userIdByEmail } from '../users';
import { loadRiderData, type RiderData } from './data';
import { handleMcp } from './protocol';
import { INSTRUCTIONS, TOOLS, type ToolCtx } from './tools';

export interface McpEnv extends AuthEnv {
  DB: D1Database;
  /** IANA zone used until the app has saved the rider's own (e.g. "America/Los_Angeles") */
  RIDER_TIMEZONE?: string;
}

/** The account a grant belongs to, if it still exists. Grants from before accounts carry only the email. */
export async function grantUser(db: D1Database, props: { email?: string; userId?: string } | undefined): Promise<string | null> {
  if (props?.userId) return (await userExists(db, props.userId)) ? props.userId : null;
  return props?.email ? userIdByEmail(db, props.email) : null;
}

const INFO = { name: 'ridebox', title: 'RideBox', version: '1.0.0', instructions: INSTRUCTIONS };

export const mcpApiHandler = {
  async fetch(req: Request, env: McpEnv, ctx: ExecutionContext): Promise<Response> {
    // a token stays valid until it expires; re-check the account so removing a user cuts access at once
    const uid = await grantUser(env.DB, (ctx as ExecutionContext & { props?: { email?: string; userId?: string } }).props);
    if (!uid) {
      return new Response(JSON.stringify({ error: 'This account no longer exists.' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    return handleMcp<ToolCtx>(
      req,
      TOOLS,
      async () => {
        let data: Promise<RiderData> | null = null;
        return { db: env.DB, uid, data: () => (data ??= loadRiderData(env.DB, uid, env.RIDER_TIMEZONE)) };
      },
      INFO,
    );
  },
};
