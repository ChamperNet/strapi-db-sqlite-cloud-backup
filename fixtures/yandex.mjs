// Load in a child process. No HTTP request leaves the test.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createWriteStream } from 'node:fs'
import axios from 'axios'

const api = 'https://cloud-api.yandex.net/v1/disk/resources'
let name
axios.defaults.adapter = async config => {
  const { method, url, params, headers, data } = config
  if (method === 'put') {
    assert.equal(url, 'https://example.invalid/upload')
    assert.equal(headers.Authorization, undefined)
    assert.equal(config.maxRedirects, 0)
    assert.equal(headers['Content-Type'], name.endsWith('.db') ? 'application/x-sqlite3' : 'application/gzip')
    await pipeline(data, createWriteStream(name))
    assert.equal(Number(headers['Content-Length']), (await fs.stat(name)).size)
    if (process.env.FAIL === 'put') throw new Error('upload failed')
    return { status: 201 }
  }
  assert.equal(headers.Authorization, 'OAuth test')
  if (url === api + '/upload') {
    assert.equal(path.dirname(params.path), '/backups/demo')
    name = path.basename(params.path)
    return { status: 200, data: { href: 'https://example.invalid/upload' } }
  }
  assert.equal(url, api)
  if (method === 'delete') {
    await fs.appendFile('deleted', params.path + '\n')
    return { status: 204 }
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
