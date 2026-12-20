import { describe, expect, it } from 'vitest'
import { catalog, originsFromPage, welcomeManifest } from '../src/catalog.ts'
import { describeGrants, listOf } from '../src/words.ts'

describe('describeGrants: what the approval dialog says', () => {
  it('joins lists the way people write them', () => {
    expect(listOf([])).toBe('')
    expect(listOf(['a'])).toBe('a')
    expect(listOf(['a', 'b'])).toBe('a and b')
    expect(listOf(['a', 'b', 'c'])).toBe('a, b and c')
  })

  it('says what Welcome could do in plain words', () => {
    expect(describeGrants(welcomeManifest.permissions)).toEqual([
      'See your notes, people and tasks',
    ])
  })

  it('names writes and links separately, with no type or link names', () => {
    const lines = describeGrants({
      read: ['note', 'person'],
      write: ['task'],
      links: ['assigned_to', 'created_from'],
    })
    expect(lines).toEqual([
      'See your notes and people',
      'Add, change and delete tasks',
      'Assign tasks to people',
      'Record which note or message a task came from',
    ])
    expect(lines.join(' ')).not.toMatch(/_/)
  })

  it('says so when an app asks for nothing', () => {
    expect(describeGrants({})).toEqual(['Nothing in your data. It can only show its own page.'])
  })
})

describe('catalog: where apps live', () => {
  it('leaves out an app with no configured origin', () => {
    expect(catalog({})).toEqual([])
    const [welcome] = catalog({ 'app:welcome': 'https://welcome.example' })
    expect(welcome?.origin).toBe('https://welcome.example')
    expect(welcome?.manifest.id).toBe('app:welcome')
  })

  it('reads origins from the page and drops anything that is not an origin', () => {
    const page = (content: string | null) =>
      ({
        querySelector: () => (content === null ? null : { getAttribute: () => content }),
      }) as unknown as Document
    expect(originsFromPage(page(null))).toEqual({ 'app:welcome': 'http://localhost:5174' })
    expect(originsFromPage(page('not json'))).toEqual({})
    expect(
      originsFromPage(
        page(
          JSON.stringify({
            'app:welcome': 'https://w.example',
            'app:path': 'https://w.example/evil',
            'app:js': 'javascript:alert(1)',
            'app:num': 5,
          }),
        ),
      ),
    ).toEqual({ 'app:welcome': 'https://w.example' })
  })
})
