# Controller business storage and recovery

An owned controller stores its business state in `business.sqlite`. It uses
SQLite WAL and full synchronous commits. Accounts, endpoints, routing
inventory and accounting have separate records. A traffic transaction commits
usage, the last raw core sample, quota gates and reset schedules together.
Enrollment identity and desired state still live in `nodes.json`; keep the
entire current controller state directory when upgrading.

Records are authenticated and encrypted with the independent `business.key`.
The database stores an authenticated manifest covering all records. The state
directory and files remain private. Keep the key out of backups and retain it
separately. The adoption marker prevents a lost database from being treated as
an empty install.

## Moving from JSON

Stop the old controller before the final copy. Keep the original directory,
key, matching release and a tested pre-migration backup. Run the new binary
with absolute, private paths and a destination that does not yet exist:

```sh
glivela migrate-business-sqlite -source /path/to/stopped-state \
  -storage-key /path/to/business.key -destination /path/to/new-state
```

The migration verifies the legacy checkpoint with its matching key. For the
old detached JSON format, it also authenticates the archive selected by the
ledger digest. It retains the identity header, checks business state after
decoding the new database, and copies enrollment and subscription state.
The destination contains no historical archive or legacy ledger.

Use an isolated copy to verify startup, subscription formats and order,
accounting, and a backup restore before switching the live controller. Keep
the original key and installation identity during the switch. For deployments with a fixed mounted state directory, run the final migration
with `-install-in-place` in place of `-destination` while the old controller is
stopped. The command verifies the full copy before atomically publishing the
new database in the original volume. Historical files remain available for
matching-version recovery.

Use the SQLite database or one of its backups to recover subsequent writes. Reopening the
old directory with the old controller after the new controller accepts
writes would discard those writes.

## SQLite backup and restore

Use the built-in controller backup to take a consistent SQLite snapshot.
Copying the live database file alone can omit committed data still in the
WAL. The backup includes the adoption marker, enrollment and controller
configuration data used by restore; it does not contain the storage key or
any old JSON archive.

```sh
glivela restore-controller-backup -backup /path/to/controller-backup.gcm \
  -storage-key /path/to/business.key -destination /path/to/new-state
```

Restore verifies the backup and database in a new directory. Before serving
restored routes the controller requires fresh observations from the enrolled
nodes. Restore backups from the prior JSON releases using a matching old
binary, then run the offline migration above if needed.
