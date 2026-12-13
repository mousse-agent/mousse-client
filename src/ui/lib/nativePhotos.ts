// Native photo sources for the composer's Attach sheet. On iOS the camera and the photo library open through
// @capacitor/camera, so each row goes straight to its source and the camera file does not stay on the phone. On Android
// both are the system's own (the camera through a file input), which hand over the original file.
// In a browser these return undefined and the composer uses its file inputs instead.
import { Capacitor } from '@capacitor/core'

/**
 * Which sources open natively here. `videoChoice`: the app's camera records either a photo or a video only when asked
 * for one of them (Android: the system's file chooser starts the video camera for a video-capable input), so the
 * composer asks which first.
 */
export function nativePhotoSources(): { camera: boolean; library: boolean; videoChoice?: boolean } {
  const native = Capacitor.isNativePlatform()
  const platform = Capacitor.getPlatform()
  // On Android the camera is the system camera through a file input: it hands over the camera app's own JPEG, as
  // taken (full size, with its EXIF). The camera plugin would decode it and save it again at quality 90 without EXIF.
  return { camera: native && platform === 'ios', library: native && platform === 'ios', videoChoice: native && platform === 'android' }
}

/** A dismissed camera or picker is not an error. */
export function photoCancelled(error: unknown): boolean {
  return /cancel/i.test(error instanceof Error ? error.message : String(error))
}

/** The plugin's base64 as a file: decoded natively (a `data:` URL read as a blob), not a character at a time. */
async function fromBase64(data: string, name: string, type: string): Promise<File> {
  try {
    const blob = await (await fetch(`data:${type};base64,${data}`)).blob()
    return new File([blob], name, { type })
  } catch {
    const binary = atob(data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return new File([bytes], name, { type })
  }
}

/**
 * Takes one photo with the camera. Base64 result: the plugin reads the picture and deletes the file it wrote
 * (it saves nothing to the gallery). Rejects when the person closes the camera.
 */
export async function takePhoto(): Promise<File> {
  const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera')
  const photo = await Camera.getPhoto({ source: CameraSource.Camera, resultType: CameraResultType.Base64, quality: 90, correctOrientation: true, saveToGallery: false })
  if (!photo.base64String) throw new Error('The photo could not be read.')
  const format = photo.format === 'png' ? 'png' : 'jpeg'
  return await fromBase64(photo.base64String, `photo-${Date.now()}.${format === 'png' ? 'png' : 'jpg'}`, `image/${format}`)
}

/** Picks up to `limit` pictures from the photo library; the plugin's copies live in the app's temporary folder. */
export async function pickPhotos(limit: number): Promise<File[]> {
  const { Camera } = await import('@capacitor/camera')
  const { photos } = await Camera.pickImages({ limit, quality: 90, correctOrientation: true })
  return Promise.all(photos.slice(0, limit).map(async (photo, index) => {
    const blob = await (await fetch(photo.webPath)).blob()
    const format = photo.format === 'png' ? 'png' : 'jpeg'
    return new File([blob], `photo-${Date.now()}-${index + 1}.${format === 'png' ? 'png' : 'jpg'}`, { type: blob.type || `image/${format}` })
  }))
}
