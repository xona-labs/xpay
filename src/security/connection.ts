/**
 * Which key exchange does this machine really use when it talks to Xona?
 *
 * Opens a normal TLS connection with the runtime's defaults (no forced groups)
 * and reads the group the server picked out of its ServerHello, which is sent
 * in the clear. Node's own getEphemeralKeyInfo() does not report post-quantum
 * groups on every version, so it cannot be relied on here.
 */

import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { Duplex } from "node:stream";

/** Hosts xPay itself talks to: catalog/payments and the RPC proxy. */
export const XONA_HOSTS = ["api.xona-agent.com", "rpc.xona-agent.com"];

/** Hybrid ML-KEM groups (IANA TLS supported groups). */
const PQ_GROUPS: Record<number, string> = {
  0x11eb: "SecP256r1MLKEM768",
  0x11ec: "X25519MLKEM768",
  0x11ed: "SecP384r1MLKEM1024",
};

export interface ConnectionCheck {
  host: string;
  /** undefined when the connection could not be checked. */
  postQuantum?: boolean;
  /** Post-quantum group name, when one was used. */
  group?: string;
  error?: string;
}

export async function checkConnections(
  hosts: string[] = XONA_HOSTS,
  timeoutMs = 8000,
): Promise<ConnectionCheck[]> {
  return Promise.all(
    hosts.map(async (host): Promise<ConnectionCheck> => {
      try {
        const id = serverHelloGroup(await captureServerHello(host, timeoutMs));
        // No key_share means TLS 1.2 or older, which has no post-quantum groups.
        const group = id === undefined ? undefined : PQ_GROUPS[id];
        return { host, postQuantum: group !== undefined, ...(group ? { group } : {}) };
      } catch (err) {
        return { host, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}

/** Resolves once TLS is up (so the certificate was verified too). */
function captureServerHello(host: string, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const raw: Socket = netConnect({ host, port: 443 });
    const tap = new Duplex({
      read: () => void raw.resume(),
      write: (chunk, _enc, cb) => void raw.write(chunk, cb),
      final: (cb) => void raw.end(cb),
    });
    const finish = (err?: Error) => {
      clearTimeout(timer);
      tls.destroy();
      raw.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks));
    };
    raw.on("data", (chunk: Buffer) => {
      if (size < 16_384) {
        chunks.push(chunk);
        size += chunk.length;
      }
      if (!tap.push(chunk)) raw.pause();
    });
    raw.on("end", () => tap.push(null));
    raw.on("error", finish);
    const timer = setTimeout(() => finish(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
    const tls = tlsConnect({ socket: tap, servername: host }, () => finish());
    tls.on("error", finish);
  });
}

/**
 * Named group from the ServerHello key_share extension, or undefined if there
 * is none. Throws if the bytes are not a ServerHello.
 */
export function serverHelloGroup(buf: Buffer): number | undefined {
  // record header (5) + handshake header (4) + version (2) + random (32)
  if (buf.length < 44 || buf[0] !== 0x16 || buf[5] !== 0x02) throw new Error("no TLS ServerHello");
  let at = 43;
  at += 1 + buf[at]!; // session id
  at += 3; // cipher suite + compression
  if (at + 2 > buf.length) return undefined;
  const end = Math.min(at + 2 + buf.readUInt16BE(at), buf.length);
  at += 2;
  while (at + 4 <= end) {
    const type = buf.readUInt16BE(at);
    const len = buf.readUInt16BE(at + 2);
    if (type === 0x0033 && at + 6 <= end) return buf.readUInt16BE(at + 4);
    at += 4 + len;
  }
  return undefined;
}
