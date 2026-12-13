# Backup and disaster recovery

## What holds state

| Component | State | Backup approach | Criticality |
|---|---|---|---|
| Postgres (`app`, `auth`, `storage` schemas) | All business data, users, the queue, audit logs | Supabase daily backups (Pro); **PITR add-on recommended**; plus our own nightly `pg_dump` | Critical |
| Object storage (`documents` bucket) | Original uploaded files | Nightly sync to a second provider or bucket (S3-compatible API) | High. Embeddings can be rebuilt from originals. |
| Redis | Rate-limit counters only | **None needed** (ephemeral; AOF on for restart smoothness) | Low |
| Secrets | Env values | Secret manager (AWS/GCP/Doppler/1Password), access-controlled | Critical |
| Code and images | Git and the container registry | GitHub plus immutable image tags | Medium |

## Targets (recommended starting point)
- **RPO** (maximum data loss): 24 hours with daily backups; **under 5 minutes** with PITR.
- **RTO** (time to restore service): 2 hours for a full region rebuild; 15 minutes for an
  application-only failure.

## Nightly logical backup (in addition to Supabase)
```bash
# Run from a trusted host or a CI scheduled job; store dumps encrypted, off-site, 30-day retention.
pg_dump "$DATABASE_URL_DIRECT" --format=custom --no-owner --no-privileges \
  --schema=app --schema=auth --schema=storage --file "backup-$(date +%F).dump"
age -r "$BACKUP_PUBLIC_KEY" -o "backup-$(date +%F).dump.age" "backup-$(date +%F).dump"
aws s3 cp "backup-$(date +%F).dump.age" "s3://your-backups/db/" --storage-class STANDARD_IA
```
Use the **direct** connection (port 5432), not a transaction pooler, for `pg_dump`.

Storage sync (Supabase Storage supports the S3 protocol):
```bash
aws s3 sync s3://documents s3://your-backups/documents --endpoint-url "https://<ref>.supabase.co/storage/v1/s3"
```

## Restore procedures

### A. Accidental deletion of a tenant's records
1. Soft-deleted rows (leads, customers, documents, workflows) can be restored directly:
   `update app.leads set deleted_at = null where tenant_id = '...' and id = '...';`
2. For hard-deleted or corrupted data, restore the latest backup into a **scratch** database,
   then copy out only that tenant's rows:
   `\copy (select * from app.leads where tenant_id='...') to 'leads.csv' csv header`. Import
   them into production inside a transaction.
3. If documents are restored without chunks, use the dashboard's **Reprocess** action, or
   enqueue `document.ingest` jobs.

### B. Full database loss or corruption
1. Put the app in maintenance mode: scale `web` to 0, or return 503 at the proxy. Stop the
   workers.
2. Restore with Supabase PITR to the moment before the incident, or create a new project and
   `pg_restore --no-owner -d "$NEW_DIRECT_URL" backup.dump`.
3. Run `npm run db:migrate` to bring the schema to the current version (it is idempotent).
4. Point `DATABASE_URL` at the restored database. Start the workers, then web. Check
   `/api/v1/health/ready`.
5. Jobs in the restored queue will resume. Outbound messages that were `sending` when the
   backup was taken may be sent again: providers with idempotency keys (Resend) dedupe these;
   SMTP may not.

### C. Region outage
Restore the latest backup into a project in another region (for example Singapore), deploy the
app there with the same image, then update DNS. Document embeddings are in the database and
restore with it.

### D. Redis loss
No data loss. Rate limits reset. The app falls back to per-instance memory limits while Redis
is unreachable, which shows up as `rate_limit_store_errors_total`.

### E. Leaked secret
Rotate it in the provider console, update the secret manager, then redeploy:
- `SUPABASE_SERVICE_ROLE_KEY`: rotate the JWT secret or signing keys in Supabase. This signs
  everyone out.
- `WIDGET_TOKEN_SECRET`: rotating it invalidates open widget sessions, which simply reload.
- A tenant's widget key: **Settings → Website widget → Rotate widget key**.

## Drills
- **Quarterly:** restore last night's dump into a scratch database, run
  `npm run test:integration` against it, and record the time taken (this is your measured RTO).
- **Before each major migration:** take an on-demand backup.

> The scripts and procedures above are documented but have **not yet been exercised** against
> a production project.
