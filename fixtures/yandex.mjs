// Load in a child process. No HTTP request leaves the test.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createWriteStream } from 'node:fs'
import { createHash } from 'node:crypto'
import axios from 'axios'

const api = 'https://cloud-api.yandex.net/v1/disk/resources'
let name
let links = 0
let puts = 0
let probes = 0
const failure = process.env.FAIL
const httpError = status => Object.assign(new Error('HTTP ' + status), { response: { status } })
axios.defaults.adapter = async config => {
  const { method, url, params, headers, data } = config
  if (method === 'put') {
    assert.equal(url, 'https://example.invalid/upload/' + links)
    assert.equal(config.timeout, Number(process.env.YANDEX_UPLOAD_TIMEOUT_MS ?? 1800000))
    await fs.appendFile('attempts', name + '\n')
    puts++
    assert.equal(headers.Authorization, undefined)
    assert.equal(config.maxRedirects, 0)
    assert.equal(headers['Content-Type'], name.endsWith('.db') ? 'application/x-sqlite3' : 'application/gzip')
    await pipeline(data, createWriteStream(name))
    assert.equal(Number(headers['Content-Length']), (await fs.stat(name)).size)
    if (process.env.FAIL === 'put') throw new Error('upload failed')
    if (failure === 'forbidden') throw httpError(403)
    if (failure === 'conflict') throw httpError(409)
    if (['lost', 'corrupt', 'missing', 'unknown'].includes(failure) ||
        (failure === 'retry' && puts === 1)) {
      throw Object.assign(new Error('lost response'), {code: 'ECONNRESET'})
    }
    if (failure === 'delayed') return { status: 202 }
    return { status: 201 }
  }
  assert.equal(headers.Authorization, 'OAuth test')
  if (url === api + '/upload') {
    assert.equal(path.dirname(params.path), '/backups/demo')
    assert.equal(params.overwrite, 'false')
    if (name) assert.equal(name, path.basename(params.path))
    name = path.basename(params.path)
    links++
    if (failure === 'link' && links === 1) throw httpError(503)
    return { status: 200, data: { href: 'https://example.invalid/upload/' + links } }
  }
  assert.equal(url, api)
  if (method === 'delete') {
    await fs.appendFile('deleted', params.path + '\n')
    return { status: 204 }
  }
  if (params.fields) {
    assert.equal(params.path, '/backups/demo/' + name)
    assert.equal(config.timeout, 30000)
    probes++
    if (failure === 'unknown') throw httpError(503)
    if (!puts || failure === 'missing' || (failure === 'retry' && puts === 1) ||
        (failure === 'delayed' && probes === 1)) throw httpError(404)
    const bytes = await fs.readFile(name)
    return { status: 200, data: {
      type: 'file', size: failure === 'size' ? 0 : bytes.length,
      sha256: failure === 'corrupt' ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex'),
    } }
  }
  assert.equal(params.path, '/backups/demo')
  const items = [
    { name: 'folder-backup-1.tar.gz', type: 'file', created: '2020-01-01' },
    { name: 'folder-backup-2.tar.gz', type: 'file', created: '2020-01-02' },
    { name: 'folder-backup-3.tar.gz', type: 'dir' },
    { name: 'folder-backup-mine.tar.gz', type: 'file' },
    ...Array.from({ length: 24 }, (_, i) => ({
      name: 'backup-' + i + '.db', type: 'file', created: new Date(1000 * i).toISOString(),
    })),
    { name, type: 'file', size: process.env.FAIL === 'size' ? 0 : (await fs.stat(name)).size },
  ]
  assert.ok(params.offset === 0 || params.offset === 2)
  return { status: 200, data: { _embedded: {
    total: items.length, items: params.offset === 0 ? items.slice(0, 2) : items.slice(2),
  } } }
}
