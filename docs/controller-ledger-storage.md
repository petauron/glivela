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

## SQLite backup and restore

Use the built-in controller backup to take a consistent SQLite snapshot.
Copying the live database file alone can omit committed data still in the
WAL. The backup includes the adoption marker, enrollment and controller
configuration data used by restore; it does not contain the storage key.

```sh
glivela restore-controller-backup -backup /path/to/controller-backup.gcm \
  -storage-key /path/to/business.key -destination /path/to/new-state
```

Restore verifies the backup and database in a new directory. Before serving
restored routes the controller requires fresh observations from the enrolled
nodes.
