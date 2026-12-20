import { describe, expect, it, vi } from 'vitest'
import { avatarSize, prepareAvatar, type DecodedPicture, type PictureTools } from '../../src/plus/avatarImage'

function tools(picture: DecodedPicture | Error, type = 'image/webp') {
  const encode = vi.fn(async (_picture: DecodedPicture, width: number, height: number) => new Blob([`${width}x${height}`], { type }))
  const decode = vi.fn(async () => {
    if (picture instanceof Error) throw picture
    return picture
  })
  return { decode, encode } satisfies PictureTools
}

describe('a picture made small before it goes up', () => {
  it('scales the long side to at most 1024 pixels, never up', () => {
    expect(avatarSize(4032, 3024)).toEqual({ width: 1024, height: 768 })
    expect(avatarSize(3024, 4032)).toEqual({ width: 768, height: 1024 })
    expect(avatarSize(8000, 10)).toEqual({ width: 1024, height: 1 })
    expect(avatarSize(640, 480)).toEqual({ width: 640, height: 480 })
  })

  it('sends the re-encoded picture, not the original bytes', async () => {
    const close = vi.fn()
    const camera = tools({ width: 4032, height: 3024, close })
    const original = new Blob([new Uint8Array(12 * 1024 * 1024)], { type: 'image/jpeg' })
    const small = await prepareAvatar(original, camera)
    expect(camera.encode).toHaveBeenCalledWith(expect.anything(), 1024, 768)
    expect(small).not.toBe(original)
    expect(small.type).toBe('image/webp')
    expect(await small.text()).toBe('1024x768')
    expect(close).toHaveBeenCalled()
  })

  it('takes any picture the phone can decode, and refuses only one it can’t', async () => {
    const heic = new Blob(['ftypheic'], { type: 'image/heic' })
    await expect(prepareAvatar(heic, tools({ width: 300, height: 200 }, 'image/jpeg'))).resolves.toHaveProperty('type', 'image/jpeg')
    await expect(prepareAvatar(new Blob(['not a picture']), tools(new Error('decode')))).rejects.toMatchObject({ code: 'avatar_decode' })
    await expect(prepareAvatar(new Blob(['x']), tools({ width: 0, height: 0 }))).rejects.toMatchObject({ code: 'avatar_decode' })
  })
})
