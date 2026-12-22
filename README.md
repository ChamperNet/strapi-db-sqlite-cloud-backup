# strapi-db-sqlite-cloud-backup

Back up a Strapi SQLite file to Yandex Disk and/or Google Drive. Optionally archive one directory (for example, Strapi `public/uploads`) to the same Yandex Disk directory on its own schedule.

## Install

Use Node.js 18+ in a dedicated backup working directory. Run commands there so that `.env`, `backups/` and relative database paths resolve consistently.

```sh
npm install --save-exact strapi-db-sqlite-cloud-backup@0.3.1
npx strapi-db-sqlite-cloud-backup init
```

`init` creates missing files only. It leaves existing `.env`, `.gitignore` and PM2 configurations untouched. Keep credentials and local backups out of version control. If the working directory uses `"type": "module"`, rename the generated CommonJS PM2 file to `ecosystem.config.cjs`.

## Database

```dotenv
DB_PATH=../backend/.tmp
DB_NAME=data.db

YANDEX_DISK_ENABLED=true
YANDEX_TOKEN=your-yandex-o-auth-token
YANDEX_BACKUP_PATH=/backups/example.org

GOOGLE_DRIVE_ENABLED=false
GOOGLE_DRIVE_FOLDER_ID=your-google-drive-folder-id
GOOGLE_CREDENTIALS_PATH=./path/to/google-credentials.json
```

Create the destination directory on Yandex Disk first. Use a unique destination per project. All processes writing to the same destination share its retention limits.

```sh
npx strapi-db-sqlite-cloud-backup run
```

Both `run` and `node node_modules/strapi-db-sqlite-cloud-backup/backup.js run` copy the DB once, even when directory backups are enabled. The package keeps 24 timestamped `backup-*.db` files locally and on Yandex Disk. Google Drive has no automatic cleanup.

The database step copies a single file. For active SQLite databases including WAL mode, supply a consistent snapshot produced with SQLite's online backup API or the sqlite3 shell's `.backup` command. Keep existing snapshot and verification scripts.

## Yandex Disk transfer settings

These optional settings apply to both DB and directory uploads. They can be added to an existing service's `.env`. Restart a running directory scheduler to pick up changes.

```dotenv
YANDEX_UPLOAD_TIMEOUT_MS=1800000
YANDEX_UPLOAD_RETRIES=2
YANDEX_RETRY_DELAY_MS=5000
```

The defaults allow 30 minutes per PUT and two additional attempts. Use 0 retries for a single attempt. The initial delay doubles up to 60 seconds. Valid ranges are 1–2147483647 ms for the timeout, 0–10 retries and 1–60000 ms for the delay. Metadata requests have a separate 30-second timeout.

After an upload, a connection loss or a name conflict, the service checks the exact remote path against the local file size and SHA-256. It polls up to three times to allow for delayed metadata. A match completes the transfer even if the PUT response was lost. A confirmed missing file after a transient failure allows a fresh upload URL and stream for the same file. Authentication failures, conflicts, unknown remote state and checksum mismatches never cause an overwrite. Only verified backups trigger rotation.

## Optional directory

Requires a system `tar` with gzip support. Append these settings to the backup service's `.env` and adjust the absolute source path.

```dotenv
FOLDER_BACKUP_ENABLED=true
FOLDER_BACKUP_PATH=/srv/example.org/backend/public/uploads
FOLDER_BACKUP_CRON="15 2 * * *"
FOLDER_BACKUP_KEEP=7
```

```sh
npx strapi-db-sqlite-cloud-backup folder
```

This one-time command requires Yandex Disk and an enabled directory. It works without DB settings. Each run creates a full `folder-backup-<timestamp>.tar.gz` containing the directory **contents**, including hidden files. Nested symlinks are archived as links. Check that the path points to the actual data, that files are readable and that the source does not contain the working directory's `backups/`. Choose a quiet period because files can change during archiving.

Allow local space for one compressed archive under `backups/`. The temporary archive is removed after success or failure. Uploads stream to `YANDEX_BACKUP_PATH` alongside the DB. After verifying the file, the package prunes only matching numeric timestamp filenames of the same type. The default is seven directory archives. Check Yandex Disk free space and trash separately.

To verify a download, unpack it into an empty staging directory and compare it to the source before restoring.

```sh
mkdir restore-check
tar -tzf folder-backup-1234567890123.tar.gz
tar -xzf folder-backup-1234567890123.tar.gz -C restore-check
```

## Scheduling

On a new installation, after editing `.env`, start the generated PM2 configuration.

```sh
pm2 start ecosystem.config.js
```

The `backup` task runs the DB on startup and every three hours by default (PM2 `cron_restart`). Set `autorestart: false` for this one-shot task. When enabled, `backup-folder` runs a separate long-lived `schedule-folder` process. It waits for the next five-field cron match in the process time zone (default 02:15 daily). It skips ticks while its previous archive is running. Run exactly one scheduler per source. Do not set PM2 `cron_restart` for this process.

### Existing projects

Keep the existing DB scheduler. After updating the package, adding environment settings and verifying a manual archive, start **only** the directory scheduler from the backup working directory. Choose a unique PM2 name.

```sh
pm2 start ./node_modules/strapi-db-sqlite-cloud-backup/cli.js --name example-folder -- schedule-folder
pm2 save
```

Restart that process after changing its settings. To disable it, delete that process from PM2, persist the change and set `FOLDER_BACKUP_ENABLED=false`. Alternatively, schedule the one-shot `folder` command with an external scheduler and prevent overlapping runs there.

Check `backups/output.log` and `backups/errors.log`. A one-time command exits nonzero on backup or upload failure. A scheduled archive failure is logged and the scheduler waits for its next tick.
