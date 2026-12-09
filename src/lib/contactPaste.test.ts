import { describe, expect, it } from 'vitest'
import { parseContact } from './contactPaste'

describe('parseContact', () => {
  it.each([
    // Outlook, Gmail, Apple Mail, Thunderbird
    ['Mattias Lindén Müller <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['"Mattias Lindén Müller" <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ["'Mattias Lindén Müller' <mattias.linden.muller@example.com>", 'Mattias Lindén Müller'],
    ['“Mattias Lindén Müller” <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['”Mattias Lindén Müller” <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['„Mattias Lindén Müller“ <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['»Mattias Lindén Müller« <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['"Müller, Mattias" <mattias.linden.muller@example.com>', 'Müller, Mattias'],
    ['"Mattias \\"Andy\\" Müller" <mattias.linden.muller@example.com>', 'Mattias "Andy" Müller'],
    // an apostrophe or a quotation mark that belongs to the name stays
    ["'t Hooft, Mattias <mattias.linden.muller@example.com>", "'t Hooft, Mattias"],
    ['Mattias "Matte" <mattias.linden.muller@example.com>', 'Mattias "Matte"'],
    ['Mattias Lindén Müller < mattias.linden.muller@example.com >;', 'Mattias Lindén Müller'],
    ['mattias.linden.muller@example.com (Mattias Lindén Müller)', 'Mattias Lindén Müller'],
    ['mattias.linden.muller@example.com\u00a0(Mattias Lindén Müller)', 'Mattias Lindén Müller'],
    // a mark in front of a name that no pair closes stays
    ['"Matte" Müller <mattias.linden.muller@example.com>', '"Matte" Müller'],
    ['Mattias Lindén Müller (mattias.linden.muller@example.com)', 'Mattias Lindén Müller'],
    // an Outlook reply header
    ['Mattias Lindén Müller [mailto:mattias.linden.muller@example.com]', 'Mattias Lindén Müller'],
    ['From: Mattias Lindén Müller <mattias.linden.muller@example.com>', 'Mattias Lindén Müller'],
    ['Reply-To: Mattias Müller <mattias.linden.muller@example.com>', 'Mattias Müller'],
    ['发件人：张伟 <mattias.linden.muller@example.com>', '张伟'],
    // Outlook puts a name in single quotation marks, also one with an apostrophe
    ["'Mattias O'Connor' <mattias.linden.muller@example.com>", "Mattias O'Connor"],
    ['"Mattias "Matte" Müller" <mattias.linden.muller@example.com>', 'Mattias "Matte" Müller'],
    ['" Mattias Müller " <mattias.linden.muller@example.com>', 'Mattias Müller'],
    ['"Mattias \\"Matte\\", Sales" <mattias.linden.muller@example.com>', 'Mattias "Matte", Sales'],
    ['- "Müller: Support" <mattias.linden.muller@example.com>', 'Müller: Support'],
    // a colon inside quotation marks belongs to the name
    ['"Müller: Support" <mattias.linden.muller@example.com>', 'Müller: Support'],
    ['’t Hooft “Matte” <mattias.linden.muller@example.com>', '’t Hooft “Matte”'],
    // a line of a plain-text list
    ['- Mattias Müller <mattias.linden.muller@example.com>', 'Mattias Müller'],
    [
      'İpek Müller (mattias.linden.muller@example.com) <mattias.linden.muller@example.com>',
      'İpek Müller',
    ],
    // a name that holds the address, as Outlook names a contact
    [
      '"Mattias Lindén Müller (mattias.linden.muller@example.com)" <mattias.linden.muller@example.com>',
      'Mattias Lindén Müller',
    ],
    // Outlook where it knows no name, whatever the case
    ["'Mattias.Linden.Muller@Example.com' <mattias.linden.muller@example.com>", ''],
    // two cells of a spreadsheet row, in either order
    ['Mattias Lindén  Müller\tmattias.linden.muller@example.com\r\n', 'Mattias Lindén Müller'],
    ['mattias.linden.muller@example.com \tMattias Lindén Müller', 'Mattias Lindén Müller'],
    ['Mattias Lindén Müller\t mattias.linden.muller@example.com', 'Mattias Lindén Müller'],
    ['"Mattias ""Matte"" Müller"\tmattias.linden.muller@example.com', 'Mattias "Matte" Müller'],
    // the direction marks Windows copies around an address
    [
      'Mattias Lindén Müller\u200e <\u202amattias.linden.muller@example.com\u202c>',
      'Mattias Lindén Müller',
    ],
    ['<mattias.linden.muller@example.com>', ''],
    ['<mailto:mattias.linden.muller@example.com>', ''],
    ['mattias.linden.muller@example.com;', ''],
    // a label of two words cannot be told from a name, so no name is taken
    ['Svar till: Mattias Müller <mattias.linden.muller@example.com>', ''],
    ['mailto:mattias.linden.muller@example.com?subject=Hi', ''],
  ])('splits %j', (text, name) => {
    expect(parseContact(text)).toEqual({ name, email: 'mattias.linden.muller@example.com' })
  })

  it.each([
    // an address Qivo refuses, so that the email field can say why
    ["Seán Ó Brien <seán.o'brien@bücher.de>", 'Seán Ó Brien', "seán.o'brien@bücher.de"],
    // Qivo takes an address that starts with an apostrophe
    [" 't.hart@example.org ", '', "'t.hart@example.org"],
    ["Tom Hart <'t.hart@example.org>", 'Tom Hart', "'t.hart@example.org"],
    ['mailto:%27t.hart@example.org', '', "'t.hart@example.org"],
    ["Anna Berg <'anna@example.com'>", 'Anna Berg', "'anna@example.com'"],
    ['mailto:anna%2Boffice@example.com?subject=Hi%0AAnna', '', 'anna+office@example.com'],
  ])('keeps the address in %j as it stands', (text, name, email) => {
    expect(parseContact(text)).toEqual({ name, email })
  })

  it('reads a name of many doubled quotation marks without stalling', () => {
    const text = `"a${'""'.repeat(200)}, x" y <anna@example.com>`
    expect(parseContact(text)).toBeNull()
  })

  it.each([
    'Anna Berg <anna@example.com>, Bo Lind <bo@example.com>',
    'Anna <anna@example.com>, Billing <anna@example.com>',
    'bo@example.com <anna@example.com>',
    'joanna@example.com <anna@example.com>',
    "'sales.anna@example.com' <anna@example.com>",
    'Anna (anna@example.com); Billing (anna@example.com)',
    'Smith, Bob; Anna Berg <anna@example.com>',
    '"Smith, Bob"; "Anna Berg" <anna@example.com>',
    '"Smith, Bob", "Anna Berg" <anna@example.com>',
    '“Smith”；“Anna Berg” <anna@example.com>',
    '"Smith, Bob" (Sales); "Anna Berg" <anna@example.com>',
    "'Smith, Bob', 'Anna Berg' <anna@example.com>",
    '"Smith, Bob", Anna Berg <anna@example.com>',
    '«Dupont», Martin <anna@example.com>',
    '”Smith, Bob”, ”Anna Berg” <anna@example.com>',
    '“张伟”，“李娜” <anna@example.com>',
    'anna@example.com\t\t(Billing)',
    // three cells, the middle one empty
    'Finance\t\tanna@example.com',
    // text where nothing marks the name
    'Anna Berg, anna@example.com',
    'Email anna@example.com',
    'On Mon, Jan 5, 2026 at 10:00 AM Anna Berg <anna@example.com> wrote:',
    '1\tAnna Berg\tanna@example.com',
    'Anna Berg [mailto:anna@example.com?cc=bo%40example.com]',
    'mailto:anna@example.com?cc=bo%40example.com',
    'mailto:anna@example.com,bo@example.com',
    'mailto:?subject=Support&body=Please%20contact%20anna%40example.com',
    'mailto:anna@example.com\tAnna',
    'mailto:anna@example.com\nCustomer support',
    'Anna Berg\nanna@example.com',
    'anna@example.com\u2028(Billing)',
    'Anna Berg',
    '',
  ])('leaves %j alone', (text) => {
    expect(parseContact(text)).toBeNull()
  })
})
