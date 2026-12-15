SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version >= '20261225100000'
ORDER BY version;