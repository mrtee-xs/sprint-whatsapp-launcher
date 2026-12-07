-- =============================================================================
-- Balogun Design Outreach — Lightweight Supabase Memory & Session Schema
-- =============================================================================
-- Safe to run on your existing Balos Supabase project (xsiitikrcckzivadvact).
-- Uses strictly `design_*` table names so zero existing real-estate tables are touched.
-- Your live leads, design briefs, and bot config live in Google Sheets
-- (10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs) so you & Gemini can edit them directly.
-- =============================================================================

-- 1. Multi-session WAHA quota & horizontal scaling table
CREATE TABLE IF NOT EXISTS public.design_waha_sessions (
    session_name TEXT PRIMARY KEY,
    phone_e164 TEXT NOT NULL,
    daily_limit INT NOT NULL DEFAULT 30,
    sends_today INT NOT NULL DEFAULT 0,
    followup_limit_today INT NOT NULL DEFAULT 25,
    followups_today INT NOT NULL DEFAULT 0,
    min_gap_seconds INT NOT NULL DEFAULT 720, -- 12 min floor between cold sends
    consecutive_errors INT NOT NULL DEFAULT 0,
    last_outbound_at TIMESTAMPTZ,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed primary warmed business session (`default` = 09169768208)
-- To scale to 60–90/day later, insert 'session_2', 'session_3' rows here!
INSERT INTO public.design_waha_sessions (
    session_name, phone_e164, daily_limit, followup_limit_today, min_gap_seconds, is_active
)
VALUES ('default', '2349169768208', 30, 25, 720, TRUE)
ON CONFLICT (session_name) DO NOTHING;

-- 2. Conversation memory & webhook idempotency / dedupe log
CREATE TABLE IF NOT EXISTS public.design_messages (
    id BIGSERIAL PRIMARY KEY,
    lead_num INT,
    brand_name TEXT,
    wa_chat_id TEXT NOT NULL,
    phone_e164 TEXT,
    wa_message_id TEXT UNIQUE,
    direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
    sent_by TEXT NOT NULL DEFAULT 'n8n' CHECK (sent_by IN ('n8n', 'human', 'lead')),
    message_type TEXT NOT NULL DEFAULT 'text',
    body TEXT,
    media_file_id TEXT,
    ai_intent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_design_messages_chat_time
    ON public.design_messages (wa_chat_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_design_messages_phone_time
    ON public.design_messages (phone_e164, created_at DESC);

-- 3. WhatsApp @lid <-> Phone Number resolution cache
CREATE TABLE IF NOT EXISTS public.design_lid_cache (
    wa_lid TEXT PRIMARY KEY,
    phone_e164 TEXT NOT NULL,
    wa_chat_id TEXT NOT NULL,
    lead_num INT,
    brand_name TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_design_lid_cache_phone
    ON public.design_lid_cache (phone_e164);

-- 4. Atomic helper function to reset daily counters at 00:05 WAT
CREATE OR REPLACE FUNCTION public.reset_design_waha_daily_quotas()
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE public.design_waha_sessions
    SET sends_today = 0,
        followups_today = 0,
        consecutive_errors = 0,
        updated_at = NOW();
END;
$$;
