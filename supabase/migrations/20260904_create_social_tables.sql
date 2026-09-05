-- ==========================================================
-- NEXORA Social Media Intelligence - Database Schema Migration
-- Migration: 20260904_create_social_tables.sql
-- Description: Create or update social_accounts and social_posts
-- tables with unique constraints for duplicate prevention.
-- ==========================================================

-- Enable UUID extension if not enabled
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. Create social_accounts table if it does not exist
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

-- Ensure all columns exist on social_accounts
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS platform TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS account_name TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS follower_count BIGINT DEFAULT 0;
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.social_accounts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 2. Create social_posts table if it does not exist
CREATE TABLE IF NOT EXISTS public.social_posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    author TEXT NOT NULL,
    content TEXT,
    text TEXT,
    external_id TEXT,
    posted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    likes BIGINT DEFAULT 0,
    comments BIGINT DEFAULT 0,
    replies BIGINT DEFAULT 0,
    shares BIGINT DEFAULT 0,
    reposts BIGINT DEFAULT 0,
    views BIGINT DEFAULT 0,
    url TEXT,
    metadata JSONB DEFAULT '{}'::jsonb
);

-- Ensure all columns exist on social_posts (e.g. posted_at, content, comments, etc.)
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

-- 4. Create performance indexes for querying posts by platform, author, and timestamp
CREATE INDEX IF NOT EXISTS idx_social_posts_platform ON public.social_posts(platform);
CREATE INDEX IF NOT EXISTS idx_social_posts_author ON public.social_posts(author);
CREATE INDEX IF NOT EXISTS idx_social_posts_posted_at ON public.social_posts(posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_accounts_platform ON public.social_accounts(platform);

-- 5. Enable Row Level Security (RLS)
ALTER TABLE public.social_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_posts ENABLE ROW LEVEL SECURITY;

-- 6. Safe idempotent RLS policies
DO $$
BEGIN
    DROP POLICY IF EXISTS "Allow public read access on social_posts" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow public read access on social_accounts" ON public.social_accounts;
    DROP POLICY IF EXISTS "Allow service role full access on social_posts" ON public.social_posts;
    DROP POLICY IF EXISTS "Allow service role full access on social_accounts" ON public.social_accounts;
END $$;

CREATE POLICY "Allow public read access on social_posts"
    ON public.social_posts FOR SELECT USING (true);

CREATE POLICY "Allow public read access on social_accounts"
    ON public.social_accounts FOR SELECT USING (true);

CREATE POLICY "Allow service role full access on social_posts"
    ON public.social_posts FOR ALL
    USING (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres');

CREATE POLICY "Allow service role full access on social_accounts"
    ON public.social_accounts FOR ALL
    USING (auth.jwt() ->> 'role' = 'service_role' OR current_user = 'postgres');

