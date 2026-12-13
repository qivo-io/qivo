// Avoid measuring every title on large boards. This threshold estimates
// when a title may wrap past four lines, depending on the words and column width.
const SHORT_TITLE_LENGTH = 50

export const clampedTitleTip = (title: string): string | undefined =>
  title.length > SHORT_TITLE_LENGTH ? title : undefined
