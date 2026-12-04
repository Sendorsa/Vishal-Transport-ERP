/**
 * A minimal ZIP writer for the browser (Settings → Data → Export Complete Database (CSV)): files are STORED (no
 * compression), names are UTF-8, every entry carries its CRC-32 — readable by every unzip tool and operating system.
 * ponytail: stored, not deflated, and no ZIP64 — refuses past 65,535 files or 4 GB (use the JSON backup then); add
 * deflate (CompressionStream "deflate-raw") or ZIP64 if exports ever get that large.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(bytes: Uint8Array) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const LIMIT = 0xffffffff

/** The ZIP as chunks (for a Blob without one more copy). `when` = the entries' modification time (UTC). */
export function zipStored(files: { name: string; data: Uint8Array }[], when: Date): Uint8Array<ArrayBuffer>[] {
  if (files.length > 0xffff) throw new Error(`Too many files for one ZIP (${files.length}). Use the JSON backup.`)
  const time = (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | Math.floor(when.getUTCSeconds() / 2)
  const date = ((Math.max(when.getUTCFullYear(), 1980) - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate()
  const enc = new TextEncoder()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  const central: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  for (const f of files) {
    const name = enc.encode(f.name)
    const crc = crc32(f.data)
    if (f.data.length >= LIMIT || offset >= LIMIT) throw new Error(`The export is too large for one ZIP (over 4 GB at ${f.name}). Use the JSON backup.`)
    const local = new Uint8Array(30 + name.length)
    const l = new DataView(local.buffer)
    l.setUint32(0, 0x04034b50, true)
    l.setUint16(4, 20, true) // version needed
    l.setUint16(6, 0x0800, true) // UTF-8 names
    l.setUint16(8, 0, true) // stored
    l.setUint16(10, time, true)
    l.setUint16(12, date, true)
    l.setUint32(14, crc, true)
    l.setUint32(18, f.data.length, true)
    l.setUint32(22, f.data.length, true)
    l.setUint16(26, name.length, true)
    local.set(name, 30)
    const dir = new Uint8Array(46 + name.length)
    const d = new DataView(dir.buffer)
    d.setUint32(0, 0x02014b50, true)
    d.setUint16(4, 20, true) // version made by
    d.setUint16(6, 20, true)
    d.setUint16(8, 0x0800, true)
    d.setUint16(10, 0, true)
    d.setUint16(12, time, true)
    d.setUint16(14, date, true)
    d.setUint32(16, crc, true)
    d.setUint32(20, f.data.length, true)
    d.setUint32(24, f.data.length, true)
    d.setUint16(28, name.length, true)
    d.setUint32(42, offset, true)
    dir.set(name, 46)
    chunks.push(local, new Uint8Array(f.data))
    central.push(dir)
    offset += local.length + f.data.length
  }
  const dirSize = central.reduce((n, c) => n + c.length, 0)
  if (offset + dirSize >= LIMIT) throw new Error("The export is too large for one ZIP (over 4 GB). Use the JSON backup.")
  const end = new Uint8Array(22)
  const e = new DataView(end.buffer)
  e.setUint32(0, 0x06054b50, true)
  e.setUint16(8, files.length, true)
  e.setUint16(10, files.length, true)
  e.setUint32(12, dirSize, true)
  e.setUint32(16, offset, true)
  return [...chunks, ...central, end]
}
