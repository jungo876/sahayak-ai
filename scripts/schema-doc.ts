/**
 * Regenerate docs/DATABASE_SCHEMA.md from the live database, so the schema reference
 * never drifts from the migrations.
 *
 *   npm run db:reset        # optional: make sure every migration is applied
 *   npm run docs:schema     # rewrite docs/DATABASE_SCHEMA.md
 *
 * Reads DATABASE_URL (from .env.local via the npm script). Read-only: it only queries
 * information_schema and the pg catalogs. Add a purpose line to TABLE_PURPOSE when you
 * create a new table; the script warns about any table without one.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

const TABLE_PURPOSE: Record<string, string> = {
  tenants: "A business (tenant). Owns every other tenant-scoped row. Holds the plan, status, trial end and public widget key.",
  profiles: "One row per auth user (mirrors auth.users via the handle_new_auth_user trigger): email and display name.",
  tenant_members: "Which users belong to which business, and their role (owner, admin, member).",
  tenant_invitations: "Pending email invitations. Only a SHA-256 hash of the token is stored.",
  platform_admins: "Users who can open /admin. Granted only from the CLI (npm run admin:grant).",
  plans: "Subscription plans: monthly price in INR and JSON `limits` (members, documents, workflows, storage_mb, leads_per_month, ai_messages_per_month, whatsapp_enabled; null means unlimited).",
  usage_counters: "Monthly usage per tenant and metric (leads, ai_messages, embedding_tokens, emails), consumed atomically by app.consume_quota.",
  leads: "CRM leads from the widget, forms, WhatsApp, CSV import or manual entry. Soft-deleted.",
  activities: "Timeline entries for a lead or customer (notes, status changes, messages received).",
  customers: "Converted leads, with GST details and lifetime value. Soft-deleted.",
  appointments: "Bookings linked to a lead, with a reminder sent 24 hours before.",
  documents: "Uploaded knowledge-base files and their processing status. Soft-deleted.",
  document_chunks: "Chunks of each document with a pgvector embedding and a full-text vector (hybrid search).",
  ai_settings: "Per-tenant assistant settings: name, instructions, retrieval tuning, widget options.",
  ai_usage: "One row per LLM or embedding call: tokens, cost, latency and success, for quotas and the ops dashboard.",
  conversations: "Chat threads from the dashboard, the website widget or WhatsApp. Shown in the shared inbox.",
  messages: "Messages in a conversation. `seq` gives a stable order; `external_id` deduplicates WhatsApp retries.",
  channel_accounts: "Connected WhatsApp numbers. Maps Meta's phone_number_id to exactly one tenant.",
  workflows: "Automation definitions: a trigger, conditions and a list of steps. Soft-deleted.",
  workflow_runs: "One execution of a workflow for a lead, with its current step (exactly-once per trigger event).",
  outbound_messages: "Every email and WhatsApp message sent, with provider id and delivery status.",
  jobs: "Postgres job queue processed by the worker (FOR UPDATE SKIP LOCKED), with retries and backoff.",
  idempotency_keys: "Stored responses for requests sent with an Idempotency-Key header (24-hour expiry). Service role only.",
  enquiries: "Sales enquiries from the public contact form, shown in the platform admin panel.",
  audit_logs: "Security and admin audit trail. IP addresses are stored only as salted hashes.",
};

type Col = { table_name: string; column_name: string; type: string; nullable: string; def: string | null };
type Fk = { table_name: string; column_name: string; ref: string; on_delete: string };
type Tbl = { table_name: string; rls: boolean; policies: number };
type Idx = { table_name: string; index_name: string; def: string };
type Fn = { name: string; security: string };

const esc = (s: string) => s.replace(/\|/g, "\\|");

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = postgres(url, { max: 1, onnotice: () => {}, ssl: process.env.DATABASE_SSL === "require" ? "require" : false });
  try {
    const tables = await sql<Tbl[]>`
      select c.relname as table_name, c.relrowsecurity as rls,
             (select count(*)::int from pg_policies p where p.schemaname = 'app' and p.tablename = c.relname) as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'app' and c.relkind = 'r' order by 1`;
    const cols = await sql<Col[]>`
      select c.table_name, c.column_name,
             case when c.data_type = 'USER-DEFINED' then c.udt_name
                  when c.data_type = 'ARRAY' then ltrim(c.udt_name, '_') || '[]'
                  else c.data_type end as type,
             c.is_nullable as nullable, c.column_default as def
      from information_schema.columns c
      join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
      where c.table_schema = 'app' order by c.table_name, c.ordinal_position`;
    const fks = await sql<Fk[]>`
      select tc.table_name, kcu.column_name, ccu.table_schema || '.' || ccu.table_name as ref, rc.delete_rule as on_delete
      from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
      join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name
      join information_schema.referential_constraints rc on rc.constraint_name = tc.constraint_name
      where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'app' order by 1, 2`;
    const idx = await sql<Idx[]>`
      select tablename as table_name, indexname as index_name, regexp_replace(indexdef, '^.* USING ', '') as def
      from pg_indexes where schemaname = 'app' and indexname not like '%_pkey' order by 1, 2`;
    const fns = await sql<Fn[]>`
      select p.proname as name, case when p.prosecdef then 'SECURITY DEFINER' else 'invoker' end as security
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' order by 1`;

    const missing = tables.map((t) => t.table_name).filter((t) => !TABLE_PURPOSE[t]);
    if (missing.length) console.warn(`No purpose line for: ${missing.join(", ")} (add them to TABLE_PURPOSE in scripts/schema-doc.ts)`);

    const out: string[] = [];
    out.push("# Database schema reference");
    out.push("");
    out.push("<!-- Generated by `npm run docs:schema` (scripts/schema-doc.ts). Do not edit by hand: change a migration, then regenerate. -->");
    out.push("");
    out.push("Every application table lives in the `app` schema of Postgres 17 (Supabase). This file lists each table's");
    out.push("columns, foreign keys, indexes and Row Level Security status, read from a database with all migrations applied.");
    out.push("For *why* it is designed this way (tenancy, indexing choices, concurrency, retention), see");
    out.push("[DATABASE_DESIGN.md](DATABASE_DESIGN.md).");
    out.push("");
    out.push("## Conventions");
    out.push("");
    out.push("- **Tenancy:** every tenant-scoped table has a `tenant_id`. Row Level Security is enabled on every table, and");
    out.push("  policies limit rows to the businesses the signed-in user belongs to. A table with RLS on and no policies");
    out.push("  (for example `idempotency_keys`) can be reached only by the service role.");
    out.push("- **Soft deletion:** tables with `deleted_at` are soft-deleted; only owners and admins can delete or restore.");
    out.push("- **Timestamps:** `timestamptz`, set by the database (`now()`), with `updated_at` maintained by a trigger.");
    out.push("- **Migrations:** `supabase/migrations/*.sql`, applied in filename order (`npm run db:reset` locally,");
    out.push("  `npm run db:migrate` elsewhere). Never edit an applied migration; add a new one.");
    out.push("");
    out.push("## Tables");
    out.push("");
    out.push("| Table | RLS | Policies | Purpose |");
    out.push("|---|---|---|---|");
    for (const t of tables) {
      out.push(`| [\`${t.table_name}\`](#${t.table_name}) | ${t.rls ? "on" : "**off**"} | ${t.policies} | ${esc(TABLE_PURPOSE[t.table_name] ?? "")} |`);
    }
    out.push("");

    for (const t of tables) {
      out.push(`### ${t.table_name}`);
      out.push("");
      if (TABLE_PURPOSE[t.table_name]) {
        out.push(TABLE_PURPOSE[t.table_name]);
        out.push("");
      }
      out.push("| Column | Type | Null | Default |");
      out.push("|---|---|---|---|");
      for (const c of cols.filter((c) => c.table_name === t.table_name)) {
        const def = c.def ? `\`${esc(c.def.length > 60 ? `${c.def.slice(0, 57)}...` : c.def)}\`` : "";
        out.push(`| \`${c.column_name}\` | ${esc(c.type)} | ${c.nullable === "YES" ? "yes" : ""} | ${def} |`);
      }
      out.push("");
      const tf = fks.filter((f) => f.table_name === t.table_name);
      if (tf.length) {
        out.push("**Foreign keys:** " + tf.map((f) => `\`${f.column_name}\` → \`${f.ref}\` (on delete ${f.on_delete.toLowerCase()})`).join("; ") + ".");
        out.push("");
      }
      const ti = idx.filter((i) => i.table_name === t.table_name);
      if (ti.length) {
        out.push("**Indexes:**");
        out.push("");
        for (const i of ti) out.push(`- \`${i.index_name}\`: \`${esc(i.def)}\``);
        out.push("");
      }
    }

    out.push("## Database functions");
    out.push("");
    out.push("`SECURITY DEFINER` functions run with the owner's rights and are the only way to perform certain");
    out.push("privileged operations (creating a business, accepting an invitation, consuming quota). Each one checks");
    out.push("the caller itself; read the function in the migrations before changing it.");
    out.push("");
    out.push("| Function | Runs as |");
    out.push("|---|---|");
    for (const f of fns) out.push(`| \`app.${f.name}\` | ${f.security} |`);
    out.push("");

    const target = path.resolve("docs/DATABASE_SCHEMA.md");
    await writeFile(target, out.join("\n"), "utf8");
    console.log(`Wrote ${target}: ${tables.length} tables, ${cols.length} columns, ${idx.length} indexes, ${fns.length} functions.`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
