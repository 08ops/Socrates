/**
 * Files the page reads itself (books, exported notes) arrive disguised: every byte XORed with KEY, so Edge or a
 * download manager like IDM can't recognise a PDF and swallow it (see backend/app/services/transport.py).
 */
const KEY = 0xa5

function unscramble(buffer: ArrayBuffer): Uint8Array {
  const bytes = new Uint8Array(buffer)
  // Four bytes at a time for speed (a big textbook is tens of MB), then the last few one by one.
  const words = new Uint32Array(buffer, 0, Math.floor(buffer.byteLength / 4))
  const key4 = (KEY * 0x01010101) >>> 0
  for (let i = 0; i < words.length; i++) words[i] ^= key4
  for (let i = words.length * 4; i < bytes.length; i++) bytes[i] ^= KEY
  return bytes
}

/** Fetch a disguised file and return its real bytes. */
export async function fetchFile(url: string, init?: RequestInit): Promise<Uint8Array> {
  const res = await fetch(url, init)
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const body = await res.json()
      if (body?.detail) msg = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
    } catch {
      /* not JSON */
    }
    throw new Error(msg)
  }
  const buffer = await res.arrayBuffer()
  if (!buffer.byteLength) throw new Error(`The file came back empty (${res.status}). A download manager may have taken it.`)
  return unscramble(buffer)
}
