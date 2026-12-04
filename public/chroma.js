// Green screen maths shared by the monitor preview and its tests. No DOM here.
/**
 * Make the key colour transparent in RGBA pixels (in place). Works in the colour plane (U, V of BT.601), so shadows
 * and highlights of the same green are removed too; returns how many pixels became fully transparent.
 */
export function keyPixels(data, key = '#00ff00', similarity = 0.3, blend = 0.08) {
  const uv = (r, g, b) => [-0.169 * r - 0.331 * g + 0.5 * b, 0.5 * r - 0.419 * g - 0.081 * b];
  const n = parseInt(String(key).replace('#', ''), 16), [ku, kv] = uv((n >> 16) & 255, (n >> 8) & 255, n & 255);
  let cleared = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [u, v] = uv(data[i], data[i + 1], data[i + 2]);
    const diff = Math.sqrt(((u - ku) ** 2 + (v - kv) ** 2) / (255 * 255 * 2));
    if (diff < similarity) { data[i + 3] = 0; cleared++; } else if (blend > 0 && diff < similarity + blend) data[i + 3] = Math.round(data[i + 3] * (diff - similarity) / blend);
  }
  return cleared;
}
