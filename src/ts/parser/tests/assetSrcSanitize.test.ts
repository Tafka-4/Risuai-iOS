// @vitest-environment jsdom
// DOMPurify does not support happy-dom. Since 3.4.8 it reads tag names through
// the Node.prototype.nodeName getter, which returns '' on happy-dom elements, so
// every element is stripped (https://github.com/capricorn86/happy-dom/issues/2182).
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mount, unmount } from 'svelte'
import { writable } from 'svelte/store'
import ChatBody from 'src/lib/ChatScreens/ChatBody.svelte'
import { DBState } from '../../stores.svelte'
import { getFileSrc } from '../../globalApi.svelte'
import { ParseMarkdown, trimMarkdown, type simpleCharacterArgument } from '../parser.svelte'

// jsdom has no matchMedia, which platform.ts calls at import time
vi.hoisted(() => {
    window.matchMedia ??= ((query: string) => ({ matches: false, media: query })) as any
})

//#region module mocks

vi.mock(
  import('../../storage/database.svelte'),
  () =>
    ({
      appVer: '1234.5.67',
      getCurrentCharacter: () => DBState.db.characters[0],
      getDatabase: () => ({}),
    } as typeof import('../../storage/database.svelte'))
)

vi.mock(import('../../globalApi.svelte'), () => ({
  aiWatermarkingLawApplies: () => false,
  getFileSrc: vi.fn(async (path: string) => `/sw/img/${path}`),
}))

vi.mock('../../translator/translator', () => ({}))
vi.mock('../../alert', () => ({}))

vi.mock('../../process/modules', () => ({
  getModuleAssets: () => [
    ['노을'.normalize('NFD'), 'sunset', 'webp'],
    ['Forest.png', 'forest', 'png'],
    ['Scenes/Dawn.png', 'dawn', 'png'],
  ],
}))

vi.mock('../../process/scripts', () => ({
  processScriptFull: async (_char: unknown, data: string) => ({ data }),
}))

vi.mock(import('../../stores.svelte'), () => {
  return {
    DBState: {
      db: {
        characters: [
          {
            type: 'character',
            chaId: 'mounted',
            prebuiltAssetStyle: 'dynamic',
            additionalAssets: [['Sun', 'character-sun', 'png'], ['Cat', 'cat', 'png']],
            chatPage: 0,
            chats: [{}],
            defaultVariables: '',
          },
        ],
        globalChatVariables: {},
        assetMaxDifference: 0,
        templateDefaultVariables: '',
      },
    },
    selIdState: {
      selId: 0,
    },
    selectedCharID: writable(0),
  } as typeof import('../../stores.svelte')
})

//#endregion

// On desktop (Tauri) getFileSrc resolves local assets to an asset: URL via
// convertFileSrc (globalApi.svelte.ts getFileSrc). DOMPurify must not strip
// the src of such images while keeping the path in alt, which renders every
// {{img::}}/{{image::}}/{{asset::}}/{{emotion::}} asset as broken text.
const assetUrl =
  'asset://localhost/Users/test/Library/Application%20Support/co.aiclient.risu/assets/pic.png'

describe('asset: image src sanitization', () => {
  it('keeps the src of an img whose URL uses the asset: scheme', () => {
    const out = trimMarkdown(`<img src="${assetUrl}" alt="${assetUrl}">`)
    expect(out).toContain(`src="${assetUrl}"`)
  })

  it('keeps the asset: src through the ParseMarkdown chat entry point', async () => {
    const out = await ParseMarkdown(`<img src="${assetUrl}" alt="${assetUrl}">`, null, 'back')
    expect(out).toContain(`src="${assetUrl}"`)
  })
})

describe('module images in bot content', () => {
  const char: simpleCharacterArgument = { type: 'simple', chaId: 'chat', customscript: [] }

  it('loads a module-only asset in both an image and an embedded stylesheet on first render', async () => {
    const out = await ParseMarkdown(
      '<style>.sky { background-image:url("{{raw:: 노을 }}") }</style><div class="sky">{{img::노을}}</div>',
      char, 'back',
    )
    expect(out).toContain('src="/sw/img/sunset"')
    expect(out).toContain('url("/sw/img/sunset")')
  })

  it('matches an omitted extension and does not reuse another character’s image', async () => {
    const other: simpleCharacterArgument = {
      ...char, chaId: 'other', additionalAssets: [['forest', 'portrait', 'png']],
    }
    expect(await ParseMarkdown('{{img::forest}}', other, 'back')).toContain('src="/sw/img/portrait"')
    expect(await ParseMarkdown('{{img::forest}}', char, 'back')).toContain('src="/sw/img/forest"')
  })
})

