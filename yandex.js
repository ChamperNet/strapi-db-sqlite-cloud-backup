import fs from 'node:fs'
import path from 'node:path'
import axios from 'axios'

const resources = 'https://cloud-api.yandex.net/v1/disk/resources'

export function yandexSettings() {
  const { YANDEX_TOKEN: token, YANDEX_BACKUP_PATH: destination } = process.env
  if (!token?.trim() || !destination?.trim()) {
    throw new Error('YANDEX_TOKEN and YANDEX_BACKUP_PATH are required')
  }
  return {
    destination: destination.replace(/\/+$/, '') || '/',
    headers: { Authorization: `OAuth ${token}` },
    timeout: 30000,
  }
}

async function listBackups(destination, options, pattern) {
  const backups = []
  let offset = 0
  while (true) {
    const { data } = await axios.get(resources, {
      ...options, params: { path: destination, limit: 1000, offset },
    })
    const { items, total } = data._embedded
    backups.push(...items.filter(item => item.type === 'file' && pattern.test(item.name)))
    offset += items.length
    if (!Number.isInteger(total) || offset >= total || !items.length) return backups
  }
}

export async function uploadToYandexDisk(file, { mimeType, pattern, keep }, logger) {
  const { destination, ...options } = yandexSettings()
  const remotePath = name => destination === '/' ? '/' + name : destination + '/' + name
  const name = path.basename(file)
  const { size } = await fs.promises.stat(file)
  const { data } = await axios.get(resources + '/upload', {
    ...options, params: { path: remotePath(name), overwrite: 'false' },
  })
  const stream = fs.createReadStream(file)
  try {
    // Send the stream directly. Redirect replay would buffer the whole archive.
    await axios.put(data.href, stream, {
      headers: { 'Content-Type': mimeType, 'Content-Length': size },
      maxRedirects: 0,
      maxBodyLength: Infinity,
      timeout: 300000,
      validateStatus: status => status === 201 || status === 200,
    })
  } finally {
    stream.destroy()
  }
  logger.info(`[YANDEX] File uploaded successfully: ${name} (${size} bytes)`)

  const backups = await listBackups(destination, options, pattern)
  const uploaded = backups.find(item => item.name === name)
  if (!uploaded || uploaded.size !== size) {
    throw new Error(`Could not verify size of ${name} on Yandex Disk. Skipping cleanup.`)
  }
  // Only remove our own numeric timestamp filenames. Never delete the current upload.
  const previous = backups.filter(item => item.name !== name)
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
  for (const old of previous.slice(keep - 1)) {
    try {
      await axios.delete(resources, { ...options, params: { path: remotePath(old.name) } })
      logger.info(`[YANDEX] Deleted old backup: ${old.name}`)
    } catch (err) {
      logger.error(`[YANDEX] Failed to delete ${old.name}: ${err.message}`)
    }
  }
}
