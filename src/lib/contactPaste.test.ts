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
    [
      'Reply-To: Mattias Lindén Müller <mattias.linden.muller@example.com>',
      'Mattias Lindén Müller',
    ],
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
    // a name that holds the address, as Outlook shows a contact, quoted by another mail program
    [
      '"Mattias Lindén Müller (mattias.linden.muller@example.com)" <mattias.linden.muller@example.com>',
      'Mattias Lindén Müller',
    ],
    // Outlook where it knows no name
    ["'mattias.linden.muller@example.com' <mattias.linden.muller@example.com>", ''],
    ['„Mattias Lindén Müller“ <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    // a row of a CSV file, in either order
    ['"Mattias Lindén Müller","mattias.linden.muller@example.com"', 'Mattias Lindén Müller'],
    ['"mattias.linden.muller@example.com","Mattias Lindén Müller"', 'Mattias Lindén Müller'],
    ['De : Mattias Lindén Müller <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['发件人：张伟 <mattias.linden.muller@example.com>', '张伟'],
    // a colon after two words follows a name, not a label
    ['Mattias Müller: mattias.linden.muller@example.com', 'Mattias Müller'],
    // an apostrophe or a quotation mark that belongs to the name stays
    ["'t Hooft, Mattias <mattias.linden.muller@example.com>", "'t Hooft, Mattias"],
    ['Mattias "Matte" <mattias.linden.muller@example.com>', 'Mattias "Matte"'],
    ['"Mattias ""Matte"" Müller","mattias.linden.muller@example.com"', 'Mattias "Matte" Müller'],
    [
      'Mattias Lindén Müller [mailto:mattias.linden.muller@example.com?subject=Support]',
      'Mattias Lindén Müller',
    ],
    ['Mattias Lindén Müller，mattias.linden.muller@example.com', 'Mattias Lindén Müller'],
    ['张伟（mattias.linden.muller@example.com）', '张伟'],
    ['«mattias.linden.muller@example.com»', ''],
    // the direction marks Windows copies around an address
    [
      'Mattias Lindén Müller\u200e <\u202amattias.linden.muller@example.com\u202c>',
      'Mattias Lindén Müller',
    ],
    // the line above a quoted reply names nobody
    ['Den mån 5 jan. 2026 kl 10:00 skrev Mattias Müller <mattias.linden.muller@example.com>:', ''],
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
      email: 'anna.berg@example.com',
    })
  })

  it.each([
    [" 't.hart@example.org ", ''],
    ["Tom Hart <'t.hart@example.org>", 'Tom Hart'],
    ['mailto:%27t.hart@example.org', ''],
  ])('keeps the apostrophe an address starts with in %j', (text, name) => {
    expect(parseContact(text)).toEqual({ name, email: "'t.hart@example.org" })
  })

  it('takes the one recipient of a mail link, decoded', () => {
    expect(parseContact('mailto:anna%2Boffice@example.com?subject=Hi%0AAnna')).toEqual({
      name: '',
      email: 'anna+office@example.com',
    })
  })

  it.each([
    'Anna Berg <anna@example.com>, Bo Lind <bo@example.com>',
    'mailto:anna@example.com?cc=bo%40example.com',
    'mailto:anna@example.com,bo@example.com',
    'mailto:?subject=Support&body=Please%20contact%20anna%40example.com',
    'mailto:anna@example.com\nCustomer support',
    'Anna Berg\nanna@example.com',
    'Anna Berg',
    '',
  ])('finds no single contact in %j', (text) => {
    expect(parseContact(text)).toBeNull()
  })
})