describe('chat asset matching', () => {
  const char: simpleCharacterArgument = {
    type: 'simple', chaId: 'test', customscript: [],
    additionalAssets: [['Cat', 'cat', 'png'], ['  ', 'blank', 'png'], ['Clip', 'clip', 'MP4']],
  }

  afterEach(() => {
    DBState.db.assetMaxDifference = 0
    DBState.db.hideAllImages = false
    DBState.db.legacyMediaFindings = false
  })

  it('does not match unrelated short names or swallow a valid tag after an empty one', async () => {
    DBState.db.assetMaxDifference = 4
    const out = await ParseMarkdown('{{img::dog}}{{img:: }}{{img::.png}}{{img::}}{{IMG:: CaT }}', char, 'back')
    expect(out.match(/src="[^"]*"/g)).toEqual(['src="/sw/img/cat"'])
  })

  it('keeps typo tolerance, extension matching and the exact-only setting', async () => {
    DBState.db.assetMaxDifference = 1
    expect(await ParseMarkdown('{{img::for_estt.WEBP}}', char, 'back')).toContain('src="/sw/img/forest"')
    expect(await ParseMarkdown('{{ASSET::clip}}', char, 'back')).toContain('<video')
    DBState.db.legacyMediaFindings = true
    expect(await ParseMarkdown('{{img::forest}}', char, 'back')).toBe('')
  })

  it('keeps nested asset aliases inside the requested directory', async () => {
    DBState.db.assetMaxDifference = 4
    const out = await ParseMarkdown('{{img::scenes/dawn}}{{img::other/dawn}}', char, 'back')
    expect(out.match(/src="[^"]*"/g)).toEqual(['src="/sw/img/dawn"'])
  })

  it('hides mixed-case image commands without resolving an asset', async () => {
    DBState.db.hideAllImages = true
    vi.mocked(getFileSrc).mockClear()
    const out = await ParseMarkdown('{{Image::cat}}', char, 'back')
    expect(out).toContain('data-risu-hidden-image')
    expect(getFileSrc).not.toHaveBeenCalled()
  })
})

describe('beta raw image rendering', () => {
  let mounted: Record<string, unknown>

  function render(msgDisplay: string) {
    DBState.db.newImageHandlingBeta = true
    DBState.db.assetMaxDifference = 4
    const target = document.createElement('div')
    document.body.append(target)
    mounted = mount(ChatBody, {
      target,
      props: {
        msgDisplay, bodyRoot: target, role: 'char', translated: false,
        translating: false, retranslate: false, modelShortName: '',
      },
    })
    return target
  }

  afterEach(async () => {
    await unmount(mounted)
    document.body.replaceChildren()
    DBState.db.newImageHandlingBeta = false
    DBState.db.assetMaxDifference = 0
  })

  it('resolves raw and Markdown names after rendering without overriding authored styles', async () => {
    const target = render('<img src="SUN" class="card"><img src="forest" style="width:50px"><img src="foreest">\n\n![sky](노을)')
    await vi.waitFor(() => {
      const images = target.querySelectorAll('img')
      expect([...images].map(img => img.getAttribute('src'))).toEqual([
        '/sw/img/character-sun', '/sw/img/forest', '/sw/img/forest', '/sw/img/sunset',
      ])
      expect(images[0].className).toBe('x-risu-card')
      expect(images[1].className).toBe('')
      expect(images[2].classList.contains('root-loaded-image-dynamic')).toBe(true)
    })
  })

  it('leaves URLs, paths and unrelated names alone', async () => {
    const names = ['dog', 'bad', '.png', '/cat', 'a/cat', '//cat', 'cat?v=1', '#cat', '%2Fcat', 'asset://localhost/cat']
    const target = render(names.map(name => `<img src="${name}">`).join('') + '<img src="scenes/dawn.png">')
    await vi.waitFor(() => expect(target.querySelector('img:last-child')?.getAttribute('src')).toBe('/sw/img/dawn'))
    expect([...target.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual([...names, '/sw/img/dawn'])
  })

  it('does not overwrite a source changed while the local file was loading', async () => {
    vi.mocked(getFileSrc).mockImplementationOnce(async () => {
      target.querySelector('img').src = '/custom.png'
      return '/sw/img/character-sun'
    })
    const target = render('<img src="sun"><img src="cat">')
    await vi.waitFor(() => expect(target.querySelector('img:last-child')?.getAttribute('src')).toBe('/sw/img/cat'))
    expect(target.querySelector('img').getAttribute('src')).toBe('/custom.png')
    expect(target.querySelector('img').className).toBe('')
  })
})
