import { describe, expect, it } from 'vitest'
import { parseContact } from './contactPaste'

describe('parseContact', () => {
  it.each([
    // Outlook, Gmail, Apple Mail, Thunderbird
    ['Mattias Lindén Müller <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['"Mattias Lindén Müller" <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ["'Mattias Lindén Müller' <mattias.linden.muller@example.com>", 'Mattias Lindén Müller'],
    ['“Mattias Lindén Müller” <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['"Müller, Mattias" <mattias.linden.muller@example.com>', 'Müller, Mattias'],
    ['"Mattias \\"Andy\\" Müller" <mattias.linden.muller@example.com>', 'Mattias "Andy" Müller'],
    ['mattias.linden.muller@example.com (Mattias Lindén Müller)', 'Mattias Lindén Müller'],
    ['Mattias Lindén Müller (mattias.linden.muller@example.com)', 'Mattias Lindén Müller'],
    // an Outlook reply header
    ['Mattias Lindén Müller [mailto:mattias.linden.muller@example.com]', 'Mattias Lindén Müller'],
    ['From: Mattias Lindén Müller <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['Reply-To: Mattias Lindén Müller <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['Mattias Lindén Müller <mattias.linden.muller@example.com>;', 'Mattias Lindén Müller'],
    ['Mattias Lindén Müller, mattias.linden.muller@example.com', 'Mattias Lindén Müller'],
    ['Mattias Lindén Müller; mattias.linden.muller@example.com', 'Mattias Lindén Müller'],
    ['Mattias Lindén Müller mattias.linden.muller@example.com', 'Mattias Lindén Müller'],
    // two cells of a spreadsheet row
    ['Mattias Lindén  Müller\tmattias.linden.muller@example.com\r\n', 'Mattias Lindén Müller'],
    ['<mattias.linden.muller@example.com>', ''],
    ['mailto:mattias.linden.muller@example.com', ''],
    ['mailto:mattias.linden.muller@example.com?subject=Hi', ''],
    ['mattias.linden.muller@example.com.', ''],
    // text on both sides of the address names nobody
    ['Mattias mattias.linden.muller@example.com Müller', ''],
  ])('splits %j', (text, name) => {
    expect(parseContact(text)).toEqual({ name, email: 'mattias.linden.muller@example.com' })
  })

  it('finds an address the server would refuse, so its field can say why', () => {
    expect(parseContact("Seán Ó Brien <seán.o'brien@bücher.de>")).toEqual({
      name: 'Seán Ó Brien',
      email: "seán.o'brien@bücher.de",
    })
  })

  it('reads an address Outlook repeats where it knows no name as one, whatever its case', () => {
    expect(parseContact('Anna.Berg@Example.com <anna.berg@example.com>')).toEqual({
      name: '',
      email: 'Anna.Berg@Example.com',
    })
  })

  it.each([
    'Anna Berg <anna@example.com>, Bo Lind <bo@example.com>',
    'mailto:anna@example.com?cc=bo@example.com',
    'Anna Berg\nanna@example.com',
    'Anna Berg',
    '',
  ])('finds no single contact in %j', (text) => {
    expect(parseContact(text)).toBeNull()
  })
})
