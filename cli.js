#!/usr/bin/env node

import { Command } from 'commander'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { backupDatabase, logger } from './backup.js'
import { backupFolder, scheduleFolder } from './folder.js'

// Получаем путь к текущему файлу и директории
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const program = new Command()
program.version(JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version)

program
  .command('init')
  .description('Initialize the backup configuration')
  .action(() => {
    const cwd = process.cwd()
    const backupDir = path.resolve(cwd, 'backups')

    const templateEnvPath = path.resolve(__dirname, 'template.env')
    const destinationEnvPath = path.resolve(cwd, '.env')

    const ecosystemTemplate = path.resolve(__dirname, 'ecosystem.config.js')
    const ecosystemPath = path.resolve(cwd, 'ecosystem.config.js')

    const gitignorePath = path.resolve(cwd, '.gitignore')

    // Create .env file
    if (!fs.existsSync(destinationEnvPath)) {
      fs.copyFileSync(templateEnvPath, destinationEnvPath)
      console.log('.env file has been created. Please fill in the required values.')
    } else {
      console.log('.env file already exists.')
    }

    // Ensure the backups directory exists
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true })
      console.log('Backups directory has been created.')
    } else {
      console.log('Backups directory already exists.')
    }

    // Create ecosystem.config.js
    if (!fs.existsSync(ecosystemPath)) {
      fs.copyFileSync(ecosystemTemplate, ecosystemPath)
      console.log('ecosystem.config.js file has been created.')
    } else {
      console.log('ecosystem.config.js file already exists.')
    }

    // Create .gitignore
    if (!fs.existsSync(gitignorePath)) {
      const gitignoreContent = `
backups
backups/errors.log
backups/output.log
/*.log
.idea
node_modules
.env
      `
      fs.writeFileSync(gitignorePath, gitignoreContent.trim())
      console.log('.gitignore file has been created.')
    } else {
      console.log('.gitignore file already exists.')
    }
  })

program
  .command('run')
  .description('Back up the database once')
  .action(() => backupDatabase())

program
  .command('folder')
  .description('Archive the configured directory and upload it to Yandex Disk once')
  .action(() => backupFolder(logger))

program
  .command('schedule-folder')
  .description('Run the independent directory backup scheduler')
  .action(() => scheduleFolder(logger))

program.parseAsync(process.argv).catch(err => {
  logger.error(err.message)
  console.error(err.message)
  process.exitCode = 1
})
