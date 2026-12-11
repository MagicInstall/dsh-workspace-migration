/**
 * Session storage path derivation, mirroring the installed JSONL backend.
 *
 * The backend owns this layout: `<root>/<projectKey(cwd)>/<encodeSegment(id)>/
 * session.v<version>.jsonl[.zstd]`. Workspace membership is validated against
 * the header's cwd, so a moved session must live under the project directory
 * its new header names.
 */

/**
 * Encode one path segment the way the JSONL backend encodes session ids.
 * @param {string} raw - segment to encode.
 * @returns {string} filesystem-safe segment.
 */
export function encodeSegment(raw) {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

/**
 * Build the readable project directory key for a working directory.
 * @param {string} cwd - session working directory.
 * @returns {string} single filesystem-safe project directory name.
 */
export function projectKey(cwd) {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/**
 * Recover the persistence root from one stored log path.
 * @param {string} logPath - `<root>/<project>/<session>/session.vN.jsonl[.zstd]`.
 * @param {(p: string) => string} dirname - path.dirname.
 * @returns {string} the persistence root.
 */
export function rootOfLog(logPath, dirname) {
  return dirname(dirname(dirname(logPath)))
}

/**
 * Build a stored log path for the same generation file under another cwd.
 * @param {string} logPath - the session's current log path.
 * @param {string} cwd - the header's new working directory.
 * @param {string} sessionId - the session id.
 * @param {(p: string) => string} dirname - path.dirname.
 * @param {(a: string, b: string, ...rest: string[]) => string} join - path.join.
 * @param {(p: string) => string} basename - path.basename.
 * @returns {string} the relocated log path.
 */
export function relocatedLogPath(logPath, cwd, sessionId, dirname, join, basename) {
  return join(rootOfLog(logPath, dirname), projectKey(cwd), encodeSegment(sessionId), basename(logPath))
}

/**
 * Whether one path equals or sits below another directory path.
 * @param {string} candidate - path to test.
 * @param {string} parent - directory path.
 * @returns {boolean} true for the directory itself or a descendant.
 */
export function isInsideOrEqual(candidate, parent) {
  if (candidate === parent) return true
  const base = parent.endsWith('/') ? parent : `${parent}/`
  return candidate.startsWith(base)
}
