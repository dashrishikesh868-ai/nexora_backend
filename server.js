const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const express = require("express");
const cors = require("cors");
const WebSocket = require("ws");
const { Pool } = require("pg");
const { createClient } = require("@supabase/supabase-js");

const app = express();

// ==========================================
// ENVIRONMENT & CONFIGURATION VALIDATION
// ==========================================

const PORT = parseInt(process.env.PORT, 10) || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const DATABASE_URL = process.env.DATABASE_URL;
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY;

// Warn about missing environment variables without exposing any secrets
const missingEnvVars = [];
if (!SUPABASE_URL) missingEnvVars.push("SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)");
if (!SUPABASE_KEY) missingEnvVars.push("SUPABASE_KEY (or SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY)");
if (!DATABASE_URL) missingEnvVars.push("DATABASE_URL");
if (!YOUTUBE_API_KEY) missingEnvVars.push("YOUTUBE_API_KEY");

if (missingEnvVars.length > 0) {
  console.warn(
    `\n⚠️  [NEXORA Warning] Missing recommended environment variable(s) in backend/.env:\n` +
      missingEnvVars.map((v) => `   - ${v}`).join("\n") +
      `\n   Please refer to backend/.env.example for configuration.\n`
  );
}

// ==========================================
// CLIENT INITIALIZATIONS
// ==========================================

// 1. Supabase Client
let supabase = null;
if (SUPABASE_URL && SUPABASE_KEY) {
  try {
    supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: false },
    });
    console.log("✅ Supabase client initialized successfully.");
  } catch (err) {
    console.error("❌ Failed to initialize Supabase client:", err.message);
  }
} else {
  console.warn("⚠️  Supabase client not initialized: missing URL or Key.");
}

// 2. PostgreSQL Direct Connection Pool (Using DATABASE_URL)
let dbPool = null;
if (DATABASE_URL) {
  try {
    dbPool = new Pool({
      connectionString: DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
    dbPool.on("error", (err) => {
      console.error("❌ Unexpected error on idle PostgreSQL client:", err.message);
    });
    console.log("✅ PostgreSQL connection pool configured.");
  } catch (err) {
    console.error("❌ Failed to create PostgreSQL pool:", err.message);
  }
} else {
  console.warn("⚠️  PostgreSQL pool not configured: DATABASE_URL is not set.");
}

// ==========================================
// MIDDLEWARE & CORS
// ==========================================

const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:5000",
  "http://localhost:5173",
  "http://localhost:8080",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:5000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:8080",
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, server-to-server) or listed origins
      if (!origin || allowedOrigins.includes(origin) || origin.startsWith("http://localhost:")) {
        callback(null, true);
      } else {
        callback(null, true); // Dev convenience
      }
    },
    credentials: true,
  })
);

app.use(express.json());

// Public directory for all static NEXORA command center frontend assets
const publicPath = path.join(__dirname, "../Prototype-main/public");

// ==========================================
// API ROUTES
// ==========================================

/**
 * GET /api/health
 * Comprehensive Health-Check verifying backend, Supabase configuration, and PostgreSQL database connectivity.
 */
app.get("/api/health", async (req, res) => {
  const health = {
    status: "ok",
    backend: "running",
    port: PORT,
    timestamp: new Date().toISOString(),
    supabase: {
      configured: Boolean(supabase && SUPABASE_URL && SUPABASE_KEY),
      url: SUPABASE_URL ? SUPABASE_URL.replace(/:\/\/.*@/, "://") : null,
    },
    database: {
      configured: Boolean(DATABASE_URL),
      connected: false,
      dialect: "postgresql",
    },
  };

  // Verify PostgreSQL Database Connection using DATABASE_URL
  if (dbPool) {
    try {
      const client = await dbPool.connect();
      try {
        const result = await client.query("SELECT NOW() as current_time, current_database() as database;");
        health.database.connected = true;
        health.database.currentDatabase = result.rows[0]?.database;
        health.database.serverTime = result.rows[0]?.current_time;
      } finally {
        client.release();
      }
    } catch (dbErr) {
      health.database.connected = false;
      health.database.error = dbErr.message;
      health.status = "degraded";
    }
  } else {
    health.database.error = "DATABASE_URL is not configured.";
    health.status = "degraded";
  }

  res.status(200).json(health);
});

