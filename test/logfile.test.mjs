import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { prepareRelocatedLog, readStoredLog, rewriteLog, scanZstdFrames } from '../lib/logfile.js'
import { encodeSegment, isInsideOrEqual, projectKey } from '../lib/paths.js'

const CHECKSUM = { params: { [constants.ZSTD_c_checksumFlag]: 1 } }

function frame(text) {
  return zstdCompressSync(Buffer.from(text, 'utf8'), CHECKSUM)
}

function buildLog(header, batches) {
  return Buffer.concat([frame(`${JSON.stringify(header)}\n`), ...batches.map((batch) => frame(`${batch}\n`))])
}

assert.equal(
  projectKey('/Users/wing/Documents/deepseek-harness/default-workspace'),
  '--Users-wing-Documents-deepseek-harness-default-workspace--',
)
assert.equal(
  projectKey('/Users/wing/Documents/deepseek-harness/DSH跨终端同步插件'),
  '--Users-wing-Documents-deepseek-harness-DSH~8DE8~7EC8~7AEF~540C~6B65~63D2~4EF6--',
)
assert.equal(encodeSegment('session-abc'), 'session-abc')
assert.equal(encodeSegment('a/b'), 'a~002Fb')
assert.equal(isInsideOrEqual('/a/b/c', '/a/b'), true)
assert.equal(isInsideOrEqual('/a/bc', '/a/b'), false)

const root = await mkdtemp(join(tmpdir(), 'wm-logfile-'))
try {
  const logPath = join(root, projectKey('/tmp/old'), 'session-x', 'session.v4.jsonl.zstd')
  const header = { type: 'session', version: 4, id: 'session-x', createdAt: 1, cwd: '/tmp/old', isSeeded: false }
  const batches = [
    '{"type":"turn/start","seq":0,"time":1,"data":{"turn":1}}',
    '{"type":"user/message","seq":1,"time":2,"data":{}}',
  ]
  const bytes = buildLog(header, batches)
  await writeFile(join(root, 'unused'), 'x')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(root, projectKey('/tmp/old'), 'session-x'), { recursive: true })
  await writeFile(logPath, bytes)

  const frames = scanZstdFrames(bytes)
  assert.equal(frames.frames.length, 3)
  assert.equal(frames.tornStart, undefined)

  const prepared = await prepareRelocatedLog(logPath, 'session-x', '/tmp/new')
  assert.equal(prepared.header.cwd, '/tmp/new')
  const nextFrames = scanZstdFrames(prepared.bytes)
  assert.equal(nextFrames.frames.length, 3)
  assert.deepEqual(
    prepared.bytes.subarray(nextFrames.frames[1].start),
    bytes.subarray(frames.frames[1].start),
    'body frames must be preserved byte for byte',
  )
  const plaintext = zstdDecompressSync(prepared.bytes.subarray(nextFrames.frames[0].start, nextFrames.frames[0].end))
  const parsed = JSON.parse(plaintext.subarray(0, plaintext.length - 1).toString('utf8'))
  assert.equal(parsed.cwd, '/tmp/new')
  assert.equal(parsed.id, 'session-x')
  assert.equal(plaintext.toString('utf8').split('\n').length, 2, 'header frame holds exactly one line')

  // Uncompressed roots use the same layout with one header line.
  const rawPath = join(root, 'raw.jsonl')
  await writeFile(rawPath, `${JSON.stringify(header)}\n${batches.join('\n')}\n`)
  const rawPrepared = await prepareRelocatedLog(rawPath, 'session-x', '/tmp/new')
  const rawLines = rawPrepared.bytes.toString('utf8').split('\n')
  assert.equal(JSON.parse(rawLines[0]).cwd, '/tmp/new')
  assert.equal(rawLines[1], batches[0])
  assert.equal(rawLines[2], batches[1])

  // A torn final frame is copied as-is; the reader repairs it.
  const torn = Buffer.concat([bytes, frame('{"type":"turn/end"').subarray(0, 8)])
  const rewritten = rewriteLog(torn, 'session.v4.jsonl.zstd', { ...header, cwd: '/tmp/3' })
  const rewrittenFrames = scanZstdFrames(rewritten)
  assert.equal(rewrittenFrames.tornStart !== undefined, true)
  const { header: reread } = readStoredLog(rewritten, 'session.v4.jsonl.zstd')
  assert.equal(reread.cwd, '/tmp/3')

  console.log('logfile tests passed')
} finally {
  await rm(root, { recursive: true, force: true })
}
