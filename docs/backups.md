# Backups

archlens backs its database up every night (`DB_BACKUP_HOUR`, `DB_BACKUP_KEEP`) and before a release changes the
schema, into `DB_BACKUP_DIR` (default: `backups` next to the SQLite file, else `/data/backups`). SQLite is backed up as
the database file, other databases as one JSON file with every row; `pg_dump` and the like remain the better choice for
restoring those.

Backups take only the space of what changed since the earlier ones: each night is a list
(`archlens-sqlite-nightly-2026-12-31.db.list`) of pieces in `archlens-sqlite-pieces`, and unchanged pieces are shared. Copy the whole
folder when you copy backups elsewhere. To restore a night, put it together in the backups folder:

```bash
xargs cat < archlens-sqlite-nightly-2026-12-31.db.list | gunzip > restored.db
```

Then stop the server, put `restored.db` in place of `archlens.db`, remove `archlens.db-wal` and `archlens.db-shm` if they are there, make
sure the file belongs to the user the server runs as, and start it again.

Backups from before a migration (`archlens-sqlite-2026-12-31-before-….db.list`) work the same way and are never removed
by themselves: delete the list when you no longer need it, and the pieces only it used go with the next nightly backup.