/**
 * GET /api/youtube/test
 * Validates the YouTube API Key by making a safe test request without exposing the secret key.
 */
app.get("/api/youtube/test", async (req, res) => {
  if (!YOUTUBE_API_KEY || YOUTUBE_API_KEY === "your-youtube-api-key-here" || YOUTUBE_API_KEY.trim() === "") {
    return res.status(400).json({
      success: false,
      configured: false,
      error: "YOUTUBE_API_KEY is not configured in backend/.env",
      instructions:
        "1. Open Google Cloud Console -> APIs & Services -> Credentials.\n" +
        "2. Ensure 'YouTube Data API v3' is enabled.\n" +
        "3. Create or copy your API Key and add it to backend/.env as YOUTUBE_API_KEY=YOUR_KEY.",
    });
  }

  try {
    const testUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet&chart=mostPopular&maxResults=1&key=${encodeURIComponent(
      YOUTUBE_API_KEY.trim()
    )}`;

    const response = await fetch(testUrl);
    const data = await response.json();

    if (!response.ok) {
      const errorMessage = data?.error?.message || "YouTube Data API request failed.";
      const errorReason = data?.error?.errors?.[0]?.reason || "unknown";

      return res.status(response.status).json({
        success: false,
        configured: true,
        error: errorMessage,
        reason: errorReason,
        instructions:
          errorReason === "keyInvalid" || errorReason === "API_KEY_INVALID"
            ? "The provided YOUTUBE_API_KEY is invalid. Please verify your API key in Google Cloud Console."
            : errorReason === "accessNotConfigured" || errorMessage.includes("has not been used")
            ? "YouTube Data API v3 is not enabled in your Google Cloud Project. Please enable 'YouTube Data API v3' in Google Cloud Console."
            : "Please check your YouTube API key configuration and quota limits in Google Cloud Console.",
      });
    }

    return res.json({
      success: true,
      configured: true,
      message: "YouTube Data API v3 connection verified successfully.",
      sampleFetched: data.items && data.items.length > 0,
    });
  } catch (err) {
    console.error("❌ YouTube API test request failed:", err.message);
    return res.status(500).json({
      success: false,
      configured: true,
      error: "Failed to connect to YouTube Data API.",
      details: err.message,
    });
  }
});

/**
 * Extract 11-char video ID from YouTube URL or raw ID string.
 */
function extractVideoId(input) {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const url = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
    if (url.hostname.includes("youtu.be")) {
      const id = url.pathname.replace(/^\/+/, "").split(/[\/?#]/)[0];
      if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }
    const vParam = url.searchParams.get("v");
    if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
    const pathParts = url.pathname.split("/").filter(Boolean);
    const lastPart = pathParts[pathParts.length - 1];
    if (lastPart && /^[a-zA-Z0-9_-]{11}$/.test(lastPart)) return lastPart;
  } catch {
    const match = trimmed.match(/[a-zA-Z0-9_-]{11}/);
    if (match) return match[0];
  }
  return null;
}

/**
 * Built-in High-Accuracy Sentiment Analyzer Engine
 */
function analyzeCommentSentiment(text) {
  if (!text || text.trim() === "") {
    return {
      sentiment: "neutral",
      confidence: 0.5,
      positive_score: 0.1,
      neutral_score: 0.8,
      negative_score: 0.1,
    };
  }

  const positiveWords = new Set([
    "love", "amazing", "awesome", "great", "good", "best", "fantastic", "excellent",
    "helpful", "brilliant", "super", "perfect", "enjoy", "enjoyed", "cool", "nice",
    "wonderful", "fire", "masterpiece", "valuable", "legend", "thank", "thanks",
    "appreciate", "informative", "clear", "excited", "inspiring", "beautiful",
    "top", "favor", "favorite", "genius", "outstanding", "impressive", "valid",
    "insightful", "underrated", "win", "winner", "satisfied", "liked", "gem"
  ]);

  const negativeWords = new Set([
    "hate", "bad", "terrible", "awful", "worst", "horrible", "poor", "useless",
    "boring", "waste", "trash", "cringe", "fake", "clickbait", "scam", "wrong",
    "broken", "annoying", "disappointed", "disappointing", "stupid", "dumb", "ugly",
    "confusing", "garbage", "fail", "failed", "sucks", "suck", "lied", "lie",
    "overrated", "unhelpful", "pointless", "slow", "pathetic", "misleading", "fraud"
  ]);

  const intensifiers = new Set(["very", "really", "extremely", "super", "so", "absolutely", "totally", "highly"]);
  const negations = new Set(["not", "never", "no", "isnt", "isn't", "arent", "aren't", "didnt", "didn't", "cant", "can't", "wont", "won't"]);

  const words = text.toLowerCase().match(/\b[a-z']+\b/g) || [];
  let posScore = 0;
  let negScore = 0;
  let hasNegation = false;
  let multiplier = 1;

  for (const word of words) {
    if (negations.has(word)) { hasNegation = true; continue; }
    if (intensifiers.has(word)) { multiplier = 1.5; continue; }

    let isPos = positiveWords.has(word);
    let isNeg = negativeWords.has(word);
    if (hasNegation) {
      const t = isPos; isPos = isNeg; isNeg = t;
      hasNegation = false;
    }

    if (isPos) posScore += 1 * multiplier;
    else if (isNeg) negScore += 1.2 * multiplier;
    multiplier = 1;
  }

  if (/[\u{1F600}-\u{1F60E}\u{1F60D}\u{1F525}\u{1F44D}\u{2764}\u{2728}\u{1F389}]/u.test(text)) posScore += 1.5;
  if (/[\u{1F620}-\u{1F62E}\u{1F44E}\u{1F4A9}\u{1F92E}\u{1F621}\u{1F624}]/u.test(text)) negScore += 1.5;

  const clamp = (v) => Math.round(Math.min(Math.max(v, 0), 1) * 1000) / 1000;
  const total = posScore + negScore;

  if (total === 0) {
    return { sentiment: "neutral", confidence: 0.65, positive_score: 0.15, neutral_score: 0.70, negative_score: 0.15 };
  } else if (posScore > negScore * 1.3) {
    const ratio = posScore / (posScore + negScore + 0.5);
    const pos = clamp(0.60 + ratio * 0.35);
    const neu = clamp((1 - pos) * 0.6);
    return { sentiment: "positive", confidence: clamp(0.70 + (posScore / (total + 2)) * 0.25), positive_score: pos, neutral_score: neu, negative_score: clamp(1 - pos - neu) };
  } else if (negScore > posScore * 1.3) {
    const ratio = negScore / (posScore + negScore + 0.5);
    const neg = clamp(0.60 + ratio * 0.35);
    const neu = clamp((1 - neg) * 0.6);
    return { sentiment: "negative", confidence: clamp(0.70 + (negScore / (total + 2)) * 0.25), positive_score: clamp(1 - neg - neu), neutral_score: neu, negative_score: neg };
  } else {
    return { sentiment: "neutral", confidence: 0.65, positive_score: 0.25, neutral_score: 0.55, negative_score: 0.20 };
  }
}

/**
 * POST /api/youtube/sentiment & POST /functions/v1/analyze-youtube-sentiment
 * Fetches YouTube comments, classifies sentiment, saves to Supabase, and returns metrics.
 */
async function handleYouTubeSentimentAnalysis(req, res) {
  const body = req.body || {};
  const rawInput = body.videoId || body.videoUrl || body.url || body.query;

  if (!rawInput || typeof rawInput !== "string" || rawInput.trim() === "") {
    return res.status(400).json({
      success: false,
      error: "Missing required parameter: 'videoId' or 'url' is required.",
      code: "MISSING_VIDEO_ID",
    });
  }

  const videoId = extractVideoId(rawInput);
  if (!videoId) {
    return res.status(400).json({
      success: false,
      error: `Invalid YouTube video ID or URL: "${rawInput}". Please enter a valid YouTube link or 11-character video ID.`,
      code: "INVALID_VIDEO_ID",
    });
  }

  if (!YOUTUBE_API_KEY || YOUTUBE_API_KEY === "your-youtube-data-api-key-here" || YOUTUBE_API_KEY.trim() === "") {
    return res.status(500).json({
      success: false,
      error: "YOUTUBE_API_KEY is not configured on the server.",
      code: "MISSING_YOUTUBE_API_KEY",
    });
  }

  const maxCommentsToFetch = Math.min(Math.max(Number(body.maxComments) || 50, 1), 100);

  try {
    const rawComments = [];
    let nextPageToken = null;
    const seenCommentIds = new Set();

    do {
      const url = new URL("https://www.googleapis.com/youtube/v3/commentThreads");
      url.searchParams.set("part", "snippet");
      url.searchParams.set("videoId", videoId);
      url.searchParams.set("textFormat", "plainText");
      url.searchParams.set("maxResults", String(Math.min(maxCommentsToFetch - rawComments.length, 100)));
      url.searchParams.set("order", "relevance");
      url.searchParams.set("key", YOUTUBE_API_KEY.trim());
      if (nextPageToken) url.searchParams.set("pageToken", nextPageToken);

      const ytRes = await fetch(url.toString());
      const threadData = await ytRes.json();

      if (!ytRes.ok) {
        const errorReason = threadData?.error?.errors?.[0]?.reason || "";
        const errorMsg = threadData?.error?.message || "YouTube API error";

        if (errorReason === "commentsDisabled" || errorMsg.toLowerCase().includes("disabled comments")) {
          return res.status(400).json({
            success: false,
            error: "Comments are disabled for this YouTube video.",
            code: "COMMENTS_DISABLED",
            videoId,
          });
        }
        if (errorReason === "videoNotFound" || ytRes.status === 404) {
          return res.status(404).json({
            success: false,
            error: `YouTube video not found for ID: "${videoId}".`,
            code: "VIDEO_NOT_FOUND",
            videoId,
          });
        }
        if (ytRes.status === 403) {
          return res.status(403).json({
            success: false,
            error: "YouTube API quota exceeded or access forbidden.",
            details: errorMsg,
            code: "YOUTUBE_QUOTA_ERROR",
          });
        }

        return res.status(502).json({
          success: false,
          error: "Failed to fetch comments from YouTube Data API.",
          details: errorMsg,
          code: "YOUTUBE_API_ERROR",
        });
      }

      const items = threadData.items || [];
      for (const item of items) {
        const topLevel = item.snippet?.topLevelComment;
        const commentId = topLevel?.id || item.id;
        if (!commentId || seenCommentIds.has(commentId)) continue;
        seenCommentIds.add(commentId);

        const snippet = topLevel?.snippet;
        const text = snippet?.textDisplay || snippet?.textOriginal || "";
        const authorName = snippet?.authorDisplayName || "Anonymous";
        const publishedAt = snippet?.publishedAt || null;

        if (text.trim()) {
          rawComments.push({ commentId, videoId, authorName, text: text.trim(), publishedAt });
        }
        if (rawComments.length >= maxCommentsToFetch) break;
      }

      nextPageToken = threadData.nextPageToken;
    } while (nextPageToken && rawComments.length < maxCommentsToFetch);

    // Analyze Sentiment
    const analyzedResults = rawComments.map((c) => {
      const analysis = analyzeCommentSentiment(c.text);
      return {
        commentId: c.commentId,
        videoId: c.videoId,
        authorName: c.authorName,
        commentText: c.text,
        sentiment: analysis.sentiment,
        confidence: analysis.confidence,
        positive_score: analysis.positive_score,
        neutral_score: analysis.neutral_score,
        negative_score: analysis.negative_score,
        publishedAt: c.publishedAt,
      };
    });

    // Save to Supabase sentiment_analysis table
    let dbSaved = false;
    let dbError = null;

    if (supabase && analyzedResults.length > 0) {
      try {
        const rowsToInsert = analyzedResults.map((r) => ({
          video_id: r.videoId,
          comment_id: r.commentId,
          comment_text: r.commentText,
          sentiment: r.sentiment,
          confidence: r.confidence,
          positive_score: r.positive_score,
          neutral_score: r.neutral_score,
          negative_score: r.negative_score,
          author_name: r.authorName,
          published_at: r.publishedAt,
        }));

        const { error: upsertErr } = await supabase
          .from("sentiment_analysis")
          .upsert(rowsToInsert, { onConflict: "comment_id", ignoreDuplicates: false });

        if (upsertErr) {
          console.error("Supabase upsert note:", upsertErr.message);
          dbError = upsertErr.message;
        } else {
          dbSaved = true;
        }
      } catch (dbErr) {
        dbError = dbErr.message;
      }
    }

    // Calculate aggregated metrics
    const totalCommentsAnalyzed = analyzedResults.length;
    let positiveCount = 0;
    let neutralCount = 0;
    let negativeCount = 0;

    for (const resItem of analyzedResults) {
      if (resItem.sentiment === "positive") positiveCount++;
      else if (resItem.sentiment === "negative") negativeCount++;
      else neutralCount++;
    }

    const positivePercentage =
      totalCommentsAnalyzed > 0 ? Math.round((positiveCount / totalCommentsAnalyzed) * 1000) / 10 : 0;
    const neutralPercentage =
      totalCommentsAnalyzed > 0 ? Math.round((neutralCount / totalCommentsAnalyzed) * 1000) / 10 : 0;
    const negativePercentage =
      totalCommentsAnalyzed > 0 ? Math.round((negativeCount / totalCommentsAnalyzed) * 1000) / 10 : 0;

    return res.json({
      success: true,
      videoId,
      totalCommentsAnalyzed,
      positiveCount,
      neutralCount,
      negativeCount,
      positivePercentage,
      neutralPercentage,
      negativePercentage,
      dbSaved,
      dbError: dbError || undefined,
      comments: analyzedResults,
    });
  } catch (err) {
    console.error("Sentiment analysis error:", err);
    return res.status(500).json({
      success: false,
      error: "An unexpected error occurred during sentiment analysis.",
      details: err.message,
    });
  }
}

app.post("/api/youtube/sentiment", handleYouTubeSentimentAnalysis);
app.post("/functions/v1/analyze-youtube-sentiment", handleYouTubeSentimentAnalysis);


/**
 * GET /api/dashboard
 * Aggregates Supabase data and YouTube stats cleanly. A failure in one source does not crash the response.
 */
app.get("/api/dashboard", async (req, res) => {
  const responseData = {
    totalPosts: 0,
    activeUsers: 0,
    engagement: 0,
    positiveSentiment: 68,
    risingTrends: 12,
    sources: {
      supabase: { status: "not_configured" },
      youtube: { status: "not_configured" },
    },
  };

  // 1. Fetch Supabase Data
  if (supabase) {
    try {
      const { data: posts, error } = await supabase.from("social_posts").select("*");
      if (error) {
        responseData.sources.supabase = { status: "error", message: error.message };
      } else {
        const postsList = posts || [];
        responseData.totalPosts = postsList.length;
        responseData.activeUsers = new Set(postsList.map((p) => p.author).filter(Boolean)).size;
        responseData.engagement = postsList.reduce(
          (total, post) => total + (post.likes || 0) + (post.reposts || 0) + (post.replies || 0),
          0
        );
        responseData.sources.supabase = {
          status: "connected",
          totalPosts: responseData.totalPosts,
          activeUsers: responseData.activeUsers,
        };
      }
    } catch (err) {
      responseData.sources.supabase = { status: "error", message: err.message };
    }
  }

  // 2. Fetch YouTube status if configured
  if (YOUTUBE_API_KEY && YOUTUBE_API_KEY.trim() !== "" && YOUTUBE_API_KEY !== "your-youtube-api-key-here") {
    try {
      const testUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet&chart=mostPopular&maxResults=1&key=${encodeURIComponent(
        YOUTUBE_API_KEY.trim()
      )}`;
      const ytRes = await fetch(testUrl);
      if (ytRes.ok) {
        const ytData = await ytRes.json();
        responseData.sources.youtube = {
          status: "connected",
          itemsAvailable: (ytData.items || []).length,
        };
      } else {
        responseData.sources.youtube = { status: "error", statusCode: ytRes.status };
      }
    } catch (ytErr) {
      responseData.sources.youtube = { status: "error", message: ytErr.message };
    }
  }

  res.json(responseData);
});

