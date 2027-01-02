import { describe, expect, test, vi } from 'vitest'

vi.mock('../alert', () => ({ alertError: vi.fn() }))
vi.mock('../globalApi.svelte', () => ({ globalFetch: vi.fn(), readImage: vi.fn() }))
vi.mock('../kei/kei', () => ({ keiServerURL: '' }))
vi.mock('../storage/database.svelte', () => ({ getDatabase: vi.fn() }))
vi.mock('../stores.svelte', () => ({ CharEmotion: { set: vi.fn() } }))
vi.mock('./processzip', () => ({ processZip: vi.fn() }))
vi.mock('./request/request', () => ({ requestChatData: vi.fn() }))

import { applyImageOrientation, generateAIImage } from './stableDiff'
import { getDatabase } from '../storage/database.svelte'
import { globalFetch, readImage } from '../globalApi.svelte'
import { processZip } from './processzip'

test('character reference mode without an avatar generates without waiting on an empty image', async () => {
  vi.mocked(getDatabase).mockReturnValue({
    sdProvider: 'novelai',
    NAIImgUrl: 'https://example.test/generate',
    NAIImgModel: 'nai-diffusion-4-5-full',
    NAIImgConfig: { width: 768, height: 1024, reference_mode: 'character' }
  } as ReturnType<typeof getDatabase>)
  vi.mocked(globalFetch).mockResolvedValue({ ok: true, data: new Uint8Array() } as Awaited<ReturnType<typeof globalFetch>>)
  vi.mocked(processZip).mockResolvedValue('data:image/png;base64,AA==')
  const result = await generateAIImage('test', { image: '' } as Parameters<typeof generateAIImage>[1], '', 'inlay')
  expect(result).toBe('data:image/png;base64,AA==')
  expect(readImage).not.toHaveBeenCalled()
  expect(globalFetch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    body: expect.objectContaining({ parameters: expect.objectContaining({ director_reference_images: [] }) })
  }))
})

describe('applyImageOrientation', () => {
  test('keeps configured dimensions without an orientation', () => {
    expect(applyImageOrientation(1024, 640)).toEqual({ height: 640, width: 1024 })
  })

  test('places the longer edge on the width for landscape', () => {
    expect(applyImageOrientation(640, 1024, 'landscape')).toEqual({ height: 640, width: 1024 })
  })

  test('places the longer edge on the height for portrait', () => {
    expect(applyImageOrientation(1024, 640, 'portrait')).toEqual({ height: 1024, width: 640 })
  })
})
