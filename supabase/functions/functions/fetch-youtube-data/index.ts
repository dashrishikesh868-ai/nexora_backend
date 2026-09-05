// ============================================================================
// NEXORA Social Media Intelligence - Supabase Edge Function: fetch-youtube-data
// Securely proxies YouTube Data API v3, normalizes data, and persists to Supabase.
// ============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

// Standard CORS headers allowing secure browser invocation
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface YouTubeSearchItem {
  id?: {
    videoId?: string;
  };
  snippet?: {
    publishedAt?: string;
    channelId?: string;
    title?: string;
    description?: string;
    channelTitle?: string;
    thumbnails?: Record<string, { url?: string }>;
  };
}

interface YouTubeVideoItem {
  id: string;
  snippet?: {
    publishedAt?: string;
    channelId?: string;
    title?: string;
    description?: string;
    channelTitle?: string;
    thumbnails?: Record<string, { url?: string }>;
  };
  statistics?: {
    viewCount?: string;
    likeCount?: string;
    commentCount?: string;
  };
}

serve(async (req: Request) => {
  // 1. Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  // 2. Enforce POST method
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Method not allowed. Only POST is supported." }),
      {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }

  try {
    // 3. Securely read YOUTUBE_API_KEY from Supabase Edge Function Secrets
    const youtubeApiKey = Deno.env.get("YOUTUBE_API_KEY");
    if (!youtubeApiKey || youtubeApiKey.trim() === "") {
      return new Response(
        JSON.stringify({
          error: "YouTube API key is not configured in Supabase Edge Function secrets.",
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // 4. Parse request payload
    let body: { query?: string; maxResults?: number };
    try {
      body = await req.json();
    } catch {
      return new Response(
        JSON.stringify({
          error: "Malformed request. Expected valid JSON body with 'query' field.",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const searchQuery = body?.query?.trim();
    if (!searchQuery) {
      return new Response(
        JSON.stringify({
          error: "Missing required parameter: 'query' is required.",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const maxResults = Math.min(Math.max(Number(body?.maxResults) || 10, 1), 50);

    // 5. Call YouTube Data API v3 Search endpoint
    const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
    searchUrl.searchParams.set("part", "snippet");
    searchUrl.searchParams.set("type", "video");
    searchUrl.searchParams.set("q", searchQuery);
    searchUrl.searchParams.set("maxResults", String(maxResults));
    searchUrl.searchParams.set("key", youtubeApiKey);

    const searchResponse = await fetch(searchUrl.toString());

    if (!searchResponse.ok) {
      const errorData = await searchResponse.json().catch(() => ({}));
      const apiErrorMessage =
        errorData?.error?.message || `YouTube API responded with status ${searchResponse.status}`;

      // Check for common YouTube API errors
      if (searchResponse.status === 403) {
        return new Response(
          JSON.stringify({
            error: "YouTube API quota exceeded or API key does not have YouTube Data API v3 enabled.",
            details: apiErrorMessage,
          }),
          {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      if (searchResponse.status === 400) {
        return new Response(
          JSON.stringify({
            error: "Invalid request to YouTube API.",
            details: apiErrorMessage,
          }),
          {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      return new Response(
        JSON.stringify({
          error: "Failed to fetch YouTube data from Google API.",
          details: apiErrorMessage,
        }),
        {
          status: 502,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const searchResult = await searchResponse.json();
    const items: YouTubeSearchItem[] = searchResult?.items || [];

    if (items.length === 0) {
      return new Response(
        JSON.stringify({
          success: true,
          count: 0,
          data: [],
          message: `No YouTube videos found matching "${searchQuery}".`,
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // Extract video IDs for detailed statistics call
    const videoIds = items
      .map((item) => item.id?.videoId)
      .filter((id): id is string => Boolean(id));

    // 6. Fetch full video statistics (likes, comments, views)
    let videoDetails: Record<string, YouTubeVideoItem> = {};
    if (videoIds.length > 0) {
      const videosUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
      videosUrl.searchParams.set("part", "snippet,statistics");
      videosUrl.searchParams.set("id", videoIds.join(","));
      videosUrl.searchParams.set("key", youtubeApiKey);

      const videosResponse = await fetch(videosUrl.toString());
      if (videosResponse.ok) {
        const videosData = await videosResponse.json();
        const videoItems: YouTubeVideoItem[] = videosData?.items || [];
        for (const v of videoItems) {
          videoDetails[v.id] = v;
        }
      }
    }

    // 7. Normalize data according to NEXORA schema specifications
    const normalizedAccounts: Array<{
      platform: string;
      account_name: string;
      username: string;
      external_id: string;
      avatar_url: string | null;
      updated_at: string;
    }> = [];

    const normalizedPosts: Array<{
      platform: string;
      author: string;
      content: string;
      text: string;
      external_id: string;
      posted_at: string | null;
      likes: number;
      comments: number;
      replies: number;
      shares: number;
      reposts: number;
      views: number;
      url: string;
      metadata: Record<string, unknown>;
    }> = [];

    const seenAccountIds = new Set<string>();

    for (const item of items) {
      const videoId = item.id?.videoId;
      if (!videoId) continue;

      const detail = videoDetails[videoId];
      const snippet = detail?.snippet || item.snippet;
      const stats = detail?.statistics;

      const channelTitle = snippet?.channelTitle?.trim() || "Unknown Channel";
      const channelId = snippet?.channelId || "";
      const videoTitle = snippet?.title?.trim() || "";
      const videoDescription = snippet?.description?.trim() || "";
      const publishedAt = snippet?.publishedAt || null;
      const thumbnail =
        snippet?.thumbnails?.high?.url ||
        snippet?.thumbnails?.medium?.url ||
        snippet?.thumbnails?.default?.url ||
        null;

      const likes = stats?.likeCount ? parseInt(stats.likeCount, 10) : 0;
      const comments = stats?.commentCount ? parseInt(stats.commentCount, 10) : 0;
      const views = stats?.viewCount ? parseInt(stats.viewCount, 10) : 0;
      const shares = 0; // YouTube API does not provide a public share count

      // Content combines title and summary description
      const fullContent = videoDescription
        ? `${videoTitle}\n\n${videoDescription}`
        : videoTitle;

      // Deduplicate accounts within this batch
      if (channelId && !seenAccountIds.has(channelId)) {
        seenAccountIds.add(channelId);
        normalizedAccounts.push({
          platform: "youtube",
          account_name: channelTitle,
          username: channelId,
          external_id: channelId,
          avatar_url: null,
          updated_at: new Date().toISOString(),
        });
      }

      normalizedPosts.push({
        platform: "youtube",
        author: channelTitle,
        content: fullContent,
        text: videoTitle,
        external_id: videoId,
        posted_at: publishedAt,
        likes: isNaN(likes) ? 0 : likes,
        comments: isNaN(comments) ? 0 : comments,
        replies: isNaN(comments) ? 0 : comments,
        shares: shares,
        reposts: shares,
        views: isNaN(views) ? 0 : views,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        metadata: {
          videoId,
          channelId,
          channelTitle,
          title: videoTitle,
          description: videoDescription,
          thumbnailUrl: thumbnail,
          publishedAt,
        },
      });
    }

    // 8. Persist to Supabase Database (if configured in environment)
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey =
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY");

    let dbSaved = false;
    let dbErrorDetails: string | null = null;

    if (supabaseUrl && supabaseServiceKey) {
      try {
        const supabase = createClient(supabaseUrl, supabaseServiceKey);

        // Upsert accounts to prevent duplicate records
        if (normalizedAccounts.length > 0) {
          const { error: accountError } = await supabase
            .from("social_accounts")
            .upsert(normalizedAccounts, {
              onConflict: "platform,external_id",
              ignoreDuplicates: false,
            });

          if (accountError) {
            console.error("Database accounts upsert note:", accountError.message);
          }
        }

        // Upsert posts to prevent duplicate records
        if (normalizedPosts.length > 0) {
          const { error: postError } = await supabase
            .from("social_posts")
            .upsert(normalizedPosts, {
              onConflict: "platform,external_id",
              ignoreDuplicates: false,
            });

          if (postError) {
            console.error("Database posts upsert note:", postError.message);
            dbErrorDetails = postError.message;
          } else {
            dbSaved = true;
          }
        }
      } catch (dbErr: unknown) {
        console.error("Database connection exception:", dbErr instanceof Error ? dbErr.message : "Unknown DB error");
        dbErrorDetails = dbErr instanceof Error ? dbErr.message : "Database connection failure";
      }
    }

    // 9. Return safe, normalized data to frontend
    return new Response(
      JSON.stringify({
        success: true,
        query: searchQuery,
        count: normalizedPosts.length,
        dbSaved,
        dbError: dbErrorDetails,
        data: normalizedPosts,
        accounts: normalizedAccounts,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error: unknown) {
    // Top-level safe error handling
    const safeError = error instanceof Error ? error.message : "Internal Server Error";
    console.error("Unhandled Edge Function error:", safeError);

    return new Response(
      JSON.stringify({
        error: "An unexpected error occurred while processing the YouTube request.",
        details: safeError,
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
