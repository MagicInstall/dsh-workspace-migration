/**
 * Raw stored-log handling for relocation.
 *
 * A current JSONL log is a concatenation of independent Zstandard frames: the
 * first frame contains exactly the header line, and later frames carry durable
 * event batches. The persistence reader rejects a log whose first frame is not
 * exactly one line, so relocation must keep that framing: compress a fresh
 * header frame and copy every body frame byte-for-byte. Rewriting the whole
 * log as one frame silently removes the session from every listing.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, rename, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = 0xFD2FB528
const CHECKSUM_OPTIONS = { params: { [constants.ZSTD_c_checksumFlag]: 1 } }

/**
 * Locate complete Zstandard frames without decompressing their blocks.
 * This mirrors the persistence backend's structural admission checks.
 * @param {Buffer} buffer - complete bytes currently present in the log.
 * @param {number} [maxFrames] - stop after this many complete frames.
 * @returns {{ frames: { start: number, end: number }[], tornStart: number | undefined }}
 */
export function scanZstdFrames(buffer, maxFrames = Number.POSITIVE_INFINITY) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`corrupt Zstandard session log: invalid frame magic at byte ${offset}`)
    }
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 24) !== 0) {
      throw new Error(`corrupt Zstandard session log: reserved frame-header bit at byte ${offset - 1}`)
    }
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictionaryFlag = descriptor & 3
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      if (blockType === 3) {
        throw new Error(`corrupt Zstandard session log: reserved block type at byte ${offset - 3}`)
      }
      const payloadBytes = blockType === 1 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
    if (frames.length === maxFrames) return { frames }
  }
  return { frames }
}

/**
 * Read and validate the stored header line of a session log.
 * @param {Buffer} raw - complete log bytes.
 * @param {string} filename - artifact filename, to pick the physical encoding.
 * @returns {{ header: Record<string, unknown>, body: Buffer }}
 */
export function readStoredLog(raw, filename) {
  if (filename.endsWith('.zstd')) {
    const { frames } = scanZstdFrames(raw, 1)
    if (frames.length === 0) throw new Error('empty or header-less Zstandard session log')
    const first = frames[0]
    const plaintext = zstdDecompressSync(raw.subarray(first.start, first.end))
    assertHeaderFrame(plaintext)
    return { header: JSON.parse(plaintext.subarray(0, plaintext.length - 1).toString('utf8')), body: raw.subarray(first.end) }
  }
  const newline = raw.indexOf(10)
  if (newline < 0) throw new Error('empty or header-less session log')
  return { header: JSON.parse(raw.subarray(0, newline).toString('utf8')), body: raw.subarray(newline + 1) }
}

/**
 * Build the relocated bytes: a fresh header frame plus the untouched body.
 * @param {Buffer} raw - complete log bytes.
 * @param {string} filename - artifact filename.
 * @param {Record<string, unknown>} header - the stored header to encode.
 * @returns {Buffer} relocated log bytes.
 */
export function rewriteLog(raw, filename, header) {
  const line = `${JSON.stringify(header)}\n`
  if (filename.endsWith('.zstd')) {
    const { frames } = scanZstdFrames(raw, 1)
    if (frames.length === 0) throw new Error('empty or header-less Zstandard session log')
    const frame = zstdCompressSync(Buffer.from(line, 'utf8'), CHECKSUM_OPTIONS)
    return Buffer.concat([frame, raw.subarray(frames[0].end)])
  }
  const newline = raw.indexOf(10)
  if (newline < 0) throw new Error('empty or header-less session log')
  return Buffer.concat([Buffer.from(line, 'utf8'), raw.subarray(newline + 1)])
}

/**
 * Assert that a frame's plaintext is exactly one header line.
 * @param {Buffer} plaintext - decompressed first frame.
 */
export function assertHeaderFrame(plaintext) {
  if (plaintext.length === 0 || plaintext.indexOf(10) !== plaintext.length - 1) {
    throw new Error('corrupt session log: first frame is not exactly one header line')
  }
}

/**
 * Whether a path exists.
 * @param {string} path - filesystem path.
 * @returns {Promise<boolean>} true when `stat` succeeds.
 */
export async function exists(path) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

/**
 * Write bytes atomically: temp file, fsync, rename, directory fsync.
 * @param {string} finalPath - destination path; must not already hold a file.
 * @param {Buffer} bytes - content to publish.
 */
export async function writeFileAtomic(finalPath, bytes) {
  await mkdir(dirname(finalPath), { recursive: true, mode: 0o700 })
  const tmp = `${finalPath}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await open(tmp, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(tmp, finalPath)
  try {
    const dir = await open(dirname(finalPath), 'r')
    try {
      await dir.sync()
    } finally {
      await dir.close()
    }
  } catch {
    /* Directory fsync is unavailable on some platforms; the rename already happened. */
  }
}

/**
 * Read a stored log and produce the relocated content for a new cwd.
 * @param {string} logPath - current log path.
 * @param {string} sessionId - expected session id.
 * @param {string} cwd - header's new working directory.
 * @returns {Promise<{ raw: Buffer, header: Record<string, unknown>, bytes: Buffer, filename: string }>}
 */
export async function prepareRelocatedLog(logPath, sessionId, cwd) {
  const raw = await readFile(logPath)
  const filename = basename(logPath)
  const { header } = readStoredLog(raw, filename)
  if (header.id !== sessionId) {
    throw new Error(`stored header names '${String(header.id)}', expected '${sessionId}'`)
  }
  const next = { ...header, cwd }
  return { raw, header: next, bytes: rewriteLog(raw, filename, next), filename }
}
