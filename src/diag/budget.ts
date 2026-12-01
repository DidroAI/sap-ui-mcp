/**
 * What reading one DIAG message may cost, all its layers together: the bytes
 * decompressed (the message, the tables of its RFC calls, the calls inside
 * those) and the objects made of them (items, RFC fields, table rows, data
 * provider cells, screen elements, columns and cells).
 *
 * In the captures a message unpacks to at most 340 KB and makes at most
 * 5,300 objects. Without a bound, a small one (from a hostile server,
 * from anyone on an unencrypted line, or from any local process through the
 * router) could unpack to gigabytes, or to millions of one-byte rows, and
 * the process that relays every SAP GUI session would run out of memory.
 * What would go over is not read, with a note; the relay forwards the bytes
 * as they came either way.
 */

/** The most bytes decompressed while reading one message, every block of it together: what an uncompressed frame may hold (MAX_FRAME). */
export const MAX_UNPACKED = 8 << 20;
/** The most objects made while reading one message (about 100 bytes each, a screen element a few hundred). */
export const MAX_OBJECTS = 1 << 18;
/** Said of what is not read because the budget is spent. */
export const OVER = `more than one message may make (${MAX_OBJECTS} parts)`;

export class Budget {
  /** Bytes still to decompress. */
  bytes = MAX_UNPACKED;
  /** Objects still to make. */
  objects = MAX_OBJECTS;

  /** Takes `n` objects. False, and nothing taken, when fewer are left. */
  take(n: number): boolean {
    if (!(n <= this.objects)) return false;
    this.objects -= n;
    return true;
  }

  /** Takes `n` bytes to decompress. False, and nothing taken, when fewer are left. */
  unpack(n: number): boolean {
    if (!(n <= this.bytes)) return false;
    this.bytes -= n;
    return true;
  }
}
