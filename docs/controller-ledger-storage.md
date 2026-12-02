# Controller business storage and recovery

An owned controller stores its business state in `business.sqlite` (schema v2,
plain UTF-8 JSON records in `business_records`). It uses SQLite WAL and full
synchronous commits with private `0600` file permissions. Accounts, endpoints,
routing inventory and accounting have separate records. A traffic transaction
commits usage, the last raw core sample, quota gates and reset schedules
together. Enrollment identity and desired state live in `nodes.json`; keep the
entire controller state directory private when upgrading.

Existing encrypted v1 `business.sqlite` installations with `businessKey` in
`controller.json` are automatically decrypted and converted atomically to
plaintext v2 SQLite on first startup, after which `business.key` and
`business.adoption.json` are no longer required.

## SQLite backup and restore

Use the built-in controller backup to take a consistent SQLite snapshot
(`controller-backup-0.json` / `controller-backup-1.json`, rotated hourly with
`0600` permissions). Copying a live SQLite database file alone can omit
committed data still in the WAL. The snapshot includes `business.sqlite`,
`nodes.json`, and auxiliary controller state files.

```sh
glivela restore-controller-backup -backup /path/to/controller-backup-0.json \
  -destination /path/to/new-state
```

Restore verifies the snapshot and database in a new directory. Before serving
restored routes the controller requires fresh observations from the enrolled
nodes.
