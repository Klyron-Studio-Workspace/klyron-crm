import "server-only"

import { AsyncLocalStorage } from "node:async_hooks"

import type { CurrentUser } from "@/lib/auth/dal"

// MCP requests carry a token, not a session cookie. This lets them run the CRM's own server
// actions as the token's user, so permissions and checks are the ones the CRM's pages use.
// Only lib/mcp may set it, after the token (or a signed-in approval) has proved who it is.
const store = new AsyncLocalStorage<CurrentUser>()

export const actingUser = () => store.getStore() ?? null
export const actAs = <T>(user: CurrentUser, run: () => Promise<T>) => store.run(user, run)
