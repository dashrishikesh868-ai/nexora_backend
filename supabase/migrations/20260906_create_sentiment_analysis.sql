-- ==========================================================
-- NEXORA Social Media Intelligence - Database Schema Migration
-- Migration: 20260906_create_sentiment_analysis.sql
-- Description: Create sentiment_analysis table with duplicate prevention,
-- indexes, and RLS policies for AI YouTube sentiment analytics.
-- ==========================================================

-- Enable UUID extension if not enabled
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Create sentiment_analysis table if it does not exist
CREATE TABLE IF NOT EXISTS public.sentiment_analysis (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    video_id TEXT NOT NULL,
    comment_id TEXT NOT NULL,
    comment_text TEXT,
    sentiment TEXT NOT NULL CHECK (sentiment IN ('positive', 'neutral', 'negative')),
    confidence DOUBLE PRECISION DEFAULT 0.0,
    positive_score DOUBLE PRECISION DEFAULT 0.0,
    neutral_score DOUBLE PRECISION DEFAULT 0.0,
    negative_score DOUBLE PRECISION DEFAULT 0.0,
    author_name TEXT,
    published_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure all required columns exist if the table was partially created previously
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS video_id TEXT;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS comment_id TEXT;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS comment_text TEXT;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS sentiment TEXT;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS confidence DOUBLE PRECISION DEFAULT 0.0;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS positive_score DOUBLE PRECISION DEFAULT 0.0;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS neutral_score DOUBLE PRECISION DEFAULT 0.0;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS negative_score DOUBLE PRECISION DEFAULT 0.0;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS author_name TEXT;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;
ALTER TABLE public.sentiment_analysis ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();

-- 2. Prevent duplicate comment records using comment_id (Unique Constraint)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint 
        WHERE conname = 'sentiment_analysis_comment_id_key'
    ) THEN
        BEGIN
            ALTER TABLE public.sentiment_analysis 
            ADD CONSTRAINT sentiment_analysis_comment_id_key UNIQUE (comment_id);
        EXCEPTION
            WHEN others THEN NULL;
        END;
    END IF;
END $$;

-- 3. Performance indexes for video analytics, sentiment filtering, and chronological sorting
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_video_id ON public.sentiment_analysis(video_id);
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_sentiment ON public.sentiment_analysis(sentiment);
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_published_at ON public.sentiment_analysis(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_created_at ON public.sentiment_analysis(created_at DESC);

-- 4. Enable Row Level Security (RLS)
ALTER TABLE public.sentiment_analysis ENABLE ROW LEVEL SECURITY;

-- 5. Safe idempotent RLS policies
DO $$
BEGIN
    DROP POLICY IF EXISTS "Allow public read access on sentiment_analysis" ON public.sentiment_analysis;
    DROP POLICY IF EXISTS "Allow service role full access on sentiment_analysis" ON public.sentiment_analysis;
    DROP POLICY IF EXISTS "Allow authenticated read on sentiment_analysis" ON public.sentiment_analysis;
END $$;

-- Public/authenticated read access for analytics visualizations
CREATE POLICY "Allow public read access on sentiment_analysis"
    ON public.sentiment_analysis
    FOR SELECT
    USING (true);

-- Service role full access for Edge Function writes and administration
CREATE POLICY "Allow service role full access on sentiment_analysis"
    ON public.sentiment_analysis
    FOR ALL
    USING (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres')
    WITH CHECK (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres');
