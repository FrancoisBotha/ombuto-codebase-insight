// Float32Array <-> BLOB for raw_code_chunk.vector (SEMRET-003, epic 16).
//
// The stored format is little-endian float32, `dimensions` values, no header
// (768 x 4 = 3,072 bytes for jina-embeddings-v2-base-code). Encoding and
// decoding copy the bytes unchanged, so every value (including -0, NaN
// payloads and subnormals) round-trips exactly.
//
// Pure module: used by the pipeline worker (writes) and Ask (reads).

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * @param {Float32Array | ArrayLike<number>} vector
 * @returns {Buffer}  a new Buffer of vector.length * 4 bytes
 */
export function encodeVector(vector) {
  const f32 = vector instanceof Float32Array ? vector : Float32Array.from(vector);
  if (LITTLE_ENDIAN) {
    return Buffer.from(new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength));
  }
  const out = Buffer.alloc(f32.length * 4);
  for (let i = 0; i < f32.length; i++) out.writeFloatLE(f32[i], i * 4);
  return out;
}

/**
 * @param {Uint8Array} blob  a BLOB value as better-sqlite3 returns it (a Buffer)
 * @param {number} [dimensions]  when given, the BLOB must hold exactly this many values
 * @returns {Float32Array}  an independent copy
 */
export function decodeVector(blob, dimensions) {
  if (!(blob instanceof Uint8Array)) throw new TypeError('vectorBlob: expected a Buffer or Uint8Array');
  if (blob.byteLength % 4 !== 0) {
    throw new RangeError(`vectorBlob: BLOB size ${blob.byteLength} is not a multiple of 4`);
  }
  const n = blob.byteLength / 4;
  if (dimensions !== undefined && n !== dimensions) {
    throw new RangeError(`vectorBlob: BLOB holds ${n} values, expected ${dimensions} dimensions`);
  }
  const out = new Float32Array(n);
  if (LITTLE_ENDIAN) {
    // Copying bytes (not floats) avoids alignment limits and keeps NaN bits.
    new Uint8Array(out.buffer).set(blob);
    return out;
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}
