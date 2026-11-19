// Float32Array <-> BLOB helpers for raw_code_chunk.vector (SEMRET-003).
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { encodeVector, decodeVector } from '../../../src/shared/vectorBlob.js';

describe('vectorBlob', () => {
  it('round-trips a Float32Array bit for bit, including special values', () => {
    const v = new Float32Array([0, -0, 1, -1, 0.1, 3.4028234663852886e38, 1.401298464324817e-45, Infinity, -Infinity, NaN]);
    const blob = encodeVector(v);
    expect(Buffer.isBuffer(blob)).toBe(true);
    expect(blob.byteLength).toBe(v.length * 4);
    const back = decodeVector(blob);
    expect(back).toBeInstanceOf(Float32Array);
    expect(new Uint8Array(back.buffer, back.byteOffset, back.byteLength)).toEqual(new Uint8Array(v.buffer));
  });

  it('round-trips a 768-dimension vector through SQLite', () => {
    const v = new Float32Array(768);
    for (let i = 0; i < v.length; i++) v[i] = Math.sin(i) / (i + 1);
    const db = new Database(':memory:');
    try {
      db.exec('CREATE TABLE t (v BLOB NOT NULL)');
      db.prepare('INSERT INTO t (v) VALUES (?)').run(encodeVector(v));
      const blob = db.prepare('SELECT v FROM t').get().v;
      expect(blob.byteLength).toBe(3072);
      expect(Array.from(decodeVector(blob, 768))).toEqual(Array.from(v));
    } finally {
      db.close();
    }
  });

  it('stores little-endian float32', () => {
    expect([...encodeVector(new Float32Array([1]))]).toEqual([0x00, 0x00, 0x80, 0x3f]);
  });

  it('accepts a plain number array and a view into a larger buffer', () => {
    expect(Array.from(decodeVector(encodeVector([0.5, -2])))).toEqual([0.5, -2]);
    const big = new Float32Array([9, 1, 2, 9]);
    const view = big.subarray(1, 3);
    expect(Array.from(decodeVector(encodeVector(view)))).toEqual([1, 2]);
  });

  it('decodes from an unaligned buffer slice into an independent copy', () => {
    const raw = Buffer.alloc(9);
    Buffer.from(encodeVector(new Float32Array([1.5, -7.25]))).copy(raw, 1);
    const blob = raw.subarray(1);
    const out = decodeVector(blob);
    expect(Array.from(out)).toEqual([1.5, -7.25]);
    raw.fill(0);
    expect(Array.from(out)).toEqual([1.5, -7.25]);
  });

  it('rejects a BLOB whose size is not a whole number of floats or not the expected dimensions', () => {
    expect(() => decodeVector(Buffer.alloc(5))).toThrow(/multiple of 4/);
    expect(() => decodeVector(Buffer.alloc(8), 3)).toThrow(/dimensions/);
  });
});
