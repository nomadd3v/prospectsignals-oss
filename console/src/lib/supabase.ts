// Lazily-created Supabase browser client (anon key only, no session persistence).

import { createClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'

// Browser client pinned to the `prospectsignals` schema (mirrors the tracker's
// getSupabase pattern). Per OPS.md the schema is baked into createClient — never
// client.schema() at call sites. Read-only console: no session persistence.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _client: SupabaseClient<any, any, any> | null = null

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getSupabase(): SupabaseClient<any, any, any> | null {
  if (_client) return _client
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
  if (!url || !key) return null
  _client = createClient(url, key, {
    db: { schema: 'prospectsignals' },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  return _client
}
