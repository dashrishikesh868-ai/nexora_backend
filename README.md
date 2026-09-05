# NEXORA Backend API & Data Pipeline

Scalable backend service for NEXORA Social Media Intelligence. Integrates Express.js, Supabase PostgreSQL, YouTube Data API v3, and real-time social intelligence feeds.

## 🚀 Features

- **Supabase PostgreSQL Database**: Stores `social_accounts` and `social_posts` with deduplication and indexing.
- **RESTful Endpoints**:
  - `GET /api/health` - Check backend, database, and API status.
  - `GET /api/dashboard` - Retrieve aggregated analytics, active metrics, platform breakdown, and recent posts.
  - `GET /api/youtube/test` - Query and verify live YouTube Data API integration.
  - `GET /api/sync` - Sync and ingest fresh data into Supabase PostgreSQL.
- **Automated Database Migration**: One-command schema creation (`npm run migrate`).
- **Unified Hosting**: Can serve static frontend assets when configured alongside frontend builds.

---

## 🛠️ Setup Instructions

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Edit `.env` and fill in your credentials:
```env
# Supabase Project Configuration
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_KEY=your-supabase-service-role-or-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key

# Supabase PostgreSQL Direct Connection URI
DATABASE_URL=postgresql://postgres:[YOUR-DB-PASSWORD]@db.[YOUR-PROJECT-REF].supabase.co:5432/postgres

# YouTube Data API Key
YOUTUBE_API_KEY=your-youtube-data-api-key-here

# Server Port
PORT=3000
```

### 3. Run Database Migrations
Create and verify database tables, constraints, and indexes:
```bash
npm run migrate
```

### 4. Start the Backend
```bash
# Production mode
npm start

# Development mode (with nodemon)
npm run dev
```

---

## 📡 API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Service health status and timestamp |
| `GET` | `/api/dashboard` | Dashboard metrics, charts, and posts |
| `GET` | `/api/youtube/test` | Live YouTube Data API test search |
| `GET` | `/api/sync` | Ingest and upsert posts into Supabase |
