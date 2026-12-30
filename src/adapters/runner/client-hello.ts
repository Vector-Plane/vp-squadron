// Reads the server name from the first TLS message of a client, without opening
// TLS. The rules are strict: anything ambiguous could be read differently by
// the server, so it is refused.
export type HelloRefusal =
  | "NOT_TLS"
  | "TLS_MALFORMED"
  | "TLS_INCOMPLETE"
  | "TLS_NAME"
  | "TLS_HIDDEN_NAME";
export const maxHelloBytes = 16384;
// Each new piece is read from the start again, so tiny records cost time.
const maxHelloRecords = 32;

const handshake = 22;
const clientHello = 1;
const serverName = 0;
// Encrypted Client Hello and its predecessor. The visible name may be false.
const hidden = [0xfe0d, 0xffce];

class Malformed extends Error {}
class Reader {
  #at = 0;
  constructor(private readonly data: Buffer) {}
  get done() {
    return this.#at === this.data.length;
  }
  take(length: number) {
    if (this.#at + length > this.data.length) throw new Malformed();
    return this.data.subarray(this.#at, (this.#at += length));
  }
  number(bytes: number) {
    return this.take(bytes).readUIntBE(0, bytes);
  }
  // A vector: its length in `bytes` bytes, then its content.
  vector(bytes: number) {
    return new Reader(this.take(this.number(bytes)));
  }
  text() {
    return this.take(this.data.length - this.#at).toString("latin1");
  }
}

function nameOf(hello: Reader): string | HelloRefusal | null {
  hello.take(2 + 32); // Version and random.
  hello.vector(1); // Session.
  hello.vector(2); // Cipher suites.
  hello.vector(1); // Compression methods.
  if (hello.done) return null;
  const extensions = hello.vector(2);
  if (!hello.done) throw new Malformed();
  const seen = new Set<number>();
  let name: string | null = null;
  while (!extensions.done) {
    const type = extensions.number(2);
    const content = extensions.vector(2);
    if (seen.has(type)) throw new Malformed();
    seen.add(type);
    if (hidden.includes(type)) return "TLS_HIDDEN_NAME";
    if (type !== serverName) continue;
    const names = content.vector(2);
    // Exactly one name, and of the only defined type.
    if (names.number(1) !== 0) throw new Malformed();
    name = names.vector(2).text();
    if (!names.done || !content.done) throw new Malformed();
  }
  return name;
}

// Returns null when the message names `host`, a refusal, or the total number of
// bytes that is needed to go on.
export function checkHello(
  data: Buffer,
  host: string,
): HelloRefusal | number | null {
  const parts: Buffer[] = [];
  let size = 0;
  for (let at = 0; ;) {
    if (data.length > at && data[at] !== handshake)
      return at ? "TLS_MALFORMED" : "NOT_TLS";
    if (data.length < at + 5) return at + 5;
    const length = data.readUInt16BE(at + 3);
    if (data[at + 1] !== 3 || !length || parts.length === maxHelloRecords)
      return "TLS_MALFORMED";
    const end = at + 5 + length;
    if (data.length < end) return end;
    parts.push(data.subarray(at + 5, end));
    size += length;
    at = end;
    if (size < 4) continue;
    const start = Buffer.concat(parts.slice(0, 4));
    if (start[0] !== clientHello) return "TLS_MALFORMED";
    const total = 4 + start.readUIntBE(1, 3);
    if (total > maxHelloBytes || size > total) return "TLS_MALFORMED";
    if (size < total) continue;
    try {
      const name = nameOf(new Reader(Buffer.concat(parts).subarray(4)));
      if (name === "TLS_HIDDEN_NAME") return name;
      return name?.toLowerCase() === host ? null : "TLS_NAME";
    } catch (error) {
      if (error instanceof Malformed) return "TLS_MALFORMED";
      throw error;
    }
  }
}
