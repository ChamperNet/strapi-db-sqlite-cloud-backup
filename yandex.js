import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import axios from 'axios'

const resources = 'https://cloud-api.yandex.net/v1/disk/resources'

function integer(key, fallback, min, max) {
  const raw = process.env[key] ?? String(fallback)
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || value < min || value > max) {
    throw new Error(`${key} must be an integer from ${min} to ${max}`)
  }
  return value
}

export function yandexSettings() {
  const { YANDEX_TOKEN: token, YANDEX_BACKUP_PATH: destination } = process.env
  if (!token?.trim() || !destination?.trim()) {
    throw new Error('YANDEX_TOKEN and YANDEX_BACKUP_PATH are required')
  }
  return {
    destination: destination.replace(/\/+$/, '') || '/',
    headers: { Authorization: `OAuth ${token}` },
    timeout: 30000,
    uploadTimeout: integer('YANDEX_UPLOAD_TIMEOUT_MS', 1800000, 1, 2147483647),
    retries: integer('YANDEX_UPLOAD_RETRIES', 2, 0, 10),
    delay: integer('YANDEX_RETRY_DELAY_MS', 5000, 1, 60000),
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

const transientCodes = new Set([
  'ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND',
  'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ERR_NETWORK', 'ERR_BAD_RESPONSE',
])

function transient(error) {
  const status = error.response?.status
  return status ? [408, 423, 429, 500, 502, 503, 504].includes(status) : transientCodes.has(error.code)
}

function backoff(delay, index, error) {
  const seconds = Number(error?.response?.headers?.['retry-after'])
  const retryAfter = Number.isFinite(seconds) ? seconds * 1000 : 0
  return wait(Math.min(60000, Math.max(retryAfter, delay * 2 ** index)))
}

async function send(file, target, mimeType, size, timeout, options) {
  const { data } = await axios.get(resources + '/upload', {
    ...options, params: { path: target, overwrite: 'false' },
  })
  // Signed URLs and streams are single use. Never send OAuth to the upload host.
  const stream = fs.createReadStream(file)
  try {
    await axios.put(data.href, stream, {
      headers: { 'Content-Type': mimeType, 'Content-Length': size },
      maxRedirects: 0, maxBodyLength: Infinity, timeout,
      validateStatus: status => [200, 201, 202].includes(status),
    })
  } finally {
    stream.destroy()
  }
}

// Only a confirmed 404 permits another upload. An unknown state, missing
// checksum or conflicting file must never trigger replacement or pruning.
async function verify(target, size, sha256, options, delay) {
  for (let probe = 0; ; probe++) {
    try {
      const { data } = await axios.get(resources, {
        ...options, params: { path: target, fields: 'type,size,sha256' },
      })
      if (data.type !== 'file' || data.size !== size) {
        throw new Error(`Could not verify size of ${target} on Yandex Disk`)
      }
      if (data.sha256) {
        if (data.sha256.toLowerCase() !== sha256) throw new Error(`SHA-256 mismatch for ${target}`)
        return true
      }
      if (probe === 2) throw new Error(`Missing SHA-256 for ${target}`)
      await backoff(delay, probe)
    } catch (error) {
      const missing = error.response?.status === 404
      if (probe === 2 && missing) return false
      if (probe === 2 || (!missing && !transient(error))) throw error
      await backoff(delay, probe, error)
    }
  }
}

export async function uploadToYandexDisk(file, { mimeType, pattern, keep }, logger) {
  const { destination, uploadTimeout, retries, delay, ...options } = yandexSettings()
  const remotePath = name => destination === '/' ? '/' + name : destination + '/' + name
  const name = path.basename(file)
  const target = remotePath(name)
  const { size } = await fs.promises.stat(file)
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  const sha256 = hash.digest('hex')

  for (let attempt = 0; ; attempt++) {
    let failure
    try {
      await send(file, target, mimeType, size, uploadTimeout, options)
    } catch (error) {
      if (!transient(error) && error.response?.status !== 409) throw error
      failure = error
      logger.warn(`[YANDEX] ${name}: ${error.response?.status ?? error.code}. Checking remote file.`)
    }

    if (await verify(target, size, sha256, options, delay)) {
      logger.info(`[YANDEX] File uploaded successfully: ${name} (${size} bytes, SHA-256 ${sha256}) on attempt ${attempt + 1}`)
      break
    }
    if (attempt >= retries || failure?.response?.status === 409) {
      throw new Error(`Could not verify ${name} after ${attempt + 1} upload attempt(s). Skipping cleanup.`)
    }
    logger.warn(`[YANDEX] Retrying ${name}, attempt ${attempt + 2} of ${retries + 1}`)
    await backoff(delay, attempt, failure)
  }

  // A cleanup failure cannot invalidate a verified upload or cause a second PUT.
  let backups
  try {
    backups = await listBackups(destination, options, pattern)
  } catch (error) {
    logger.error(`[YANDEX] Could not list backups for cleanup: ${error.message}`)
    return
  }
  if (!backups.some(item => item.name === name)) {
    logger.warn(`[YANDEX] ${name} not yet in directory listing. Skipping cleanup.`)
    return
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
