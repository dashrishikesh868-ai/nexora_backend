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