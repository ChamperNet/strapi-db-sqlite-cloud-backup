import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { scheduleFolder } from '../folder.js'

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const source = path.join(cwd, 'other files')
  fs.mkdirSync(path.join(source, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(source, 'nested', '.file'), 'example')
  fs.writeFileSync(path.join(cwd, 'data.db'), 'snapshot')
  const script = file => fileURLToPath(new URL('../' + file, import.meta.url))
  const env = {
    DB_PATH: '.', DB_NAME: 'data.db', YANDEX_DISK_ENABLED: 'true',
    YANDEX_TOKEN: 'test', YANDEX_BACKUP_PATH: '/backups/demo/',
    FOLDER_BACKUP_ENABLED: 'true', FOLDER_BACKUP_PATH: source, FOLDER_BACKUP_KEEP: '2',
  }
  const run = (command, overrides = {}, entry = 'cli.js') => spawnSync(process.execPath,
    ['--import', script('fixtures/yandex.mjs'), script(entry), command],
    { cwd, env: { ...env, ...overrides }, encoding: 'utf8', timeout: 10000 })
  const backups = () => fs.readdirSync(path.join(cwd, 'backups'))
  const deleted = () => fs.readFileSync(path.join(cwd, 'deleted'), 'utf8')
  return { cwd, env, run, backups, deleted }
}

for (const entry of ['cli.js', 'backup.js']) {
  test(entry + ' run copies exactly one DB, never archives, and retains 24 DBs', t => {
    const { cwd, run, backups, deleted } = fixture(t)
    const result = run('run', { FOLDER_BACKUP_CRON: 'bad' }, entry)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(backups().filter(f => f.endsWith('.db')).length, 1)
    assert.equal(fs.readdirSync(cwd).filter(f => f.endsWith('.gz')).length, 0)
    assert.equal(deleted(), '/backups/demo/backup-0.db\n')
  })
}

test('legacy .env without folder settings keeps the local DB limit and manual files', t => {
  const { cwd, run, backups } = fixture(t)
  const dir = path.join(cwd, 'backups')
  fs.mkdirSync(dir)
  for (let i = 0; i < 24; i++) fs.writeFileSync(path.join(dir, 'backup-' + i + '.db'), 'old')
  fs.writeFileSync(path.join(dir, 'backup-manual.db'), 'keep')
  const result = run('run', {
    FOLDER_BACKUP_ENABLED: undefined, FOLDER_BACKUP_PATH: undefined,
    YANDEX_DISK_ENABLED: 'false',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(backups().filter(f => f.endsWith('.db')).length, 25)
  assert.ok(backups().includes('backup-manual.db'))
  assert.ok(!backups().includes('backup-0.db'))
})

test('folder uploads a restorable tree, skips symlink targets, rotates archives only', t => {
  const { cwd, env, run, backups, deleted } = fixture(t)
  fs.symlinkSync('../data.db', path.join(env.FOLDER_BACKUP_PATH, 'link'))
  const result = run('folder', { DB_NAME: '' })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(backups().every(f => f.endsWith('.log')))
  const file = fs.readdirSync(cwd).find(f => /^folder-backup-\d+\.tar\.gz$/.test(f))
  const out = path.join(cwd, 'restored')
  fs.mkdirSync(out)
  execFileSync('tar', ['-xzf', path.join(cwd, file), '-C', out])
  assert.equal(fs.readFileSync(path.join(out, 'nested', '.file'), 'utf8'), 'example')
  assert.equal(fs.readlinkSync(path.join(out, 'link')), '../data.db')
  assert.equal(deleted(), '/backups/demo/folder-backup-1.tar.gz\n')
})

for (const FAIL of ['put', 'size']) {
  test(FAIL + ' failure leaves remote history intact and removes temporary files', t => {
    const { cwd, run, backups } = fixture(t)
    const result = run('folder', { FAIL })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /upload failed|verify size/)
    assert.ok(backups().every(f => f.endsWith('.log')))
    assert.ok(!fs.existsSync(path.join(cwd, 'deleted')))
  })
}

test('disabled by default, rejects invalid paths, recursion and unsafe limits', t => {
  const { cwd, run } = fixture(t)
  for (const [variable, value] of [
    ['FOLDER_BACKUP_ENABLED', undefined], ['FOLDER_BACKUP_PATH', 'relative'],
    ['FOLDER_BACKUP_PATH', cwd], ['FOLDER_BACKUP_PATH', path.join(cwd, 'data.db')],
    ['FOLDER_BACKUP_KEEP', '0'], ['YANDEX_DISK_ENABLED', 'false'],
  ]) {
    const result = run('folder', { [variable]: value })
    assert.equal(result.status, 1)
    assert.match(result.stderr, new RegExp(variable))
  }
})

test('independent five-field cron, protected against overlap, no immediate run', t => {
  const { env } = fixture(t)
  const original = process.env
  t.after(() => { process.env = original })
  process.env = { ...env, FOLDER_BACKUP_CRON: '42 3 * * *' }
  const job = scheduleFolder(console)
  t.after(() => job.stop())
  assert.equal(job.nextRun().getMinutes(), 42)
  assert.equal(job.nextRun().getHours(), 3)
  assert.equal(job.isBusy(), false)
  assert.equal(typeof job.options.protect, 'function')
  process.env.FOLDER_BACKUP_CRON = '0 * * * * *'
  assert.throws(() => scheduleFolder(console))
})
