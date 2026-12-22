/*
 * Copyright (C) 2024
 * Iskakov Timur
 * Champer.ru
 */

const { createRequire } = require('node:module');
const path = require('path');

const packagePath = require.resolve('strapi-db-sqlite-cloud-backup/package.json');
const dotenv = createRequire(packagePath)('dotenv');
const { parsed } = dotenv.config({ path: path.resolve(__dirname, '.env'), processEnv: {} });
const folderEnabled = process.env.FOLDER_BACKUP_ENABLED ?? parsed?.FOLDER_BACKUP_ENABLED;

module.exports = {
  apps: [
    {
      name: 'backup',
      cwd: __dirname,
      script: require.resolve('strapi-db-sqlite-cloud-backup/backup.js'),
      autorestart: false,
      args: 'run',
      cron_restart: '0 */3 * * *', // Run every 3 hours
      watch: false,
      env: { NODE_ENV: 'production' },
    },
    ...(folderEnabled === 'true' ? [{
      name: 'backup-folder',
      cwd: __dirname,
      script: require.resolve('strapi-db-sqlite-cloud-backup/cli.js'),
      args: 'schedule-folder',
      watch: false,
      env: { NODE_ENV: 'production' },
    }] : []),
  ],
};
