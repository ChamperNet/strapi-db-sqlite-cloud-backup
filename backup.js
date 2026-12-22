/*
 * Copyright (C) 2024
 * Iskakov Timur
 * Champer.ru
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { uploadToYandexDisk } from './yandex.js';
import winston from 'winston';
import { config } from 'dotenv';

// Load environment variables from the .env file
config();

// Get the current working directory
const cwd = process.cwd();

// Path for temporary storage of the backup copy
const backupDir = path.resolve(cwd, 'backups');
if (!fs.existsSync(backupDir)) {
  fs.mkdirSync(backupDir, { recursive: true });
}

// Paths to log files
const errorLogPath = path.resolve(backupDir, 'errors.log');
const outputLogPath = path.resolve(backupDir, 'output.log');

// Setting up a log format (similar to Laravel)
const logFormat = winston.format.printf(
  ({ timestamp, level, message, ...metadata }) => {
    let logMessage = `${timestamp} [${level.toUpperCase()}] ${message}`;
    if (Object.keys(metadata).length) {
      logMessage += ` ${JSON.stringify(metadata)}`;
    }
    return logMessage;
  });

// Logger initialization
export const logger = winston.createLogger({
  level: 'debug', // Set to 'debug' to see all messages
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    logFormat,
  ),
  transports: [
    new winston.transports.File({ filename: errorLogPath, level: 'error' }),
    new winston.transports.File({ filename: outputLogPath, level: 'debug' }), // Set to 'debug' to see all messages
  ],
});

// Maximum number of backups
const MAX_BACKUPS = 24;

// Function to create a database backup
export async function backupDatabase() {
  const backupPath = path.resolve(backupDir, `backup-${Date.now()}.db`);
  logger.info('Backup database function started.');

  // Проверка наличия переменных окружения
  logger.debug(`DB_PATH: ${process.env.DB_PATH}`);
  logger.debug(`DB_NAME: ${process.env.DB_NAME}`);
  if (!process.env.DB_PATH || !process.env.DB_NAME) {
    logger.error('DB_PATH and DB_NAME must be defined in .env file');
    throw new Error('DB_PATH and DB_NAME must be defined in .env file');
  }

  // Database path
  const dbPath = path.resolve(cwd, process.env.DB_PATH, process.env.DB_NAME);
  logger.info(`Database path: ${dbPath}`);

  await fs.promises.copyFile(dbPath, backupPath);
  logger.info(`The database backup was created: ${backupPath}`);

  const uploads = [];
  if (process.env.GOOGLE_DRIVE_ENABLED === 'true') {
    uploads.push(uploadToGoogleDrive(backupPath));
  }
  if (process.env.YANDEX_DISK_ENABLED === 'true') {
    uploads.push(uploadToYandexDisk(backupPath, {
      mimeType: 'application/x-sqlite3', pattern: /^backup-\d+\.db$/, keep: MAX_BACKUPS,
    }, logger));
  }
  const results = await Promise.allSettled(uploads);
  await manageBackups();
  for (const result of results) {
    if (result.status === 'rejected') {
      logger.error(`Database upload failed: ${result.reason.message}`);
    }
  }
  if (results.some(result => result.status === 'rejected')) {
    throw new Error('Database upload failed. See backups/errors.log');
  }
}

async function uploadToGoogleDrive(backupPath) {
  const { google } = await import('googleapis');
  const GOOGLE_DRIVE_FOLDER_ID = process.env.GOOGLE_DRIVE_FOLDER_ID;
  const GOOGLE_CREDENTIALS_PATH = process.env.GOOGLE_CREDENTIALS_PATH;

  logger.debug(`GOOGLE_DRIVE_FOLDER_ID: ${GOOGLE_DRIVE_FOLDER_ID}`);
  logger.debug(`GOOGLE_CREDENTIALS_PATH: ${GOOGLE_CREDENTIALS_PATH}`);

  if (!GOOGLE_DRIVE_FOLDER_ID || !GOOGLE_CREDENTIALS_PATH) {
    throw new Error('Google Drive folder ID and credentials path must be defined in .env file');
  }

  const GOOGLE_CREDENTIALS = JSON.parse(
    fs.readFileSync(path.resolve(cwd, GOOGLE_CREDENTIALS_PATH)));

  const auth = new google.auth.GoogleAuth({
    credentials: GOOGLE_CREDENTIALS,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
  });

  const drive = google.drive({ version: 'v3', auth });

  const fileMetadata = {
    name: path.basename(backupPath),
    parents: [GOOGLE_DRIVE_FOLDER_ID],
  };

  const media = {
    mimeType: 'application/x-sqlite3',
    body: fs.createReadStream(backupPath),
  };

  const file = await drive.files.create({ requestBody: fileMetadata, media, fields: 'id' });
  logger.info(`File uploaded to Google Drive with ID: ${file.data.id}`);
}

// Function to manage the number of backups
async function manageBackups() {
  const entries = await fs.promises.readdir(backupDir, { withFileTypes: true });
  const backups = entries.filter(entry => entry.isFile() && /^backup-\d+\.db$/.test(entry.name));
  // The timestamp in the name is the creation time, independent of copied metadata.
  backups.sort((a, b) => parseInt(b.name.slice(7)) - parseInt(a.name.slice(7)));
  for (const entry of backups.slice(MAX_BACKUPS)) {
    try {
      await fs.promises.unlink(path.join(backupDir, entry.name));
      logger.info(`Deleted old backup: ${entry.name}`);
    } catch (err) {
      logger.error(`Could not delete ${entry.name}: ${err.message}`);
    }
  }
}

// Run the backup function if the file is executed directly
// PM2 fork mode puts its own ProcessContainerFork.js in argv[1].
const isEntry = file => file && fs.existsSync(file) && fs.realpathSync(file) === fileURLToPath(import.meta.url);
if (process.argv[2] === 'run' && (isEntry(process.argv[1]) || isEntry(process.env.pm_exec_path))) {
  backupDatabase().catch(err => {
    logger.error(err.message);
    process.exitCode = 1;
  });
}
