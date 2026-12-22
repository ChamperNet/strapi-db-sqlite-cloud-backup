import fs from 'node:fs/promises'
import path from 'node:path'
import { Cron } from 'croner'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { uploadToYandexDisk, yandexSettings } from './yandex.js'

const run = promisify(execFile)

function settings() {
  if (process.env.FOLDER_BACKUP_ENABLED !== 'true') {
    throw new Error('Folder backup is disabled. Set FOLDER_BACKUP_ENABLED=true to enable it.')
  }
  if (process.env.YANDEX_DISK_ENABLED !== 'true') {
    throw new Error('Folder backup requires YANDEX_DISK_ENABLED=true')
  }
  yandexSettings()
  const source = process.env.FOLDER_BACKUP_PATH
  if (!source || !path.isAbsolute(source)) {
    throw new Error('FOLDER_BACKUP_PATH must be an absolute directory path')
  }
  const keep = Number(process.env.FOLDER_BACKUP_KEEP ?? 7)
  if (!Number.isSafeInteger(keep) || keep < 1) {
    throw new Error('FOLDER_BACKUP_KEEP must be a positive integer')
  }
  return { source, keep }
}

export async function backupFolder(logger) {
  const { source, keep } = settings()
  const cwd = await fs.realpath(source)
  if (!(await fs.stat(cwd)).isDirectory()) {
    throw new Error('FOLDER_BACKUP_PATH must point to a directory')
  }

  const work = await fs.realpath('backups')
  const relative = path.relative(cwd, work)
  if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    throw new Error('FOLDER_BACKUP_PATH must not include the backups directory')
  }

  const temp = await fs.mkdtemp(path.join(work, '.folder-'))
  const file = path.join(temp, `folder-backup-${Date.now()}.tar.gz`)
  try {
    logger.info(`[FOLDER] Archiving ${cwd}`)
    // No shell, absolute member names or dereferencing of nested symlinks.
    const { stderr } = await run('tar', ['-czf', file, '.'], {
      cwd, env: { ...process.env, TAR_OPTIONS: '' },
    })
    if (stderr) logger.warn(`[FOLDER] tar: ${stderr.trim()}`)
    await uploadToYandexDisk(file, {
      mimeType: 'application/gzip', pattern: /^folder-backup-\d+\.tar\.gz$/, keep,
    }, logger)
    logger.info(`[FOLDER] Backup verified: ${path.basename(file)}`)
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

export function scheduleFolder(logger) {
  settings()
  const pattern = process.env.FOLDER_BACKUP_CRON || '15 2 * * *'
  const job = new Cron(pattern, {
    mode: '5-part',
    protect: () => logger.warn('[FOLDER] Skipping overlapping backup'),
    catch: err => logger.error(`[FOLDER] ${err.message}`),
  }, () => backupFolder(logger))
  logger.info(`[FOLDER] Schedule: ${pattern}. Next run: ${job.nextRun()}`)
  return job
}
