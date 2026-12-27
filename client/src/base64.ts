export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  // Por trozos: fromCharCode no admite millones de argumentos.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
