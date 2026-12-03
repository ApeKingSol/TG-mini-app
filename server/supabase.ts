import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || '';
// Server-side writes need the service-role key (bypasses RLS; never shipped to the browser).
// Falls back to the anon key so local dev keeps working, but once RLS on `profiles` allows no
// anon writes (see supabase/profiles_rls.sql), only the service-role key can
// write there.
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';

// Fallback to mock if not configured
export const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } })
  : null;
