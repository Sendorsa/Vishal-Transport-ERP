/**
 * A minimal, read-only .xlsx reader (EMI import, owner 5 Dec 2026): one worksheet by name, columns A … `lastColumn`
 * only, every cell's stored value exactly as Excel saved it (`raw`: the <v> text, so long account numbers keep every
 * digit), its type and its formula text when the cell holds one. No dependency: the workbook is a ZIP read with the
 * platform's DecompressionStream (browsers and Node 18+). Nothing is evaluated or recalculated — a formula's value is the
 * one Excel cached. Styles are not read (dates typed as text stay text; date serials stay numbers).
 */

export interface XlsxCell {
  /** "A1"-style reference. */
  ref: string
  col: string
  row: number
  /** The stored value as text (shared / inline strings resolved); null for an empty cell. */
  raw: string | null
  /** n = number, s = text, b = boolean, e = error. */
  type: "n" | "s" | "b" | "e"
  /** The formula, with its leading "=", when the cell holds one. */
  formula: string | null
}

export class XlsxError extends Error {}

const dec = new TextDecoder()

/** ZIP central directory → each entry's bytes (stored or deflated). */
async function unzip(bytes: Uint8Array): Promise<Map<string, () => Promise<Uint8Array>>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  if (eocd < 0) throw new XlsxError("This file isn't an Excel workbook (.xlsx).")
  const count = view.getUint16(eocd + 10, true)
  let p = view.getUint32(eocd + 16, true)
  const out = new Map<string, () => Promise<Uint8Array>>()
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new XlsxError("The workbook's file list is damaged.")
    const method = view.getUint16(p + 10, true)
    const size = view.getUint32(p + 20, true)
    const nameLen = view.getUint16(p + 28, true)
    const extraLen = view.getUint16(p + 30, true)
    const commentLen = view.getUint16(p + 32, true)
    const local = view.getUint32(p + 42, true)
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen))
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const data = bytes.subarray(start, start + size)
    out.set(name, async () => {
      if (method === 0) return data
      if (method !== 8) throw new XlsxError(`Unsupported compression in ${name}.`)
      const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"))
      return new Uint8Array(await new Response(stream).arrayBuffer())
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()]
  )
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null
/** The text of every <t> inside a fragment (rich text runs joined), entities decoded. */
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1])).join("")

/** Column letters → 1-based number (A = 1, N = 14). */
export const colNumber = (col: string) => [...col.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)

/**
 * The cells of one worksheet, columns A … `lastColumn` (inclusive), keyed by row number then column letters. A sheet
 * that doesn't exist is an error naming the sheets the workbook has.
 */
export async function readSheet(bytes: Uint8Array, sheetName: string, lastColumn: string): Promise<{ sheets: string[]; rows: Map<number, Map<string, XlsxCell>> }> {
  const files = await unzip(bytes)
  const part = async (name: string) => {
    const f = files.get(name)
    return f ? dec.decode(await f()) : null
  }
  const workbook = await part("xl/workbook.xml")
  const rels = await part("xl/_rels/workbook.xml.rels")
  if (!workbook || !rels) throw new XlsxError("This file isn't an Excel workbook (.xlsx).")
  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({ name: unescape(attr(m[0], "name") ?? ""), rid: attr(m[0], "r:id") }))
  const sheet = sheets.find((s) => s.name === sheetName)
  if (!sheet) throw new XlsxError(`The workbook has no “${sheetName}” sheet (it has: ${sheets.map((s) => s.name).join(", ")}).`)
  const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => attr(r, "Id") === sheet.rid)
  const target = rel ? attr(rel, "Target") : null
  if (!target) throw new XlsxError(`The “${sheetName}” sheet can't be found inside the workbook.`)
  const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`
  const xml = await part(path)
  if (!xml) throw new XlsxError(`The “${sheetName}” sheet can't be read.`)
  const sharedXml = await part("xl/sharedStrings.xml")
  const shared = sharedXml ? [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1])) : []

  const last = colNumber(lastColumn)
  const rows = new Map<number, Map<string, XlsxCell>>()
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = attr(m[1], "r")
    const at = ref?.match(/^([A-Z]+)(\d+)$/)
    if (!ref || !at || colNumber(at[1]) > last) continue // only columns A … lastColumn are read
    const t = attr(m[1], "t")
    const body = m[2] ?? ""
    const f = body.match(/<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/)
    const v = body.match(/<v>([\s\S]*?)<\/v>/)
    let raw: string | null = v ? unescape(v[1]) : null
    let type: XlsxCell["type"] = "n"
    if (t === "s") {
      raw = raw === null ? null : (shared[Number(raw)] ?? null)
      type = "s"
    } else if (t === "inlineStr") {
      raw = texts(body)
      type = "s"
    } else if (t === "str") type = "s"
    else if (t === "b") type = "b"
    else if (t === "e") type = "e"
    const cell: XlsxCell = { ref, col: at[1], row: Number(at[2]), raw, type, formula: f ? `=${unescape(f[1])}` : null }
    if (cell.raw === null && !cell.formula) continue
    if (!rows.has(cell.row)) rows.set(cell.row, new Map())
    rows.get(cell.row)!.set(cell.col, cell)
  }
  return { sheets: sheets.map((s) => s.name), rows }
}
