-- ==========================================================
-- NEXORA Social Media Intelligence - Supabase PostgreSQL Schema
-- Tables: social_accounts, social_posts
-- Safe & idempotent script: creates tables or adds missing columns to existing tables
-- ==========================================================

-- Enable UUID extension if not enabled
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Table: social_accounts
CREATE TABLE IF NOT EXISTS public.social_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    account_name TEXT NOT NULL,
    username TEXT,
    external_id TEXT,
    avatar_url TEXT,
    follower_count BIGINT DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure all columns exist if table was already created in an earlier version
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS platform TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS account_name TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS follower_count BIGINT DEFAULT 0;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 2. Table: social_posts
CREATE TABLE IF NOT EXISTS public.social_posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) DEFAULT auth.uid(),
    platform TEXT NOT NULL,
    author TEXT NOT NULL,
    content TEXT,
    text TEXT, -- Alias / backward-compatibility with existing backend
    external_id TEXT, -- YouTube Video ID or platform post ID for deduplication
    posted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    likes BIGINT DEFAULT 0,
    comments BIGINT DEFAULT 0,
    replies BIGINT DEFAULT 0, -- Alias / backward-compatibility
    shares BIGINT DEFAULT 0,
    reposts BIGINT DEFAULT 0, -- Alias / backward-compatibility
    views BIGINT DEFAULT 0,
    url TEXT,
    metadata JSONB DEFAULT '{}'::jsonb
);

-- Ensure all columns exist if table was already created in an earlier version
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) DEFAULT auth.uid();
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS platform TEXT;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS author TEXT;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS content TEXT;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS text TEXT;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS likes BIGINT DEFAULT 0;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS comments BIGINT DEFAULT 0;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS replies BIGINT DEFAULT 0;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS shares BIGINT DEFAULT 0;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS reposts BIGINT DEFAULT 0;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS views BIGINT DEFAULT 0;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS url TEXT;
ALTER TABLE public.social_posts ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;

-- 3. Safely add unique constraints for deduplication / upsert
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint 
        WHERE conname = 'social_accounts_platform_external_id_key'
    ) THEN
        BEGIN
            ALTER TABLE public.social_accounts 
            ADD CONSTRAINT social_accounts_platform_external_id_key UNIQUE (platform, external_id);
        EXCEPTION
            WHEN others THEN NULL;
        END;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint 
        WHERE conname = 'social_posts_platform_external_id_key'
    ) THEN
        BEGIN
            ALTER TABLE public.social_posts 
            ADD CONSTRAINT social_posts_platform_external_id_key UNIQUE (platform, external_id);
        EXCEPTION
            WHEN others THEN NULL;
        END;
    END IF;
END $$;

-- 4. Indexes for fast analytics and querying
CREATE INDEX IF NOT EXISTS idx_social_posts_platform ON public.social_posts(platform);
CREATE INDEX IF NOT EXISTS idx_social_posts_author ON public.social_posts(author);
CREATE INDEX IF NOT EXISTS idx_social_posts_posted_at ON public.social_posts(posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_posts_user_id ON public.social_posts(user_id);
CREATE INDEX IF NOT EXISTS idx_social_accounts_platform ON public.social_accounts(platform);

-- 5. Enable Row Level Security (RLS)
ALTER TABLE public.social_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_posts ENABLE ROW LEVEL SECURITY;

-- 6. Safe idempotent RLS policies
DO $$
BEGIN
    -- Drop existing policies if they exist before recreating
    DROP POLICY IF EXISTS "Allow public read access on social_posts" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow public read access" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow public insert" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow anon and auth insert on social_posts" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow authenticated insert own posts" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow individual update own posts" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow individual delete own posts" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow service role full access on social_posts" ON public.social_posts;

    DROP POLICY IF EXISTS "Allow public read access on social_accounts" ON public.social_accounts;
    DROP POLICY IF EXISTS "Allow service role full access on social_accounts" ON public.social_accounts;
    DROP POLICY IF EXISTS "Allow anon and auth insert on social_accounts" ON public.social_accounts;
END $$;

-- 6a. social_accounts policies
CREATE POLICY "Allow public read access on social_accounts"
    ON public.social_accounts
    FOR SELECT
    USING (true);

CREATE POLICY "Allow service role full access on social_accounts"
    ON public.social_accounts
    FOR ALL
    USING (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres')
    WITH CHECK (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres');

-- 6b. social_posts policies
CREATE POLICY "Allow public read access on social_posts"
    ON public.social_posts
    FOR SELECT
    USING (true);

CREATE POLICY "Allow authenticated insert own posts"
    ON public.social_posts
    FOR INSERT
    TO authenticated
    WITH CHECK (
        auth.uid() IS NOT NULL AND 
        (user_id IS NULL OR user_id = auth.uid())
    );

CREATE POLICY "Allow individual update own posts"
    ON public.social_posts
    FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Allow individual delete own posts"
    ON public.social_posts
    FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);

CREATE POLICY "Allow service role full access on social_posts"
    ON public.social_posts
    FOR ALL
    USING (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres')
    WITH CHECK (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres');

-- 7. Secure SECURITY DEFINER trigger functions
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p 
        JOIN pg_namespace n ON p.pronamespace = n.oid 
        WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
    ) THEN
        ALTER FUNCTION public.rls_auto_enable() SET search_path = 'pg_catalog';
        REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO postgres, service_role;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_proc p 
        JOIN pg_namespace n ON p.pronamespace = n.oid 
        WHERE n.nspname = 'public' AND p.proname = 'rls_auto_updated'
    ) THEN
        ALTER FUNCTION public.rls_auto_updated() SET search_path = '';
        REVOKE ALL ON FUNCTION public.rls_auto_updated() FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.rls_auto_updated() TO postgres, service_role;
    END IF;
END $$;

-- ==========================================================
-- 8. Table: sentiment_analysis (AI YouTube Sentiment Analytics)
-- ==========================================================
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

-- Ensure all columns exist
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

-- Prevent duplicate comment records using comment_id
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

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_video_id ON public.sentiment_analysis(video_id);
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_sentiment ON public.sentiment_analysis(sentiment);
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_published_at ON public.sentiment_analysis(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_sentiment_analysis_created_at ON public.sentiment_analysis(created_at DESC);

-- Enable RLS
ALTER TABLE public.sentiment_analysis ENABLE ROW LEVEL SECURITY;

-- Safe idempotent RLS policies
DO $$
BEGIN
    DROP POLICY IF EXISTS "Allow public read access on sentiment_analysis" ON public.sentiment_analysis;
    DROP POLICY IF EXISTS "Allow service role full access on sentiment_analysis" ON public.sentiment_analysis;
END $$;

CREATE POLICY "Allow public read access on sentiment_analysis"
    ON public.sentiment_analysis FOR SELECT USING (true);

CREATE POLICY "Allow service role full access on sentiment_analysis"
    ON public.sentiment_analysis FOR ALL
    USING (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres')
    WITH CHECK (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres');

