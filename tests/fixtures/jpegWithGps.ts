/**
 * A JPEG with an EXIF block (little-endian): IFD0 holds Orientation (6) and a pointer to a GPS directory with
 * GPSLatitudeRef 'N' (inline) and GPSLatitude (three rationals, stored out of line).
 */
export function jpegWithGps(): { bytes: Uint8Array<ArrayBuffer>; latitudeAt: number; orientationAt: number } {
  const tiff: number[] = []
  const u16 = (value: number) => tiff.push(value & 0xff, (value >> 8) & 0xff)
  const u32 = (value: number) => tiff.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff)
  tiff.push(0x49, 0x49) // II
  u16(42)
  u32(8) // IFD0 at 8
  // IFD0: 2 entries.
  u16(2)
  u16(0x0112); u16(3); u32(1); u16(6); u16(0) // Orientation = 6
  const orientationAt = tiff.length - 4
  u16(0x8825); u16(4); u32(1); u32(38) // GPS IFD at 38
  u32(0) // next IFD
  // GPS IFD at 38: 2 entries.
  u16(2)
  u16(0x0001); u16(2); u32(2); tiff.push(0x4e, 0, 0, 0) // GPSLatitudeRef 'N'
  u16(0x0002); u16(5); u32(3); u32(68) // GPSLatitude at 68
  u32(0)
  // Latitude at 68: 3 rationals.
  for (const value of [52, 1, 31, 1, 7, 1]) u32(value)
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
  const length = exif.length + 2
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 0xff, ...exif, 0xff, 0xda, 0, 2, 0xff, 0xd9])
  const tiffAt = 4 + 2 + 6
  return { bytes, latitudeAt: tiffAt + 68, orientationAt: tiffAt + orientationAt }
}

/**
 * `jpegWithGps` with APP2 segments before its EXIF, one per length given (each segment's length field, 2 to 65535), as
 * an ICC profile or a camera's own blocks can come first: the EXIF and its location then start far into the file.
 */
export function jpegWithGpsAfter(lengths: readonly number[]): { bytes: Uint8Array<ArrayBuffer>; latitudeAt: number; orientationAt: number } {
  const { bytes, latitudeAt, orientationAt } = jpegWithGps()
  const padding = lengths.reduce((sum, length) => sum + 2 + length, 0)
  const out = new Uint8Array(bytes.length + padding)
  out.set([0xff, 0xd8])
  let at = 2
  for (const length of lengths) {
    out.set([0xff, 0xe2, length >> 8, length & 0xff], at)
    out.fill(0x5a, at + 4, at + 2 + length)
    at += 2 + length
  }
  out.set(bytes.subarray(2), at)
  return { bytes: out, latitudeAt: latitudeAt + padding, orientationAt: orientationAt + padding }
}