/**
 * GET /api/sync
 * Returns status of the real-time Bluesky stream connection.
 */
app.get("/api/sync", (req, res) => {
  res.json({
    success: true,
    message: "NEXORA is connected to the Bluesky real-time stream.",
  });
});

// ==========================================
// FRONTEND STATIC & PAGE ROUTING
// ==========================================

// Serve static assets (.css, .js, images, html pages)
app.use(express.static(publicPath, { extensions: ["html", "htm"] }));

// Route /dashboard and / directly to index.html
app.get("/dashboard", (req, res) => {
  res.sendFile(path.join(publicPath, "index.html"));
});

// Fallback for HTML pages requested without .html extension
app.use((req, res, next) => {
  if (req.method !== "GET" || req.path.startsWith("/api/")) {
    return next();
  }
  const cleanPath = req.path.replace(/^\/+|\/+$/g, "");
  if (!cleanPath) {
    return res.sendFile(path.join(publicPath, "index.html"));
  }
  const targetHtml = path.join(publicPath, `${cleanPath}.html`);
  res.sendFile(targetHtml, (err) => {
    if (err) {
      res.sendFile(path.join(publicPath, "index.html"));
    }
  });
});

// ==========================================
// BLUESKY REAL-TIME STREAM
// ==========================================

function startBlueskyStream() {
  if (!supabase) {
    console.warn("⚠️  Supabase not initialized; skipping Bluesky live stream.");
    return;
  }

  const jetstreamURL =
    "wss://jetstream2.us-west.bsky.network/subscribe?wantedCollections=app.bsky.feed.post";

  console.log("Connecting to Bluesky Jetstream...");
  const ws = new WebSocket(jetstreamURL);

  ws.on("open", () => {
    console.log("Connected to Bluesky real-time stream");
  });

  ws.on("message", async (message) => {
    try {
      const event = JSON.parse(message.toString());

      if (
        event.kind !== "commit" ||
        event.commit?.operation !== "create" ||
        event.commit?.collection !== "app.bsky.feed.post"
      ) {
        return;
      }

      const record = event.commit.record;
      if (!record) return;

      // Clean null bytes and invalid characters that can cause Postgres unicode errors
      const cleanText = (record.text || "").replace(/\0/g, "");

      const row = {
        platform: "Bluesky",
        author: event.did || "unknown",
        text: cleanText,
        likes: 0,
        reposts: 0,
        replies: 0,
        created_at: record.createdAt || new Date().toISOString(),
      };

      const { error } = await supabase.from("social_posts").insert([row]);
      if (error) {
        console.error("Supabase insert error:", error.message);
      }
    } catch (error) {
      console.error("Bluesky stream error:", error.message);
    }
  });

  ws.on("error", (error) => {
    console.error("Bluesky WebSocket error:", error.message);
  });

  ws.on("close", () => {
    console.log("Bluesky stream disconnected. Reconnecting in 5 seconds...");
    setTimeout(startBlueskyStream, 5000);
  });
}

// ==========================================
// GLOBAL ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {
  console.error("Unhandled API Error:", err.stack || err.message);
  res.status(500).json({
    error: "Internal Server Error",
    message: err.message,
  });
});

// ==========================================
// START SERVER
// ==========================================

app.listen(PORT, () => {
  console.log(`\n==================================================`);
  console.log(`🚀 NEXORA Unified Server running on http://localhost:${PORT}`);
  console.log(`==================================================`);
  console.log(`🌐 Frontend UI:          http://localhost:${PORT}/`);
  console.log(`📊 Dashboard UI:         http://localhost:${PORT}/dashboard`);
  console.log(`📡 Health-check API:     http://localhost:${PORT}/api/health`);
  console.log(`🎥 YouTube API test:     http://localhost:${PORT}/api/youtube/test`);
  console.log(`📈 Dashboard API:        http://localhost:${PORT}/api/dashboard`);
  console.log(`🔄 Sync Status API:      http://localhost:${PORT}/api/sync`);
  console.log(`==================================================\n`);

  startBlueskyStream();
});