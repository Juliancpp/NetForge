const typedArrayPrototype = Object.getPrototypeOf(
  Uint8Array.prototype,
) as object;
const typedArrayNameGetter = Object.getOwnPropertyDescriptor(
  typedArrayPrototype,
  Symbol.toStringTag,
)?.get;

/**
 * Recognize Uint8Array views across JavaScript realms without accepting other
 * typed arrays, DataView, plain arrays, or objects spoofing only toStringTag.
 *
 * The original view is returned to callers unchanged, so byteOffset and
 * byteLength remain authoritative for subarrays.
 */
export function isUint8Array(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) &&
    typedArrayNameGetter?.call(value) === "Uint8Array"
  );
}
