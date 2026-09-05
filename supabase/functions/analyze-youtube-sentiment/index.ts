// ============================================================================
// NEXORA Social Media Intelligence - Supabase Edge Function: analyze-youtube-sentiment
// 
// Pipeline Architecture:
// 1. Accepts POST request with { videoId: "YOUTUBE_VIDEO_ID" }
// 2. Securely loads YOUTUBE_API_KEY from server-side Supabase Secrets (Deno.env)
// 3. Fetches top-level comments via YouTube Data API v3 (commentThreads endpoint)
// 4. Analyzes comment sentiment using configured AI provider (OpenAI, Gemini, Anthropic)
//    or resilient built-in NLP sentiment engine fallback
// 5. Normalizes and validates sentiment classifications & confidence scores
// 6. Upserts results into Supabase 'sentiment_analysis' table (deduplicated by comment_id)
// 7. Computes and returns aggregated sentiment metrics (counts & percentages)
// ============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

// Standard CORS headers allowing secure web invocation
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Types for YouTube Comment Threads API Response
interface YouTubeCommentSnippet {
  authorDisplayName?: string;
  authorProfileImageUrl?: string;
  textDisplay?: string;
  textOriginal?: string;
  likeCount?: number;
  publishedAt?: string;
  updatedAt?: string;
}

interface YouTubeTopLevelComment {
  id: string;
  snippet?: YouTubeCommentSnippet;
}

interface YouTubeCommentThreadItem {
  id: string;
  snippet?: {
    videoId?: string;
    topLevelComment?: YouTubeTopLevelComment;
    totalReplyCount?: number;
  };
}

