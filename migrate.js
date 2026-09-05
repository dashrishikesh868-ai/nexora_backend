const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

async function runMigration() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error("\n❌ Error: DATABASE_URL is not set in backend/.env");
    console.log("\nPlease add your database connection string to Prototype-main/backend/.env:");
    console.log('DATABASE_URL=postgresql://postgres:[PASSWORD]@[HOST]:[PORT]/postgres\n');
    process.exit(1);
  }

  let pg;
  try {
    pg = require("pg");
  } catch {
    console.log("Installing 'pg' package...");
    const { execSync } = require("child_process");
    execSync("npm install pg --save-dev", { cwd: __dirname, stdio: "inherit" });
    pg = require("pg");
  }

  const { Client } = pg;
  const client = new Client({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false },
  });

  try {
    console.log("Connecting to Supabase PostgreSQL database...");
    await client.connect();
    console.log("Connected successfully.");

    const localSchema = path.join(__dirname, "schema.sql");
    const parentSchema = path.join(__dirname, "../../supabase/schema.sql");
    const schemaPath = fs.existsSync(localSchema) ? localSchema : parentSchema;
    const sql = fs.readFileSync(schemaPath, "utf8");

    console.log(`Executing schema migration from ${path.basename(schemaPath)}...`);
    await client.query(sql);
    console.log("\n✅ Database migration completed successfully!");
    console.log("All tables (social_accounts, social_posts), columns (posted_at), indexes, and constraints are now active.\n");
  } catch (err) {
    console.error("\n❌ Migration failed:", err.message);
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
}

runMigration();
