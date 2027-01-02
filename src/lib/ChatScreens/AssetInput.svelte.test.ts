import { flushSync, mount, unmount } from 'svelte'
import { afterEach, expect, it, vi } from 'vitest'
import { getFileSrc } from '../../ts/globalApi.svelte'
import type { character } from '../../ts/storage/database.svelte'
import AssetInput from './AssetInput.svelte'

vi.mock('../../ts/globalApi.svelte', () => ({ getFileSrc: vi.fn(), saveAsset: vi.fn() }))
vi.mock('../../ts/util', () => ({ selectMultipleFile: vi.fn() }))

afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

it('loads only visible previews and ignores a deleted row’s late response', async () => {
    let enter: (element: Element) => void
    vi.stubGlobal('IntersectionObserver', class {
        constructor(notify: (entries: Partial<IntersectionObserverEntry>[]) => void) {
            enter = target => notify([{ target, isIntersecting: true }])
        }
        observe() {}
        unobserve() {}
    })
    let finish: (url: string) => void
    vi.mocked(getFileSrc).mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
        .mockResolvedValue('/second.webp')
    const currentCharacter = $state({ type: 'character', additionalAssets: [
        ['old', 'first', 'png'], ['new', 'second', 'WEBP'], ['theme', 'style', 'css'], ['song.mp3', 'song', 'unknown']
    ] } as character)
    const target = document.createElement('div')
    const onSelect = vi.fn()
    const component = mount(AssetInput, { target, props: { currentCharacter, onSelect } })
    try {
        flushSync()
        expect(target.querySelector('[aria-label="theme"]')).toBeNull()
        expect(getFileSrc).not.toHaveBeenCalled()
        enter(target.querySelector('[aria-label="old"] > span'))
        flushSync()
        expect(getFileSrc).toHaveBeenCalledExactlyOnceWith('first')
        currentCharacter.additionalAssets.shift()
        flushSync()
        const button = target.querySelector<HTMLButtonElement>('[aria-label="new"]')
        enter(button.querySelector('span'))
        flushSync()
        await vi.waitFor(() => expect(button.querySelector('img')?.getAttribute('src')).toBe('/second.webp'))
        finish('/first.png')
        await Promise.resolve()
        flushSync()
        expect(button.querySelector('img')?.getAttribute('src')).toBe('/second.webp')
        expect(getFileSrc).toHaveBeenCalledTimes(2)
        button.click()
        expect(onSelect).toHaveBeenCalledWith(['new', 'second', 'WEBP'])
    } finally {
        await unmount(component)
    }
})