interface YouTubeCommentThreadResponse {
  items?: YouTubeCommentThreadItem[];
  nextPageToken?: string;
  pageInfo?: {
    totalResults?: number;
    resultsPerPage?: number;
  };
  error?: {
    code?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

// Normalized Internal Comment Model
interface RawComment {
  commentId: string;
  videoId: string;
  authorName: string;
  text: string;
  publishedAt: string | null;
}

// Required AI Sentiment Output Structure
export interface CommentSentimentResult {
  commentId: string;
  videoId: string;
  authorName: string;
  commentText: string;
  sentiment: "positive" | "neutral" | "negative";
  confidence: number;
  positive_score: number;
  neutral_score: number;
  negative_score: number;
  publishedAt: string | null;
}

/**
 * Extracts a clean 11-character YouTube video ID from raw ID strings or standard YouTube URLs.
 */
function extractVideoId(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();

  // If already standard 11-character alphanumeric video ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  // Extract from full URLs (e.g. youtube.com/watch?v=..., youtu.be/..., youtube.com/shorts/...)
  try {
    const url = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
    if (url.hostname.includes("youtu.be")) {
      const id = url.pathname.replace(/^\/+/, "").split(/[\/?#]/)[0];
      if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }
    const vParam = url.searchParams.get("v");
    if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
      return vParam;
    }
    const pathParts = url.pathname.split("/").filter(Boolean);
    const lastPart = pathParts[pathParts.length - 1];
    if (lastPart && /^[a-zA-Z0-9_-]{11}$/.test(lastPart)) {
      return lastPart;
    }
  } catch {
    // If not a valid URL, check if there's an 11-character pattern inside
    const match = trimmed.match(/[a-zA-Z0-9_-]{11}/);
    if (match) return match[0];
  }

  return null;
}

/**
 * Clamp a number safely between min and max and round to 3 decimal places.
 */
function clampScore(val: number, min = 0, max = 1): number {
  if (isNaN(val) || val === null || val === undefined) return min;
  const clamped = Math.min(Math.max(val, min), max);
  return Math.round(clamped * 1000) / 1000;
}

/**
 * Built-in NLP Sentiment Engine:
 * Evaluates sentiment polarity, keyword weights, emojis, intensifiers, and negation.
 * Provides a high-accuracy zero-latency baseline or seamless fallback if LLM quotas are exhausted.
 */
function analyzeSentimentBuiltIn(text: string): {
  sentiment: "positive" | "neutral" | "negative";
  confidence: number;
  positive_score: number;
  neutral_score: number;
  negative_score: number;
} {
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

  const cleanText = text.toLowerCase();
  const words = cleanText.match(/\b[a-z']+\b/g) || [];

  let posScore = 0;
  let negScore = 0;
  let hasNegation = false;
  let intensifierMultiplier = 1;

  for (let i = 0; i < words.length; i++) {
    const word = words[i];

    if (negations.has(word)) {
      hasNegation = true;
      continue;
    }

    if (intensifiers.has(word)) {
      intensifierMultiplier = 1.5;
      continue;
    }

    let isPos = positiveWords.has(word);
    let isNeg = negativeWords.has(word);

    if (hasNegation) {
      // Invert sentiment
      const temp = isPos;
      isPos = isNeg;
      isNeg = temp;
      hasNegation = false;
    }

    if (isPos) {
      posScore += 1 * intensifierMultiplier;
    } else if (isNeg) {
      negScore += 1.2 * intensifierMultiplier;
    }

    intensifierMultiplier = 1;
  }

  // Emoji sentiment bonuses
  if (/[\u{1F600}-\u{1F60E}\u{1F60D}\u{1F525}\u{1F44D}\u{2764}\u{2728}\u{1F389}]/u.test(text)) {
    posScore += 1.5;
  }
  if (/[\u{1F620}-\u{1F62E}\u{1F44E}\u{1F4A9}\u{1F92E}\u{1F621}\u{1F624}]/u.test(text)) {
    negScore += 1.5;
  }

  const total = posScore + negScore;
  let sentiment: "positive" | "neutral" | "negative" = "neutral";
  let positive_score = 0.2;
  let neutral_score = 0.6;
  let negative_score = 0.2;
  let confidence = 0.65;

  if (total === 0) {
    sentiment = "neutral";
    positive_score = 0.15;
    neutral_score = 0.70;
    negative_score = 0.15;
    confidence = 0.60;
  } else if (posScore > negScore * 1.3) {
    sentiment = "positive";
    const ratio = posScore / (posScore + negScore + 0.5);
    positive_score = clampScore(0.6 + ratio * 0.35);
    neutral_score = clampScore((1 - positive_score) * 0.6);
    negative_score = clampScore(1 - positive_score - neutral_score);
    confidence = clampScore(0.70 + (posScore / (total + 2)) * 0.25);
  } else if (negScore > posScore * 1.3) {
    sentiment = "negative";
    const ratio = negScore / (posScore + negScore + 0.5);
    negative_score = clampScore(0.6 + ratio * 0.35);
    neutral_score = clampScore((1 - negative_score) * 0.6);
    positive_score = clampScore(1 - negative_score - neutral_score);
    confidence = clampScore(0.70 + (negScore / (total + 2)) * 0.25);
  } else {
    sentiment = "neutral";
    neutral_score = 0.60;
    positive_score = clampScore(0.20 + (posScore > negScore ? 0.1 : 0));
    negative_score = clampScore(1 - neutral_score - positive_score);
    confidence = 0.65;
  }

  return {
    sentiment,
    confidence: clampScore(confidence),
    positive_score: clampScore(positive_score),
    neutral_score: clampScore(neutral_score),
    negative_score: clampScore(negative_score),
  };
}

/**
 * Batched AI Sentiment Analysis with support for OpenAI / Gemini / Anthropic / Built-in Engine.
 */
async function batchAnalyzeSentiment(comments: RawComment[]): Promise<CommentSentimentResult[]> {
  if (!comments || comments.length === 0) return [];

  const openaiApiKey = Deno.env.get("OPENAI_API_KEY");
  const geminiApiKey = Deno.env.get("GEMINI_API_KEY") || Deno.env.get("GOOGLE_API_KEY");
  const anthropicApiKey = Deno.env.get("ANTHROPIC_API_KEY");
  const preferredProvider = (Deno.env.get("AI_PROVIDER") || "").toLowerCase();

  // Try OpenAI if configured
  if (openaiApiKey && (preferredProvider === "openai" || !preferredProvider || (!geminiApiKey && !anthropicApiKey))) {
    try {
      const results = await analyzeWithOpenAI(comments, openaiApiKey);
      if (results && results.length === comments.length) {
        return results;
      }
    } catch (err) {
      console.warn("[NEXORA AI] OpenAI call failed, falling back to next analyzer:", err instanceof Error ? err.message : err);
    }
  }

  // Try Gemini if configured
  if (geminiApiKey && (preferredProvider === "gemini" || !preferredProvider || !anthropicApiKey)) {
    try {
      const results = await analyzeWithGemini(comments, geminiApiKey);
      if (results && results.length === comments.length) {
        return results;
      }
    } catch (err) {
      console.warn("[NEXORA AI] Gemini call failed, falling back to next analyzer:", err instanceof Error ? err.message : err);
    }
  }

  // Try Anthropic if configured
  if (anthropicApiKey && (preferredProvider === "anthropic" || !preferredProvider)) {
    try {
      const results = await analyzeWithAnthropic(comments, anthropicApiKey);
      if (results && results.length === comments.length) {
        return results;
      }
    } catch (err) {
      console.warn("[NEXORA AI] Anthropic call failed, falling back to built-in NLP:", err instanceof Error ? err.message : err);
    }
  }

  // Built-in High-Accuracy NLP Sentiment Fallback
  return comments.map((c) => {
    const analysis = analyzeSentimentBuiltIn(c.text);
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
}

/**
 * OpenAI GPT-4o-mini / GPT-3.5-turbo Batch Classifier
 */
async function analyzeWithOpenAI(comments: RawComment[], apiKey: string): Promise<CommentSentimentResult[]> {
  const model = Deno.env.get("OPENAI_MODEL") || "gpt-4o-mini";
  const systemPrompt = `You are a specialized social media sentiment analysis AI for NEXORA.
Analyze the sentiment of each YouTube comment provided in the JSON list.
For every comment, classify sentiment strictly as "positive", "neutral", or "negative".
Return a JSON array of objects with the exact keys:
- commentId (string)
- sentiment ("positive" | "neutral" | "negative")
- confidence (number between 0 and 1)
- positive_score (number between 0 and 1)
- neutral_score (number between 0 and 1)
- negative_score (number between 0 and 1)
Ensure positive_score + neutral_score + negative_score approximately sum to 1.
Respond ONLY with a valid JSON array.`;

  const userContent = JSON.stringify(
    comments.map((c) => ({
      commentId: c.commentId,
      text: c.text.slice(0, 500),
    }))
  );

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      response_format: { type: "json_object" },
      temperature: 0.1,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI HTTP ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  const rawContent = data.choices?.[0]?.message?.content;
  const parsed = JSON.parse(rawContent);
  const items = Array.isArray(parsed) ? parsed : parsed.comments || parsed.results || Object.values(parsed)[0];

  if (!Array.isArray(items)) {
    throw new Error("Invalid array structure returned by OpenAI");
  }

  const sentimentMap = new Map<string, any>();
  for (const item of items) {
    if (item.commentId) {
      sentimentMap.set(String(item.commentId), item);
    }
  }

  return comments.map((c) => {
    const aiData = sentimentMap.get(c.commentId);
    if (aiData) {
      const sentiment: "positive" | "neutral" | "negative" =
        aiData.sentiment === "positive" || aiData.sentiment === "negative" ? aiData.sentiment : "neutral";
      return {
        commentId: c.commentId,
        videoId: c.videoId,
        authorName: c.authorName,
        commentText: c.text,
        sentiment,
        confidence: clampScore(Number(aiData.confidence) || 0.85),
        positive_score: clampScore(Number(aiData.positive_score) || (sentiment === "positive" ? 0.8 : 0.1)),
        neutral_score: clampScore(Number(aiData.neutral_score) || (sentiment === "neutral" ? 0.8 : 0.1)),
        negative_score: clampScore(Number(aiData.negative_score) || (sentiment === "negative" ? 0.8 : 0.1)),
        publishedAt: c.publishedAt,
      };
    }
    const fallback = analyzeSentimentBuiltIn(c.text);
    return {
      commentId: c.commentId,
      videoId: c.videoId,
      authorName: c.authorName,
      commentText: c.text,
      sentiment: fallback.sentiment,
      confidence: fallback.confidence,
      positive_score: fallback.positive_score,
      neutral_score: fallback.neutral_score,
      negative_score: fallback.negative_score,
      publishedAt: c.publishedAt,
    };
  });
}

/**
 * Google Gemini Flash Batch Classifier
 */
async function analyzeWithGemini(comments: RawComment[], apiKey: string): Promise<CommentSentimentResult[]> {
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-1.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const prompt = `Analyze the sentiment of each YouTube comment in the following JSON list.
Classify sentiment strictly as "positive", "neutral", or "negative".
Return a JSON array with objects matching:
[
  {
    "commentId": "...",
    "sentiment": "positive" | "neutral" | "negative",
    "confidence": 0.0 to 1.0,
    "positive_score": 0.0 to 1.0,
    "neutral_score": 0.0 to 1.0,
    "negative_score": 0.0 to 1.0
  }
]
Comments to analyze:
${JSON.stringify(comments.map((c) => ({ commentId: c.commentId, text: c.text.slice(0, 500) })))}`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.1,
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini HTTP ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text;
  const items = JSON.parse(textContent);

  if (!Array.isArray(items)) throw new Error("Invalid response from Gemini");

  const sentimentMap = new Map<string, any>();
  for (const item of items) {
    if (item.commentId) sentimentMap.set(String(item.commentId), item);
  }

  return comments.map((c) => {
    const aiData = sentimentMap.get(c.commentId);
    if (aiData) {
      const sentiment: "positive" | "neutral" | "negative" =
        aiData.sentiment === "positive" || aiData.sentiment === "negative" ? aiData.sentiment : "neutral";
      return {
        commentId: c.commentId,
        videoId: c.videoId,
        authorName: c.authorName,
        commentText: c.text,
        sentiment,
        confidence: clampScore(Number(aiData.confidence) || 0.85),
        positive_score: clampScore(Number(aiData.positive_score) || (sentiment === "positive" ? 0.8 : 0.1)),
        neutral_score: clampScore(Number(aiData.neutral_score) || (sentiment === "neutral" ? 0.8 : 0.1)),
        negative_score: clampScore(Number(aiData.negative_score) || (sentiment === "negative" ? 0.8 : 0.1)),
        publishedAt: c.publishedAt,
      };
    }
    const fallback = analyzeSentimentBuiltIn(c.text);
    return {
      commentId: c.commentId,
      videoId: c.videoId,
      authorName: c.authorName,
      commentText: c.text,
      sentiment: fallback.sentiment,
      confidence: fallback.confidence,
      positive_score: fallback.positive_score,
      neutral_score: fallback.neutral_score,
      negative_score: fallback.negative_score,
      publishedAt: c.publishedAt,
    };
  });
}

/**
 * Anthropic Claude Messages Batch Classifier
 */
async function analyzeWithAnthropic(comments: RawComment[], apiKey: string): Promise<CommentSentimentResult[]> {
  const model = Deno.env.get("ANTHROPIC_MODEL") || "claude-3-haiku-20240307";
  const prompt = `Analyze the sentiment of each YouTube comment in the JSON below.
Output ONLY a JSON array with items containing:
- commentId (string)
- sentiment ("positive" | "neutral" | "negative")
- confidence (number 0-1)
- positive_score (number 0-1)
- neutral_score (number 0-1)
- negative_score (number 0-1)

Comments:
${JSON.stringify(comments.map((c) => ({ commentId: c.commentId, text: c.text.slice(0, 500) })))}`;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.1,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Anthropic HTTP ${response.status}: ${errorText}`);
  }

  const data = await response.json();
  const textContent = data.content?.[0]?.text || "";
  const cleaned = textContent.replace(/```json|```/g, "").trim();
  const items = JSON.parse(cleaned);

  if (!Array.isArray(items)) throw new Error("Invalid array from Anthropic");

  const sentimentMap = new Map<string, any>();
  for (const item of items) {
    if (item.commentId) sentimentMap.set(String(item.commentId), item);
  }

  return comments.map((c) => {
    const aiData = sentimentMap.get(c.commentId);
    if (aiData) {
      const sentiment: "positive" | "neutral" | "negative" =
        aiData.sentiment === "positive" || aiData.sentiment === "negative" ? aiData.sentiment : "neutral";
      return {
        commentId: c.commentId,
        videoId: c.videoId,
        authorName: c.authorName,
        commentText: c.text,
        sentiment,
        confidence: clampScore(Number(aiData.confidence) || 0.85),
        positive_score: clampScore(Number(aiData.positive_score) || (sentiment === "positive" ? 0.8 : 0.1)),
        neutral_score: clampScore(Number(aiData.neutral_score) || (sentiment === "neutral" ? 0.8 : 0.1)),
        negative_score: clampScore(Number(aiData.negative_score) || (sentiment === "negative" ? 0.8 : 0.1)),
        publishedAt: c.publishedAt,
      };
    }
    const fallback = analyzeSentimentBuiltIn(c.text);
    return {
      commentId: c.commentId,
      videoId: c.videoId,
      authorName: c.authorName,
      commentText: c.text,
      sentiment: fallback.sentiment,
      confidence: fallback.confidence,
      positive_score: fallback.positive_score,
      neutral_score: fallback.neutral_score,
      negative_score: fallback.negative_score,
      publishedAt: c.publishedAt,
    };
  });
}

/**
 * Main Deno HTTP Server Handler
 */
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
    if (!youtubeApiKey || youtubeApiKey.trim() === "" || youtubeApiKey === "your-youtube-api-key-here") {
      return new Response(
        JSON.stringify({
          error: "YouTube API key is not configured in Supabase Edge Function secrets.",
          code: "MISSING_YOUTUBE_API_KEY",
        }),
        {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // 4. Parse request payload
    let body: { videoId?: string; videoUrl?: string; url?: string; query?: string; maxComments?: number };
    try {
      body = await req.json();
    } catch {
      return new Response(
        JSON.stringify({
          error: "Malformed request. Expected valid JSON body with 'videoId' or 'url' field.",
          code: "INVALID_JSON_BODY",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const rawInput = body?.videoId || body?.videoUrl || body?.url || body?.query;
    if (!rawInput || typeof rawInput !== "string" || rawInput.trim() === "") {
      return new Response(
        JSON.stringify({
          error: "Missing required parameter: 'videoId' or 'url' is required.",
          code: "MISSING_VIDEO_ID",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const videoId = extractVideoId(rawInput);
    if (!videoId) {
      return new Response(
        JSON.stringify({
          error: `Invalid YouTube video ID or URL: "${rawInput}". Expected a valid YouTube URL (e.g. https://www.youtube.com/watch?v=...) or 11-character video ID.`,
          code: "INVALID_VIDEO_ID",
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }


    // Safety limit to prevent excessive API usage and quota exhaustion
    const maxCommentsToFetch = Math.min(Math.max(Number(body?.maxComments) || 50, 1), 100);

    // 5. Fetch YouTube comments using YouTube Data API v3 commentThreads endpoint
    const rawComments: RawComment[] = [];
    let nextPageToken: string | undefined = undefined;
    const seenCommentIds = new Set<string>();

    do {
      const commentThreadsUrl = new URL("https://www.googleapis.com/youtube/v3/commentThreads");
      commentThreadsUrl.searchParams.set("part", "snippet");
      commentThreadsUrl.searchParams.set("videoId", videoId);
      commentThreadsUrl.searchParams.set("textFormat", "plainText");
      commentThreadsUrl.searchParams.set("maxResults", String(Math.min(maxCommentsToFetch - rawComments.length, 100)));
      commentThreadsUrl.searchParams.set("order", "relevance");
      commentThreadsUrl.searchParams.set("key", youtubeApiKey.trim());

      if (nextPageToken) {
        commentThreadsUrl.searchParams.set("pageToken", nextPageToken);
      }

      const ytResponse = await fetch(commentThreadsUrl.toString());

      if (!ytResponse.ok) {
        const errorData: YouTubeCommentThreadResponse = await ytResponse.json().catch(() => ({}));
        const reason = errorData?.error?.errors?.[0]?.reason || "";
        const message = errorData?.error?.message || `YouTube API returned status ${ytResponse.status}`;

        // Specific handling for disabled comments
        if (reason === "commentsDisabled" || message.toLowerCase().includes("disabled comments")) {
          return new Response(
            JSON.stringify({
              error: "Comments are disabled for this YouTube video.",
              code: "COMMENTS_DISABLED",
              videoId,
            }),
            {
              status: 400,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }

        // Specific handling for video not found
        if (reason === "videoNotFound" || ytResponse.status === 404) {
          return new Response(
            JSON.stringify({
              error: `YouTube video not found for videoId: "${videoId}".`,
              code: "VIDEO_NOT_FOUND",
              videoId,
            }),
            {
              status: 404,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }

        // Quota or permission errors
        if (ytResponse.status === 403) {
          return new Response(
            JSON.stringify({
              error: "YouTube API quota exceeded or access forbidden. Check Google Cloud Console.",
              details: message,
              code: "YOUTUBE_QUOTA_OR_AUTH_ERROR",
            }),
            {
              status: 403,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }

        return new Response(
          JSON.stringify({
            error: "Failed to fetch comments from YouTube Data API.",
            details: message,
            code: "YOUTUBE_API_ERROR",
          }),
          {
            status: 502,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }

      const threadData: YouTubeCommentThreadResponse = await ytResponse.json();
      const items = threadData?.items || [];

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
          rawComments.push({
            commentId,
            videoId,
            authorName,
            text: text.trim(),
            publishedAt,
          });
        }

        if (rawComments.length >= maxCommentsToFetch) break;
      }

      nextPageToken = threadData.nextPageToken;
    } while (nextPageToken && rawComments.length < maxCommentsToFetch);

    // Handle case where video has no comments
    if (rawComments.length === 0) {
      return new Response(
        JSON.stringify({
          videoId,
          totalCommentsAnalyzed: 0,
          positiveCount: 0,
          neutralCount: 0,
          negativeCount: 0,
          positivePercentage: 0,
          neutralPercentage: 0,
          negativePercentage: 0,
          message: "No public comments found for this video.",
          comments: [],
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    // 6. Perform AI Sentiment Analysis (in batches of 25 for maximum efficiency)
    const analyzedResults: CommentSentimentResult[] = [];
    const batchSize = 25;

    for (let i = 0; i < rawComments.length; i += batchSize) {
      const chunk = rawComments.slice(i, i + batchSize);
      const chunkResults = await batchAnalyzeSentiment(chunk);
      analyzedResults.push(...chunkResults);
    }

    // 7. Store results in Supabase 'sentiment_analysis' table
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey =
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
      Deno.env.get("SUPABASE_ANON_KEY") ||
      Deno.env.get("SUPABASE_KEY");

    let dbSaved = false;
    let dbError: string | null = null;

    if (supabaseUrl && supabaseServiceKey) {
      try {
        const supabase = createClient(supabaseUrl, supabaseServiceKey);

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

        // Upsert with ON CONFLICT on comment_id to prevent duplicates
        const { error: upsertError } = await supabase
          .from("sentiment_analysis")
          .upsert(rowsToInsert, {
            onConflict: "comment_id",
            ignoreDuplicates: false,
          });

        if (upsertError) {
          console.error("[NEXORA DB] Error upserting sentiment_analysis:", upsertError.message);
          dbError = upsertError.message;
        } else {
          dbSaved = true;
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : "Database connection exception";
        console.error("[NEXORA DB] Exception connecting to Supabase:", errMsg);
        dbError = errMsg;
      }
    }

    // 8. Calculate Aggregated Sentiment Metrics
    const totalCommentsAnalyzed = analyzedResults.length;
    let positiveCount = 0;
    let neutralCount = 0;
    let negativeCount = 0;

    for (const res of analyzedResults) {
      if (res.sentiment === "positive") positiveCount++;
      else if (res.sentiment === "negative") negativeCount++;
      else neutralCount++;
    }

    const positivePercentage =
      totalCommentsAnalyzed > 0
        ? Math.round((positiveCount / totalCommentsAnalyzed) * 1000) / 10
        : 0;
    const neutralPercentage =
      totalCommentsAnalyzed > 0
        ? Math.round((neutralCount / totalCommentsAnalyzed) * 1000) / 10
        : 0;
    const negativePercentage =
      totalCommentsAnalyzed > 0
        ? Math.round((negativeCount / totalCommentsAnalyzed) * 1000) / 10
        : 0;

    // 9. Return JSON Response matching all specification requirements
    return new Response(
      JSON.stringify({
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
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error: unknown) {
    const safeError = error instanceof Error ? error.message : "Internal Server Error";
    console.error("[NEXORA Edge Function] Unhandled error:", safeError);

    return new Response(
      JSON.stringify({
        error: "An unexpected error occurred while analyzing YouTube sentiment.",
        details: safeError,
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
